import type { ArcCode, StepProfile, StepSolution, XZ } from '../../core/contour/step';
import type { Presentation, ResultRow, ResultSection } from '../../core/results';
import { dualFrom } from '../../core/units';
import { CORNER_NAME } from './diagram';

export const ARC_TEXT: Record<ArcCode, string> = { G2: 'G2 CW', G3: 'G3 CCW' };
const COLS: ResultSection['cols'] = [
  { t: 'in', s: 'ENGLISH' },
  { t: 'mm', s: 'METRIC' },
];

/** Solved step → plain-English summary. Nothing but the reason is shown unless every value is determined. */
export function presentContour(p: StepProfile, sol: StepSolution, exampleSizes: string[]): Presentation {
  const title = `Contour IQ — ${p.side === 'od' ? 'OD' : 'ID bore'}`;
  if (sol.status !== 'green') {
    return {
      title,
      subtitle: 'Not solved yet',
      badges: [],
      status: { level: sol.status, text: sol.status === 'amber' ? 'ONE MORE THING NEEDED' : 'STOP — CHECK THE NUMBERS' },
      sections: [],
      messages: sol.messages.map((m) => ({ tone: 'warn', text: m.text })),
    };
  }
  const len = (label: string, mm: number): ResultRow => ({ label, dual: dualFrom(mm, 'mm'), size: 'normal' });
  const text = (label: string, t: string): ResultRow => ({ label, text: t, size: 'normal' });
  const point = (name: string, q: XZ) => [len(`${name} X (diameter)`, q.x), len(`${name} Z`, q.z)];
  const section = (t: string, rows: ResultRow[]): ResultSection => ({ title: t, cols: COLS, rows });

  const sections = sol.features.map((f) => {
    if (f.kind === 'radius') return section(`Radius — ${CORNER_NAME[f.corner].toLowerCase()}`, [...point('Start', f.start), ...point('Stop', f.end), len('Radius', f.radius), text('Direction', ARC_TEXT[f.code])]);
    if (f.kind === 'angle') {
      return section(`Angle — ${f.corner === 'front' ? 'front corner' : 'step'}`, [
        ...point('Start', f.start),
        ...point('Stop', f.end),
        text('Angle from centerline', `${f.angle.toFixed(4)}°`),
        text('Angle from front face', `${(90 - f.angle).toFixed(4)}°`),
        len(f.corner === 'front' ? 'Diameter at the face' : 'First diameter', f.start.x),
        len(f.corner === 'front' ? 'First diameter' : 'Second diameter', f.end.x),
      ]);
    }
    return section('Double-radius blend', [
      ...point('Start', f.start),
      ...(f.tangent ? point('Tangent point', f.firstEnd) : [...point('First arc stop', f.firstEnd), ...point('Second arc start', f.secondStart)]),
      ...point('End', f.end),
      len('First radius', f.first.radius),
      text('First arc', ARC_TEXT[f.first.code]),
      len('Second radius', f.second.radius),
      text('Second arc', ARC_TEXT[f.second.code]),
    ]);
  });
  sections.push(
    section('Sizes', [
      len('First diameter', p.d1!),
      len('First diameter runs to Z', -sol.length!),
      ...(sol.stepEnd! - sol.length! > 1e-6 ? [len('Second diameter reached at Z', -sol.stepEnd!)] : []),
      len('Second diameter', p.d2!),
    ]),
  );
  return {
    title,
    subtitle: 'Points & tangents · X is diameter · Z0 is the front face',
    badges: [],
    ...(exampleSizes.length ? { status: { level: 'amber' as const, text: `STILL USING EXAMPLE SIZES: ${exampleSizes.join(', ')}` } } : {}),
    sections,
    messages: sol.messages.map((m) => ({ tone: 'info', text: m.text })),
  };
}
