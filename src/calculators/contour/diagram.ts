import type { CornerId, StepProfile, StepSolution } from '../../core/contour/step';
import { s } from '../../ui/dom';

/** Things on the picture that can be tapped. */
export type Target = CornerId | 'd1' | 'length' | 'd2' | 'step';

const W = 360;
const H = 246;
const CENTER = 236;
const WALL = 26; // outside of the part, drawn for a bore
const FACE = 326;
const STEP = 140;
const FAR = 14;
const R = 20;

type P = [number, number];
const pt = (p: P) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
const inch = (mm: number) => (mm / 25.4).toFixed(4);
const metric = (mm: number) => mm.toFixed(3);

/**
 * The always-on picture. Schematic (fixed proportions) so every feature stays big enough to tap; the numbers on it are
 * the real ones. Chuck on the left, front face on the right, +X up, so arcs turn the same way they do in Haas graphics.
 */
export function contourDiagram(p: StepProfile, sol: StepSolution, selected: CornerId | null, onTap: (t: Target) => void): SVGSVGElement {
  const od = p.side === 'od';
  const grows = p.d1 !== null && p.d2 !== null && p.d1 !== p.d2 ? p.d2 > p.d1 : od;
  const y1 = grows ? 152 : 96;
  const y2 = grows ? 88 : 160;
  const v = Math.sign(y2 - y1);
  const rise = Math.abs(y2 - y1);
  const into = grows ? 1 : 0; // SVG sweep flag: 1 = clockwise on screen = G2

  /* ---- profile outline, front face → chuck ---- */
  const inward = od ? 1 : -1; // from the first diameter into the part, along the face
  let front: P[] = [[FACE, y1]];
  let d = `M${pt([FACE, y1])}`;
  if (p.front.kind !== 'square') {
    front = [
      [FACE, y1 + inward * R],
      [FACE - R, y1],
    ];
    d = `M${pt(front[0]!)}${p.front.kind === 'radius' ? `A${R} ${R} 0 0 ${od ? 0 : 1} ` : 'L'}${pt(front[1]!)}`;
  }

  const stepAngle = sol.features.find((f) => f.kind === 'angle' && f.corner === 'step');
  const blend = sol.features.find((f) => f.kind === 'double');
  let a: P = [STEP, y1];
  let b: P = [STEP, y2];
  let stepPath = '';
  if (p.step.kind === 'double') {
    const quarter = blend?.kind === 'double' && !blend.tangent;
    const turn = (75 * Math.PI) / 180; // drawn as two equal arcs of 75° each
    const r = quarter ? R : rise / (2 * (1 - Math.cos(turn)));
    const run = quarter ? 2 * R : 2 * r * Math.sin(turn);
    a = [STEP + run / 2, y1];
    b = [STEP - run / 2, y2];
    const m1: P = [STEP, quarter ? y1 + v * R : (y1 + y2) / 2];
    const m2: P = [STEP, quarter ? y2 - v * R : (y1 + y2) / 2];
    stepPath = `M${pt(a)}A${r} ${r} 0 0 ${into} ${pt(m1)}L${pt(m2)}A${r} ${r} 0 0 ${1 - into} ${pt(b)}`;
  } else {
    if (p.step.kind === 'angle') {
      const deg = stepAngle?.kind === 'angle' ? stepAngle.angle : 50;
      const run = Math.min(84, Math.max(22, rise / Math.tan((deg * Math.PI) / 180)));
      a = [STEP + run / 2, y1];
      b = [STEP - run / 2, y2];
    }
    const len = Math.hypot(b[0] - a[0], rise);
    const u: P = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const t = R * Math.tan(Math.acos(-u[0]) / 2);
    const start: P = p.startRadius ? [a[0] + t, y1] : a;
    const startTo: P = [a[0] + u[0] * t, a[1] + u[1] * t];
    const endFrom: P = [b[0] - u[0] * t, b[1] - u[1] * t];
    const end: P = p.endRadius ? [b[0] - t, y2] : b;
    stepPath = `M${pt(start)}`;
    if (p.startRadius) stepPath += `A${R} ${R} 0 0 ${into} ${pt(startTo)}`;
    if (p.endRadius) stepPath += `L${pt(endFrom)}A${R} ${R} 0 0 ${1 - into} ${pt(end)}`;
    else stepPath += `L${pt(b)}`;
  }
  d += `${stepPath.replace('M', 'L')}L${pt([FAR, y2])}`;

  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'hud-svg', role: 'group', 'aria-label': `${od ? 'Outside' : 'Bore'} profile. Tap a size or a corner to edit it.` });
  const close = od ? CENTER : WALL;
  svg.append(
    s('path', { d: `${d}L${FAR} ${close}L${FACE} ${close}Z`, class: 'hud-part' }),
    s('path', { d, class: 'hud-line' }),
    s('line', { x1: 4, y1: CENTER, x2: W - 4, y2: CENTER, class: 'hud-center' }),
    s('line', { x1: FACE, y1: 14, x2: FACE, y2: CENTER, class: 'hud-zero' }),
    s('text', { x: FACE + 5, y: 14, class: 'hud-z0' }, 'Z0'),
    s('text', { x: 6, y: 14, class: 'hud-small' }, '◄ chuck   Z−'),
  );

  const tap = (target: Target, label: string, ...kids: SVGElement[]) => {
    const g = s('g', {
      class: 'hud-tap',
      role: 'button',
      tabindex: 0,
      'aria-label': label,
      'data-t': target,
      on: {
        click: () => onTap(target),
        keydown: ((e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onTap(target);
          }
        }) as EventListener,
      },
    });
    g.append(...kids);
    svg.append(g);
  };
  const pair = (mm: number | null, prefix = '') =>
    mm === null ? [s('tspan', { class: 'hud-ask' }, 'tap to set')] : [s('tspan', { class: 'hud-in' }, `${prefix}${inch(mm)}`), s('tspan', { class: 'hud-mm', dx: 7 }, metric(mm))];

  /* ---- sizes ---- */
  const size = (t: Target, name: string, mm: number | null, x: number, y: number, prefix = '') =>
    tap(
      t,
      `${name} ${mm === null ? 'not set' : `${prefix}${inch(mm)} inch, ${metric(mm)} millimeters`}. Tap to edit.`,
      s('rect', { x: x - 64, y: y - 15, width: 128, height: 44, class: 'hud-hit' }),
      s('text', { x, y, class: 'hud-name' }, name),
      s('text', { x, y: y + 17, class: 'hud-val' }, ...pair(mm, prefix)),
    );
  const xRight = Math.min((a[0] + FACE) / 2 + 4, 252);
  const xLeft = Math.min((b[0] + FAR) / 2, 82);
  const beside = (y: number) => (od ? y - 28 : y + 21);
  size('d1', 'First Diameter', p.d1, xRight, beside(y1));
  size('d2', 'Second Diameter', p.d2, Math.max(xLeft, 68), beside(y2));
  const len = p.length ?? sol.length;
  const yLen = od ? y1 + 48 : y1 - 58;
  const yDim = od ? yLen - 15 : yLen + 25;
  svg.append(s('path', { d: `M${a[0]} ${yDim}H${FACE}M${a[0] + 6} ${yDim - 4}L${a[0]} ${yDim}L${a[0] + 6} ${yDim + 4}M${FACE - 6} ${yDim - 4}L${FACE} ${yDim}L${FACE - 6} ${yDim + 4}`, class: 'hud-dim' }));
  size('length', 'Length', len, xRight, yLen, 'Z−');

  /* ---- step line / blend is tappable once it is an angle or a blend ---- */
  if (p.step.kind !== 'square') tap('step', p.step.kind === 'angle' ? 'Corner angle. Tap to edit.' : 'Double-radius blend. Tap to edit.', s('path', { d: stepPath, class: 'hud-hitline' }));

  /* ---- what is on each corner ---- */
  const note = (x: number, y: number, anchor: 'start' | 'end', ...kids: SVGElement[]) => svg.append(s('text', { x, y, class: 'hud-note', 'text-anchor': anchor }, ...kids));
  const radius = (mm: number | null) => (mm === null ? [s('tspan', { class: 'hud-ask' }, 'R = ?')] : pair(mm, 'R'));
  const inPart = (y: number) => (od ? y + 17 : y - 8);
  const inAir = (y: number) => (od ? y - 9 : y + 18);
  const angleText = (f: { angle: number } | undefined) => s('tspan', { class: f ? 'hud-ang' : 'hud-ask' }, f ? `${f.angle.toFixed(2)}°` : 'angle = ?');
  const frontAngle = sol.features.find((f) => f.kind === 'angle' && f.corner === 'front') as { angle: number } | undefined;
  if (p.front.kind === 'radius') note(FACE - R - 4, inPart(y1), 'end', ...radius(p.front.radius));
  if (p.front.kind === 'angle') note(FACE - R - 4, inPart(y1), 'end', angleText(frontAngle));
  if (p.step.kind === 'double') {
    note(a[0] - 6, inPart(y1), 'end', ...radius(blend?.kind === 'double' ? blend.first.radius : p.step.r1));
    note(Math.max(b[0] + 8, 137), inAir(y2), 'start', ...radius(blend?.kind === 'double' ? blend.second.radius : p.step.r2));
  } else {
    if (p.startRadius) note(a[0] - 8, inPart(y1), 'end', ...radius(p.startRadius));
    if (p.endRadius) note(Math.max(b[0] + 8, 137), inAir(y2), 'start', ...radius(p.endRadius));
    if (p.step.kind === 'angle') note((a[0] + b[0]) / 2 - 16, (y1 + y2) / 2 + 4, 'end', angleText(stepAngle as { angle: number } | undefined));
  }

  /* ---- corners ---- */
  const corner = (id: CornerId, at: P, name: string) =>
    tap(id, `${name}${selected === id ? ', selected' : ''}. Tap to select.`, s('circle', { cx: at[0], cy: at[1], r: 22, class: 'hud-hit' }), s('circle', { cx: at[0], cy: at[1], r: selected === id ? 9 : 6, class: `hud-dot ${selected === id ? 'on' : ''}` }));
  corner('front', front.length > 1 ? [(front[0]![0] + front[1]![0]) / 2, (front[0]![1] + front[1]![1]) / 2] : front[0]!, CORNER_NAME.front);
  corner('stepStart', a, CORNER_NAME.stepStart);
  corner('stepEnd', b, CORNER_NAME.stepEnd);
  return svg;
}

export const CORNER_NAME: Record<CornerId, string> = {
  front: 'Front corner',
  stepStart: 'Step corner at the first diameter',
  stepEnd: 'Step corner at the second diameter',
};
