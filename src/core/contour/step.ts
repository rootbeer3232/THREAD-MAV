/**
 * Contour IQ — one lathe step: front face (Z0) → first diameter → step → second diameter.
 *
 * Internal units are mm. Diameters are diameters; lengths are POSITIVE distances from the front face and come out as
 * negative Z. `null` = the user left it blank (unknown), never a guess.
 *
 * Arc direction comes from which way the path turns, seen with +Z to the right and +X up (the Haas X-Z view):
 * turning right = G2 (clockwise), turning left = G3 (counterclockwise). The path always runs toward the chuck (Z−).
 */
export type Side = 'od' | 'id';
export type CornerId = 'front' | 'stepStart' | 'stepEnd';
export type Known = number | null;

export type FrontCorner =
  | { kind: 'square' }
  | { kind: 'radius'; radius: Known }
  /** Any two of: diameter at the face, where the angle ends, angle from the centerline. */
  | { kind: 'angle'; faceDia: Known; end: Known; angle: Known };

export type StepShape =
  | { kind: 'square' }
  /** Any two of: `length` (where it starts), where it ends, angle from the centerline. */
  | { kind: 'angle'; end: Known; angle: Known }
  /** Leave exactly one of `length`, end, r1, r2 blank and it is solved. */
  | { kind: 'double'; end: Known; r1: Known; r2: Known };

export interface StepProfile {
  side: Side;
  d1: Known;
  /** Where the first diameter's run stops (to the sharp corner, or the start of the angle / blend). */
  length: Known;
  d2: Known;
  /** Optional: how far the second diameter runs. */
  end2: Known;
  front: FrontCorner;
  step: StepShape;
  /** Radii on the two step corners; ignored while the step is a double-radius blend. */
  startRadius: Known;
  endRadius: Known;
}

/** x = diameter, z = signed position from the front face. */
export interface XZ {
  x: number;
  z: number;
}
export type ArcCode = 'G2' | 'G3';

export type Feature =
  | { kind: 'radius'; corner: CornerId; start: XZ; end: XZ; code: ArcCode; radius: number }
  | { kind: 'angle'; corner: 'front' | 'step'; start: XZ; end: XZ; angle: number }
  | {
      kind: 'double';
      start: XZ;
      /** End of the first arc. Same point as `secondStart` unless a straight face joins the arcs. */
      firstEnd: XZ;
      secondStart: XZ;
      end: XZ;
      first: { code: ArcCode; radius: number };
      second: { code: ArcCode; radius: number };
      tangent: boolean;
    };

export interface Move extends XZ {
  code: 'G1' | ArcCode;
  radius?: number;
}

export interface StepSolution {
  status: 'green' | 'amber' | 'red';
  messages: { level: 'red' | 'amber' | 'info'; text: string }[];
  features: Feature[];
  moves: Move[];
  /** Solved run of the first diameter and start of the second (positive lengths). */
  length: number | null;
  stepEnd: number | null;
}

/** Two derivations of one length may differ by print rounding (0.0005"). */
export const AGREE_MM = 0.0127;
const EPS = 1e-6;
const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const both = (mm: number) => `${(mm / 25.4).toFixed(4)}" (${mm.toFixed(3)} mm)`;

class Stop extends Error {
  constructor(
    readonly level: 'red' | 'amber',
    message: string,
  ) {
    super(message);
  }
}
const red = (text: string): never => {
  throw new Stop('red', text);
};
const need = (text: string): never => {
  throw new Stop('amber', text);
};

/**
 * Straight angled line: rise (per side), axial run and angle from the centerline. Any two known values of
 * start / end / angle fix the line when the rise is known.
 */
