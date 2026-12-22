import type { AppContext, Screen } from '../../app/context';
import { copyText } from '../../app/share';
import { ENGINE_VERSION, VERSION_LABEL } from '../../app/version';
import { type CornerId, type Known, type Side, type StepProfile, gcodeText, gcodeWords, solveStep } from '../../core/contour/step';
import { formatOptions } from '../../core/format';
import { fnv1a } from '../../core/hash';
import { parseDecimal } from '../../core/numeric';
import { toShareText, toSummary } from '../../core/present-common';
import type { Presentation } from '../../core/results';
import { MM_PER_INCH } from '../../core/units';
import type { CalcRecord } from '../../storage/types';
import { createActionBar } from '../../ui/action-bar';
import { numericField, renderPresentation, segmented } from '../../ui/components';
import { formDialog } from '../../ui/dialogs';
import { h } from '../../ui/dom';
import { CORNER_NAME, type Target, contourDiagram } from './diagram';
import { presentContour } from './present';

type SizeKey = 'd1' | 'length' | 'd2';
const SIZE_NAME: Record<SizeKey, string> = { d1: 'First Diameter', length: 'Length', d2: 'Second Diameter' };

/** One profile per side, so switching OD / ID never loses or misreads what was typed. */
interface SideForm {
  profile: StepProfile;
  /** Sizes still showing the starter example (the user has not set them). */
  example: SizeKey[];
}
interface ContourForm {
  kind: 'step';
  side: Side;
  od: SideForm;
  id: SideForm;
}

const starter = (side: Side): SideForm => ({
  profile: { side, d1: (side === 'od' ? 1 : 1.5) * MM_PER_INCH, length: 1 * MM_PER_INCH, d2: (side === 'od' ? 1.5 : 1) * MM_PER_INCH, end2: null, front: { kind: 'square' }, step: { kind: 'square' }, startRadius: null, endRadius: null },
  example: ['d1', 'length', 'd2'],
});
const initial = (side: Side = 'od'): ContourForm => ({ kind: 'step', side, od: starter('od'), id: starter('id') });
const isForm = (f: unknown): f is ContourForm => (f as ContourForm | undefined)?.kind === 'step';

const CAUTION = 'Profile moves only: no tool, speed, feed or nose-radius comp. Prove it in Haas graphics before cutting.';

/* ---------- popup fields: English and metric side by side, type in either one ---------- */

interface EntryField {
  el: HTMLElement;
  value(): Known;
  bad(): boolean;
  error(m: string | null): void;
}

function linkedPair(id: string, label: string, value: Known, sides: { unit: string; name: string; dp: number; toCanon(v: number): number; fromCanon(v: number): number }[], hint?: string): EntryField {
  let canon = value;
  let bad = false;
  const show = (i: number) => (canon === null ? '' : String(Number(sides[i]!.fromCanon(canon).toFixed(sides[i]!.dp))));
  const inputs = sides.map((side, i) =>
    numericField({
      id: `${id}-${i}`,
      label: side.name,
      unit: side.unit,
      value: show(i),
      onInput: (t) => {
        const v = parseDecimal(t);
        bad = v !== null && Number.isNaN(v);
        canon = v === null || bad ? null : side.toCanon(v!);
        err.textContent = '';
        const other = 1 - i;
        inputs[other]!.set(show(other));
      },
    }),
  );
  const err = h('div', { class: 'field-error', role: 'alert' });
  return {
    el: h('div', { class: 'pair', role: 'group', 'aria-label': label }, h('div', { class: 'pair-label' }, label), hint ? h('div', { class: 'field-hint' }, hint) : null, h('div', { class: 'pair-cols' }, inputs[0]!.el, inputs[1]!.el), err),
    value: () => canon,
    bad: () => bad,
    error: (m) => {
      err.textContent = m ? `⚠ ${m}` : '';
    },
  };
}
const lengthField = (id: string, label: string, mm: Known, hint?: string) =>
  linkedPair(
    id,
    label,
    mm,
    [
      { unit: 'in', name: 'English', dp: 5, toCanon: (v) => v * MM_PER_INCH, fromCanon: (v) => v / MM_PER_INCH },
      { unit: 'mm', name: 'Metric', dp: 4, toCanon: (v) => v, fromCanon: (v) => v },
    ],
    hint,
  );