function solveAngle(rise: number, start: Known, end: Known, angle: Known, what: string): { start: number; end: number; angle: number } {
  if (angle !== null && !(angle > 0 && angle < 90)) red(`${what}: the angle must be more than 0° and less than 90° from the centerline.`);
  if (start !== null && end !== null) {
    const run = end - start;
    if (run <= EPS) red(`${what}: it must end farther from the front face than it starts.`);
    const solved = deg(Math.atan(rise / run));
    if (angle !== null && Math.abs(rise / Math.tan(rad(angle)) - run) > AGREE_MM) {
      red(`${what}: the numbers do not agree. The two diameters and the start and end points give ${solved.toFixed(4)}° from the centerline, but you entered ${angle}°. Clear one of them or check the print.`);
    }
    return { start, end, angle: solved };
  }
  if (angle === null) return need(`${what}: enter where it ends, or enter the angle.`);
  const run = rise / Math.tan(rad(angle));
  if (start !== null) return { start, end: start + run, angle };
  if (end !== null) return { start: end - run, end, angle };
  return need(`${what}: enter where it starts or where it ends.`);
}

/**
 * Double-radius blend between two parallel diameters. The arcs share a tangent, so both turn through the same angle θ:
 *   rise = (R1 + R2)(1 − cos θ),   run = (R1 + R2) sin θ
 * If the radii are too small to reach across the rise, each turns a full 90° with a straight face between them (run = R1 + R2).
 */
function solveDouble(rise: number, start: Known, end: Known, r1: Known, r2: Known) {
  const what = 'Double-radius blend';
  for (const r of [r1, r2]) if (r !== null && r <= 0) red(`${what}: each radius must be greater than zero.`);
  const runOf = (sum: number) => (sum <= rise ? sum : Math.sqrt(sum * sum - (sum - rise) ** 2));
  let a = r1;
  let b = r2;
  if (a === null || b === null) {
    const known = a ?? b;
    if (known === null) return need(`${what}: enter the two radius sizes.`);
    if (start === null || end === null) return need(`${what}: enter the other radius, or enter both where the blend starts and where it ends.`);
    const run = end - start;
    if (run <= EPS) red(`${what}: it must end farther from the front face than it starts.`);
    const sum = run <= rise ? run : (run * run + rise * rise) / (2 * rise);
    const other = sum - known;
    if (other <= EPS) red(`${what}: a ${both(known)} radius is too big for that start and end point.`);
    a = a ?? other;
    b = b ?? other;
  }
  const sum = a + b;
  const run = runOf(sum);
  if (start !== null && end !== null && Math.abs(end - start - run) > AGREE_MM) {
    red(`${what}: the numbers do not agree. Those two radii need ${both(run)} of length, but the start and end points are ${both(end - start)} apart. Clear one of them or check the print.`);
  }
  const from = start ?? (end !== null ? end - run : need(`${what}: enter where it starts or where it ends.`));
  const theta = sum <= rise ? Math.PI / 2 : Math.acos(1 - rise / sum);
  return { start: from, end: from + run, r1: a, r2: b, theta, tangent: sum >= rise - EPS };
}

export function solveStep(p: StepProfile): StepSolution {
  const out: StepSolution = { status: 'green', messages: [], features: [], moves: [], length: null, stepEnd: null };
  try {
    solve(p, out);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    // red / amber: no coordinates at all, only the reason
    return { status: e.level, messages: [{ level: e.level, text: e.message }], features: [], moves: [], length: null, stepEnd: null };
  }
  return out;
}

function solve(p: StepProfile, out: StepSolution): void {
  const numbers = [p.d1, p.length, p.d2, p.end2, p.startRadius, p.endRadius, ...Object.values(p.front), ...Object.values(p.step)];
  if (numbers.some((v) => typeof v === 'number' && !Number.isFinite(v))) red('One of the values is not a valid number.');
  const d1 = p.d1 ?? need('Enter the first diameter.');
  const d2 = p.d2 ?? need('Enter the second diameter.');
  if (d1 <= 0 || d2 <= 0) red('Diameters must be greater than zero.');
  if (Math.abs(d1 - d2) <= EPS) red('The first and second diameters are the same, so there is no step.');
  if (p.length !== null && p.length <= 0) red('The first diameter must have some length.');

  const up = d2 > d1 ? 1 : -1;
  const rise = Math.abs(d2 - d1) / 2;
  if ((p.side === 'od') !== up > 0) {
    out.messages.push({
      level: 'info',
      text: p.side === 'od' ? 'The second diameter is smaller than the first. That is an undercut when cutting toward the chuck — check tool clearance.' : 'The second bore is bigger than the first. That is an undercut when boring toward the chuck — check tool clearance.',
    });
  }
  const into: ArcCode = up > 0 ? 'G2' : 'G3';
  const onto: ArcCode = up > 0 ? 'G3' : 'G2';

  /* ---- front corner ---- */
  const moves: Move[] = [];
  const features: Feature[] = [];
  let frontEnd = 0;
  const f = p.front;
  if (f.kind === 'radius') {
    const R = f.radius ?? need('Front corner: enter the radius size.');
    if (R <= 0) red('Front corner: the radius must be greater than zero.');
    if (p.side === 'od' && 2 * R > d1 + EPS) red(`Front corner: a ${both(R)} radius is bigger than half the first diameter.`);
    const start = { x: d1 + (p.side === 'od' ? -2 : 2) * R, z: 0 };
    const end = { x: d1, z: -R };
    const code: ArcCode = p.side === 'od' ? 'G3' : 'G2';
    features.push({ kind: 'radius', corner: 'front', start, end, code, radius: R });
    moves.push({ code: 'G1', ...start }, { code, ...end, radius: R });
    frontEnd = R;
  } else if (f.kind === 'angle') {
    const what = 'Front corner angle';
    let face = f.faceDia;
    let end = f.end;
    let angle = f.angle;
    if (end !== null && end <= 0) red(`${what}: it must have some length.`);
    if (face === null) {
      if (end === null || angle === null) need(`${what}: enter two of these — diameter at the front face, where the angle ends, or the angle.`);
      if (!(angle! > 0 && angle! < 90)) red(`${what}: the angle must be more than 0° and less than 90° from the centerline.`);
      face = d1 + (p.side === 'od' ? -2 : 2) * end! * Math.tan(rad(angle!));
      if (face < 0) red(`${what}: that angle and length go past the centerline.`);
    } else {
      if (face < 0) red(`${what}: the diameter at the front face cannot be negative.`);
      if (p.side === 'od' ? face >= d1 - EPS : face <= d1 + EPS) red(`${what}: the diameter at the front face must be ${p.side === 'od' ? 'smaller' : 'bigger'} than the first diameter.`);
      if (end === null && angle === null) need(`${what}: enter where the angle ends, or enter the angle.`);
      ({ end, angle } = solveAngle(Math.abs(d1 - face) / 2, 0, end, angle, what));
    }
    const start = { x: face, z: 0 };
    const stop = { x: d1, z: -end! };
    features.push({ kind: 'angle', corner: 'front', start, end: stop, angle: angle! });
    moves.push({ code: 'G1', ...start }, { code: 'G1', ...stop });
    frontEnd = end!;
  } else moves.push({ code: 'G1', x: d1, z: 0 });

  /* ---- the step ---- */
  let stepStart: number;
  let stepEnd: number;
  let firstCut: number; // where the first diameter actually stops
  let lastCut: number; // where the second diameter actually begins
  const stepMoves: Move[] = [];
  if (p.step.kind === 'double') {
    const s = solveDouble(rise, p.length, p.step.end, p.step.r1, p.step.r2);
    stepStart = firstCut = s.start;
    stepEnd = lastCut = s.end;
    const drop = (r: number) => 2 * r * (1 - Math.cos(s.theta));
    const start = { x: d1, z: -s.start };
    const end = { x: d2, z: -s.end };
    const firstEnd = { x: d1 + up * drop(s.r1), z: -(s.start + s.r1 * Math.sin(s.theta)) };
    const secondStart = s.tangent ? firstEnd : { x: d2 - up * drop(s.r2), z: firstEnd.z };
    features.push({ kind: 'double', start, firstEnd, secondStart, end, first: { code: into, radius: s.r1 }, second: { code: onto, radius: s.r2 }, tangent: s.tangent });
    stepMoves.push({ code: into, ...firstEnd, radius: s.r1 });
    if (!s.tangent) {
      stepMoves.push({ code: 'G1', ...secondStart });
      out.messages.push({ level: 'info', text: `These two radii are too small to touch each other on this step, so a straight face joins them. For a true arc-into-arc blend they must add up to at least ${both(rise)}.` });
    }
    stepMoves.push({ code: onto, ...end, radius: s.r2 });
  } else {
    let phi = Math.PI / 2; // turn at each step corner = angle of the step from the centerline
    if (p.step.kind === 'angle') {
      const s = solveAngle(rise, p.length, p.step.end, p.step.angle, 'Step angle');
      stepStart = s.start;
      stepEnd = s.end;
      phi = rad(s.angle);
      features.push({ kind: 'angle', corner: 'step', start: { x: d1, z: -s.start }, end: { x: d2, z: -s.end }, angle: s.angle });
    } else stepStart = stepEnd = p.length ?? need('Enter the length the first diameter runs.');

    // corner radius: tangent length t = R·tan(turn / 2) back along both lines
    const Ra = p.startRadius ?? 0;
    const Rb = p.endRadius ?? 0;
    if (Ra < 0 || Rb < 0) red('A corner radius must be greater than zero.');
    const ta = Ra * Math.tan(phi / 2);
    const tb = Rb * Math.tan(phi / 2);
    const line = rise / Math.sin(phi);
    if (ta + tb > line + EPS) red(`${Ra && Rb ? 'Those corner radii do' : 'That corner radius does'} not fit on the step. The step face is only ${both(line)} long. Use a smaller radius, or use Double Radius.`);
    const dz = Math.cos(phi);
    const dx = 2 * up * Math.sin(phi);
    firstCut = stepStart - ta;
    lastCut = stepEnd + tb;
    if (Ra) {
      const start = { x: d1, z: -firstCut };
      const end = { x: d1 + dx * ta, z: -(stepStart + dz * ta) };
      features.push({ kind: 'radius', corner: 'stepStart', start, end, code: into, radius: Ra });
      stepMoves.push({ code: into, ...end, radius: Ra });
    }
    const faceEnd = { x: d2 - dx * tb, z: -(stepEnd - dz * tb) };
    if (line - ta - tb > EPS) stepMoves.push({ code: 'G1', ...faceEnd });
    if (Rb) {
      const end = { x: d2, z: -lastCut };
      features.push({ kind: 'radius', corner: 'stepEnd', start: faceEnd, end, code: onto, radius: Rb });
      stepMoves.push({ code: onto, ...end, radius: Rb });
    }
  }
  if (firstCut < frontEnd - EPS) {
    red(firstCut < 0 ? 'The step would start in front of the part face. Check the length, the angle or the radius.' : 'The front corner and the step overlap — the first diameter is too short for both. Check the length or use smaller sizes.');
  }
  if (firstCut - frontEnd > EPS) moves.push({ code: 'G1', x: d1, z: -firstCut });
  moves.push(...stepMoves);

  if (p.end2 !== null) {
    if (p.end2 < lastCut - EPS) red(`The second diameter stops at Z−${both(p.end2)}, before the step is finished at Z−${both(lastCut)}.`);
    if (p.end2 - lastCut > EPS) moves.push({ code: 'G1', x: d2, z: -p.end2 });
  }
  out.features = features;
  out.moves = moves;
  out.length = stepStart;
  out.stepEnd = stepEnd;
}

/* ---------- G-code text ---------- */

export type GUnit = 'in' | 'mm';

/** 4 places inch, 3 places metric, always with a decimal point and never "-0". */
function word(letter: string, mm: number, unit: GUnit): string {
  const t = (unit === 'in' ? mm / 25.4 : mm).toFixed(unit === 'in' ? 4 : 3);
  return letter + (Number(t) === 0 ? t.replace('-', '') : t);
}

/** One block split into words; the last word carries the end-of-block semicolon. */
export function gcodeWords(m: Move, unit: GUnit): string[] {
  const w = [m.code as string, word('X', m.x, unit), word('Z', m.z, unit)];
  if (m.radius !== undefined) w.push(word('R', m.radius, unit));
  w[w.length - 1] += ';';
  return w;
}

export function gcodeText(moves: Move[], unit: GUnit): string {
  return [`(CONTOUR IQ PROFILE ONLY - ${unit === 'in' ? 'INCH' : 'METRIC MM'});`, ...moves.map((m) => gcodeWords(m, unit).join(' '))].join('\n');
}