const angleField = (id: string, label: string, deg: Known) =>
  linkedPair(id, label, deg, [
    { unit: '°', name: 'From centerline', dp: 5, toCanon: (v) => v, fromCanon: (v) => v },
    { unit: '°', name: 'From front face', dp: 5, toCanon: (v) => 90 - v, fromCanon: (v) => 90 - v },
  ]);

export async function mountContour(ctx: AppContext, params: URLSearchParams): Promise<Screen> {
  const root = h('div', { class: 'screen contour-screen' });
  const hudHost = h('div', { class: 'hud-host' });
  const resultHost = h('div', { class: 'result-host', 'aria-live': 'polite' });
  root.append(hudHost, resultHost);

  let form = initial();
  let selected: CornerId | null = null;
  let record: CalcRecord | null = null;
  let presentation: Presentation | null = null;
  let draftTimer: number | undefined;
  let autoCalc = false;
  let oldRecord: CalcRecord | null = null;

  const recId = params.get('r');
  if (recId) {
    const rec = await ctx.repo.getRecord(recId);
    const f = (rec?.inputs as { form?: unknown } | undefined)?.form;
    if (rec && isForm(f)) {
      form = f;
      record = rec;
      autoCalc = true;
    } else if (rec) oldRecord = rec;
    else ctx.toast('That saved profile could not be opened');
  } else {
    const d = await ctx.repo.getDraft<{ form: unknown; calculated?: boolean }>('contour');
    if (isForm(d?.form)) {
      form = d!.form;
      autoCalc = !!d!.calculated;
    }
  }

  const cur = () => form[form.side];
  const saveDraft = () => {
    window.clearTimeout(draftTimer);
    draftTimer = window.setTimeout(() => void ctx.repo.setDraft('contour', { form, calculated: presentation !== null }), 350);
  };
  const bar = createActionBar({
    ctx,
    getShareText: (note) => {
      if (!presentation) return '';
      const { moves } = solveStep(cur().profile);
      return `${toShareText(presentation, formatOptions(ctx.settings), note, VERSION_LABEL)}\n\n${gcodeText(moves, 'in')}\n\n${gcodeText(moves, 'mm')}\n\n${CAUTION}`;
    },
    shareTitle: () => 'Thread Mav — Contour IQ',
    onNew: () => {
      form = initial(form.side);
      selected = null;
      changed();
      window.scrollTo({ top: 0 });
    },
  });
  /** Any edit: redraw the picture and drop results that no longer match it. */
  const changed = () => {
    presentation = null;
    record = null;
    resultHost.replaceChildren();
    build();
    saveDraft();
  };
  const set = (patch: Partial<StepProfile>, touched: SizeKey[] = []) => {
    const f = cur();
    f.profile = { ...f.profile, ...patch };
    f.example = f.example.filter((k) => !touched.includes(k));
    selected = null;
    changed();
  };

  /* ---------- popups ---------- */

  /** Shared save check: malformed text, and required or non-positive values, keep the popup open. */
  const valid = (list: { f: EntryField; required?: boolean; positive?: boolean }[]) => {
    let good = true;
    for (const { f, required, positive = true } of list) {
      const v = f.value();
      const m = f.bad() ? 'That isn’t a valid number.' : required && v === null ? 'Enter a size.' : positive && v !== null && v <= 0 ? 'Must be more than zero.' : null;
      f.error(m);
      if (m) good = false;
    }
    return good;
  };

  function editSize(key: 'd1' | 'd2') {
    const p = cur().profile;
    const dia = lengthField('dia', 'Diameter', p[key]);
    const runs = key === 'd2' ? lengthField('runs', 'Runs to Z− (optional)', p.end2, 'From the front face. Leave blank and the program stops where the second diameter begins.') : null;
    formDialog({
      title: SIZE_NAME[key],
      body: [dia.el, ...(runs ? [runs.el] : [])],
      onSave: () => {
        if (!valid([{ f: dia, required: true }, ...(runs ? [{ f: runs }] : [])])) return false;
        set({ [key]: dia.value(), ...(runs ? { end2: runs.value() } : {}) }, [key]);
        return true;
      },
    });
  }

  function editLength() {
    const p = cur().profile;
    const shaped = p.step.kind !== 'square';
    const len = lengthField('len', 'First diameter runs to Z−', p.length, shaped ? 'From the front face. Leave blank to solve it from the angle or blend.' : 'From the front face to the step.');
    formDialog({
      title: 'Length',
      body: [len.el],
      onSave: () => {
        if (!valid([{ f: len, required: !shaped }])) return false;
        set({ length: len.value() }, ['length']);
        return true;
      },
    });
  }

  function editRadius(c: CornerId) {
    const p = cur().profile;
    const now = c === 'front' ? (p.front.kind === 'radius' ? p.front.radius : null) : p.step.kind === 'double' ? null : c === 'stepStart' ? p.startRadius : p.endRadius;
    const apply = (r: Known): Partial<StepProfile> => {
      if (c === 'front') return { front: r === null ? { kind: 'square' } : { kind: 'radius', radius: r } };
      const base: Partial<StepProfile> = p.step.kind === 'double' ? { step: { kind: 'square' } } : {};
      return { ...base, ...(c === 'stepStart' ? { startRadius: r } : { endRadius: r }) };
    };
    const rad = lengthField('rad', 'Radius size', now);
    formDialog({
      title: 'Corner Radius',
      sub: CORNER_NAME[c],
      body: [rad.el],
      onSave: () => {
        if (!valid([{ f: rad, required: true }])) return false;
        set(apply(rad.value()));
        return true;
      },
      ...(now !== null ? { onRemove: () => set(apply(null)) } : {}),
    });
  }

  /** Length shown in the angle / blend popups: an untouched example is left blank there, so it can never fight typed numbers. */
  const startField = (what: string) => {
    const f = cur();
    const ex = f.example.includes('length');
    return lengthField('start', `${what} starts at Z−`, ex ? null : f.profile.length, `End of the first diameter's run.${ex ? ' Blank uses the length on the picture unless it can be solved.' : ''}`);
  };
  /** Save a step shape; a blank start is solved when possible, else an untouched example length stays. */
  const setStep = (step: StepProfile['step'], start: Known, extra: Partial<StepProfile> = {}) => {
    const f = cur();
    if (start === null && f.example.includes('length') && solveStep({ ...f.profile, ...extra, step, length: null }).status !== 'green') {
      set({ ...extra, step });
    } else set({ ...extra, step, length: start }, ['length']);
  };

  function editFrontAngle() {
    const p = cur().profile;
    const now = p.front.kind === 'angle' ? p.front : null;
    const face = lengthField('face', 'Diameter at the front face', now?.faceDia ?? null);
    const end = lengthField('end', 'Angle ends at Z−', now?.end ?? null);
    const ang = angleField('ang', 'Angle', now?.angle ?? null);
    formDialog({
      title: 'Corner Angle',
      sub: `${CORNER_NAME.front}. Fill in any two — the rest is solved.`,
      body: [face.el, end.el, ang.el],
      onSave: () => {
        if (!valid([{ f: face }, { f: end }, { f: ang }])) return false;
        set({ front: { kind: 'angle', faceDia: face.value(), end: end.value(), angle: ang.value() } });
        return true;
      },
      ...(now ? { onRemove: () => set({ front: { kind: 'square' } }) } : {}),
    });
  }

  function editStepAngle() {
    const p = cur().profile;
    const now = p.step.kind === 'angle' ? p.step : null;
    const start = startField('Angle');
    const end = lengthField('end', 'Angle ends at Z−', now?.end ?? null, 'Where it reaches the second diameter.');
    const ang = angleField('ang', 'Angle', now?.angle ?? null);
    formDialog({
      title: 'Corner Angle',
      sub: 'Both diameters are already known. Fill in any two — the rest is solved.',
      body: [start.el, end.el, ang.el],
      onSave: () => {
        if (!valid([{ f: start }, { f: end }, { f: ang }])) return false;
        setStep({ kind: 'angle', end: end.value(), angle: ang.value() }, start.value(), p.step.kind === 'double' ? { startRadius: null, endRadius: null } : {});
        return true;
      },
      ...(now ? { onRemove: () => set({ step: { kind: 'square' } }) } : {}),
    });
  }

  function editDouble() {
    const p = cur().profile;
    const now = p.step.kind === 'double' ? p.step : null;
    const r1 = lengthField('r1', 'First radius (off the first diameter)', now?.r1 ?? null);
    const r2 = lengthField('r2', 'Second radius (onto the second diameter)', now?.r2 ?? null);
    const start = startField('Blend');
    const end = lengthField('end', 'Blend ends at Z− (optional)', now?.end ?? null, 'Where it reaches the second diameter. Give this if a radius or the start is unknown.');
    formDialog({
      title: 'Double-Radius Blend',
      sub: 'Leave blank what the print does not give you.',
      body: [r1.el, r2.el, start.el, end.el],
      onSave: () => {
        if (!valid([{ f: r1 }, { f: r2 }, { f: start }, { f: end }])) return false;
        setStep({ kind: 'double', end: end.value(), r1: r1.value(), r2: r2.value() }, start.value(), { startRadius: null, endRadius: null });
        return true;
      },
      ...(now ? { onRemove: () => set({ step: { kind: 'square' } }) } : {}),
    });
  }

  /* ---------- picture and buttons ---------- */

  function onTap(t: Target) {
    const p = cur().profile;
    if (t === 'd1' || t === 'd2') return editSize(t);
    if (t === 'length') return editLength();
    if (t === 'step') return p.step.kind === 'double' ? editDouble() : editStepAngle();
    selected = t;
    build();
    // a corner that already has something on it opens straight away
    if (t === 'front') {
      if (p.front.kind === 'radius') editRadius(t);
      else if (p.front.kind === 'angle') editFrontAngle();
    } else if (p.step.kind === 'double') editDouble();
    else if (t === 'stepStart' ? p.startRadius : p.endRadius) editRadius(t);
  }

  function apply(what: 'radius' | 'angle' | 'double') {
    if (!selected) return ctx.toast('Tap a corner on the picture first');
    if (what === 'radius') return editRadius(selected);
    if (what === 'angle') return selected === 'front' ? editFrontAngle() : editStepAngle();
    if (selected === 'front') return ctx.toast('Double Radius goes on the step — tap a step corner');
    editDouble();
  }

  function build() {
    const f = cur();
    const treat = (id: 'radius' | 'angle' | 'double', label: string) => h('button', { class: `btn treat-btn ${selected ? 'ready' : ''}`, type: 'button', on: { click: () => apply(id) } }, label);
    hudHost.replaceChildren(
      h(
        'section',
        { class: 'card hud-card' },
        segmented<Side>({
          ariaLabel: 'Outside diameter or bore',
          value: form.side,
          tone: 'neutral',
          options: [
            { value: 'od', label: 'OD', sub: 'outside' },
            { value: 'id', label: 'ID', sub: 'bore' },
          ],
          onChange: (v) => {
            if (v === form.side) return;
            form.side = v;
            selected = null;
            changed();
          },
        }),
        contourDiagram(f.profile, solveStep(f.profile), selected, onTap),
        h('p', { class: 'hud-hint', role: 'status' }, selected ? `${CORNER_NAME[selected]} selected — pick one:` : f.example.length ? 'Example sizes shown. Tap a size to change it, or tap a corner.' : 'Tap a size to change it, or tap a corner.'),
      ),
      h('div', { class: 'treat-row' }, treat('radius', 'Radius'), treat('angle', 'Angle'), treat('double', 'Double Radius')),
      h('button', { class: 'btn btn-calc-blue btn-wide', type: 'button', on: { click: () => void calculate() } }, 'Calculate'),
    );
  }

  /* ---------- results ---------- */

  function gcodeCard(moves: ReturnType<typeof solveStep>['moves']): HTMLElement {
    const cell = (cls: string, words: string[]) => h('div', { class: cls }, ...words.flatMap((w) => [h('span', null, w), ' ']));
    const copy = (unit: 'in' | 'mm', label: string) =>
      h('button', { class: 'btn btn-secondary', type: 'button', on: { click: async () => ctx.toast((await copyText(gcodeText(moves, unit))) ? `${label} program copied` : 'Copy not available — use Share') } }, `COPY ${label.toUpperCase()}`);
    return h(
      'section',
      { class: 'card gcode-card' },
      h('div', { class: 'gcode-head' }, h('h3', { class: 'card-title' }, 'G-code')),
      h('div', { class: 'gcode-row gcode-cols' }, h('span', { class: 'col-in' }, 'ENGLISH'), h('span', { class: 'col-mm' }, 'METRIC')),
      ...moves.map((m) => h('div', { class: 'gcode-row' }, cell('g-in', gcodeWords(m, 'in')), cell('g-mm', gcodeWords(m, 'mm')))),
      h('div', { class: 'msg msg-warn' }, CAUTION),
      h('div', { class: 'btn-row gcode-copy' }, copy('in', 'English'), copy('mm', 'Metric')),
    );
  }

  async function calculate(opts: { silent?: boolean } = {}) {
    const { profile, example } = cur();
    const sol = solveStep(profile);
    const fo = formatOptions(ctx.settings);
    presentation = presentContour(profile, sol, example.map((k) => SIZE_NAME[k]));
    const results = renderPresentation(presentation, fo);
    if (sol.status !== 'green') {
      presentation = null;
      record = null;
      resultHost.replaceChildren(results);
    } else {
      const sig = fnv1a(JSON.stringify(profile));
      if (!(record && record.signature === sig)) {
        const existing = opts.silent ? await ctx.repo.findBySignature('contour', sig) : undefined;
        record =
          existing ??
          (await ctx.repo.recordCalculation({
            calcId: 'contour',
            signature: sig,
            title: presentation.title,
            subtitle: `Ø${(profile.d1! / MM_PER_INCH).toFixed(4)} to Ø${(profile.d2! / MM_PER_INCH).toFixed(4)} in`,
            inputs: { form },
            summary: [...toSummary(presentation, fo), ...sol.moves.map((m, i) => ({ label: i === 0 ? 'G-code' : '', value: gcodeWords(m, 'in').join(' '), alt: gcodeWords(m, 'mm').join(' ') }))],
            engine: ENGINE_VERSION,
          }));
      }
      resultHost.replaceChildren(results, gcodeCard(sol.moves), bar.el);
      bar.setRecord(record);
    }
    saveDraft();
    if (!opts.silent) resultHost.firstElementChild?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  build();
  if (oldRecord) {
    // saved by the earlier point-and-segment version: show what was saved, unchanged
    resultHost.replaceChildren(
      h(
        'section',
        { class: 'card' },
        h('h3', { class: 'card-title' }, 'Saved with the older Contour IQ'),
        h('p', { class: 'dim small' }, 'These are the results as they were saved. They can’t be edited on the new picture.'),
        h('table', { class: 'js-table' }, h('tbody', null, ...oldRecord.summary.map((l) => h('tr', null, h('td', null, l.label), h('td', null, l.value), h('td', { class: 'js-alt' }, l.alt ?? ''))))),
        oldRecord.note ? h('p', { class: 'js-note' }, `NOTE: ${oldRecord.note}`) : null,
      ),
    );
  } else if (autoCalc) await calculate({ silent: true });
  return {
    el: root,
    destroy() {
      window.clearTimeout(draftTimer);
      bar.destroy();
      if (!oldRecord) void ctx.repo.setDraft('contour', { form, calculated: presentation !== null });
    },
  };
}
