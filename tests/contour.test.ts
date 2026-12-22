import { describe, expect, it } from 'vitest';
import { type StepProfile, type XZ, gcodeText, solveStep } from '../src/core/contour/step';

const I = 25.4;
const OD: StepProfile = { side: 'od', d1: 1 * I, length: 1 * I, d2: 2 * I, end2: null, front: { kind: 'square' }, step: { kind: 'square' }, startRadius: null, endRadius: null };
const ID: StepProfile = { ...OD, side: 'id', d1: 2 * I, d2: 1 * I };
const ok = (p: StepProfile) => {
  const r = solveStep(p);
  if (r.status !== 'green') throw new Error(r.messages.map((m) => m.text).join(' '));
  return r;
};
const at = (p: XZ, x: number, z: number) => {
  expect(p.x / I).toBeCloseTo(x, 6);
  expect(p.z / I).toBeCloseTo(z, 6);
};
const feature = <K extends string>(p: StepProfile, kind: K) => ok(p).features.find((f) => f.kind === kind) as Extract<ReturnType<typeof ok>['features'][number], { kind: K }>;

/** Independent check: rebuild every arc's center from its two ends, R and G-code direction, then test tangency with its neighbours. */
function checkSmooth(p: StepProfile, corners = 0) {
  const { moves } = ok(p);
  const pt = (m: XZ) => ({ z: m.z, r: m.x / 2 });
  const dirs: { in: number[]; out: number[] }[] = [];
  for (let i = 1; i < moves.length; i++) {
    const a = pt(moves[i - 1]!);
    const b = pt(moves[i]!);
    const dz = b.z - a.z;
    const dr = b.r - a.r;
    const c = Math.hypot(dz, dr);
    const m = moves[i]!;
    if (m.code === 'G1') {
      dirs.push({ in: [dz / c, dr / c], out: [dz / c, dr / c] });
      continue;
    }
    const cw = m.code === 'G2';
    const h = Math.sqrt(Math.max(0, m.radius! ** 2 - (c / 2) ** 2));
    // center lies to the right of travel for G2, left for G3 (sweep ≤ 180°)
    const n = cw ? [dr / c, -dz / c] : [-dr / c, dz / c];
    const o = { z: (a.z + b.z) / 2 + n[0]! * h, r: (a.r + b.r) / 2 + n[1]! * h };
    const tan = (q: { z: number; r: number }) => {
      const v = [(q.z - o.z) / m.radius!, (q.r - o.r) / m.radius!];
      return cw ? [v[1]!, -v[0]!] : [-v[1]!, v[0]!];
    };
    dirs.push({ in: tan(a), out: tan(b) });
  }
  let sharp = 0;
  for (let i = 1; i < dirs.length; i++) {
    const [z1, r1] = dirs[i - 1]!.out as [number, number];
    const [z2, r2] = dirs[i]!.in as [number, number];
    if (Math.hypot(z1 - z2, r1 - r2) > 1e-6) sharp++;
  }
  expect(sharp).toBe(corners);
}

describe('contour — radius', () => {
  it('shop case: OD front corner R.25 on Ø2 → X1.5 Z0 to X2 Z-.25, G3', () => {
    const f = feature({ ...OD, d1: 2 * I, d2: 3 * I, front: { kind: 'radius', radius: 0.25 * I } }, 'radius');
    at(f.start, 1.5, 0);
    at(f.end, 2, -0.25);
    expect(f.code).toBe('G3');
  });
  it('shop case: bore-bottom corner R.25, Ø1.0 at Z-1 → X1 Z-.75 to X.5 Z-1, G3', () => {
    const f = feature({ ...ID, d1: 1 * I, d2: 0.25 * I, startRadius: 0.25 * I }, 'radius');
    at(f.start, 1, -0.75);
    at(f.end, 0.5, -1);
    expect(f.code).toBe('G3');
  });
  it('OD step: G2 into the step, G3 onto the second diameter', () => {
    const p = { ...OD, end2: 2 * I, startRadius: 0.125 * I, endRadius: 0.25 * I };
    const [a, b] = ok(p).features as Extract<ReturnType<typeof ok>['features'][number], { kind: 'radius' }>[];
    expect([a!.code, b!.code]).toEqual(['G2', 'G3']);
    at(a!.start, 1, -0.875);
    at(a!.end, 1.25, -1);
    at(b!.start, 1.5, -1);
    at(b!.end, 2, -1.25);
    checkSmooth(p);
  });
  it('ID step mirrors it: G3 then G2; front corner is G2', () => {
    const p: StepProfile = { ...ID, end2: 2 * I, front: { kind: 'radius', radius: 0.1 * I }, startRadius: 0.125 * I, endRadius: 0.25 * I };
    expect(ok(p).moves.map((m) => m.code)).toEqual(['G1', 'G2', 'G1', 'G3', 'G1', 'G2', 'G1']);
    checkSmooth(p);
  });
  it('red when a radius does not fit on the step, the bar, or the first diameter', () => {
    expect(solveStep({ ...OD, startRadius: 0.51 * I }).status).toBe('red');
    expect(solveStep({ ...OD, startRadius: 0.3 * I, endRadius: 0.3 * I }).status).toBe('red');
    expect(solveStep({ ...OD, front: { kind: 'radius', radius: 0.6 * I } }).status).toBe('red');
    expect(solveStep({ ...OD, length: 0.3 * I, front: { kind: 'radius', radius: 0.2 * I }, startRadius: 0.2 * I }).status).toBe('red');
  });
});

describe('contour — angle', () => {
  const step = (end: number | null, angle: number | null, length: number | null = 1): StepProfile => ({ ...OD, length: length === null ? null : length * I, step: { kind: 'angle', end: end === null ? null : end * I, angle } });
  it('angle solved from the two diameters and end points', () => {
    const f = feature(step(1.5, null), 'angle');
    expect(f.angle).toBeCloseTo(45, 9);
    at(f.start, 1, -1);
    at(f.end, 2, -1.5);
  });
  it('end point solved from the angle; start point solved from the angle', () => {
    at(feature(step(null, 30), 'angle').end, 2, -(1 + 0.5 / Math.tan(Math.PI / 6)));
    at(feature(step(2, 45, null), 'angle').start, 1, -1.5);
  });
  it('blank angle is allowed but asks for what is missing, never guesses', () => {
    const r = solveStep(step(null, null));
    expect(r.status).toBe('amber');
    expect(r.moves).toEqual([]);
    expect(r.messages[0]!.text).toMatch(/where it ends, or enter the angle/);
  });
  it('red when all three are given and disagree; rounded print angle is accepted', () => {
    expect(solveStep(step(1.5, 40)).status).toBe('red');
    expect(solveStep(step(1.8, 32.005)).status).toBe('green');
  });
  it('radius into the angle stays tangent (hand case Ø1→Ø2 at 45°, R.25)', () => {
    const p = { ...step(1.5, null), end2: 3 * I, startRadius: 0.25 * I, endRadius: 0.1 * I };
    const f = feature(p, 'radius');
    at(f.start, 1, -0.896447);
    at(f.end, 1.146447, -1.073223);
    checkSmooth(p);
  });
  it('front chamfer from any two values, OD and ID', () => {
    const front = (faceDia: number | null, end: number | null, angle: number | null) => ({ kind: 'angle' as const, faceDia: faceDia === null ? null : faceDia * I, end: end === null ? null : end * I, angle });
    at(feature({ ...OD, front: front(null, 0.1, 45) }, 'angle').start, 0.8, 0);
    at(feature({ ...OD, front: front(0.8, null, 45) }, 'angle').end, 1, -0.1);
    expect(feature({ ...OD, front: front(0.8, 0.1, null) }, 'angle').angle).toBeCloseTo(45, 9);
    at(feature({ ...ID, front: front(null, 0.1, 45) }, 'angle').start, 2.2, 0);
    expect(solveStep({ ...OD, front: front(1.2, 0.1, null) }).status).toBe('red');
    expect(solveStep({ ...OD, front: front(null, 0.1, null) }).status).toBe('amber');
  });
});

describe('contour — double radius', () => {
  const dbl = (r1: number | null, r2: number | null, end: number | null = null, length: number | null = 1): StepProfile => ({ ...OD, length: length === null ? null : length * I, end2: 4 * I, step: { kind: 'double', r1: r1 === null ? null : r1 * I, r2: r2 === null ? null : r2 * I, end: end === null ? null : end * I } });
  it('R.5 + R.5 on a .5 rise: 60° each, tangent point halfway, run = .8660', () => {
    const f = feature(dbl(0.5, 0.5), 'double');
    at(f.start, 1, -1);
    at(f.firstEnd, 1.5, -(1 + 0.5 * Math.sin(Math.PI / 3)));
    at(f.end, 2, -(1 + Math.sin(Math.PI / 3)));
    expect([f.first.code, f.second.code]).toEqual(['G2', 'G3']);
    checkSmooth(dbl(0.5, 0.5));
  });
  it('unequal radii stay tangent, OD and ID; ID is G3 then G2', () => {
    checkSmooth(dbl(0.75, 0.2));
    const id: StepProfile = { ...dbl(0.75, 0.2), side: 'id', d1: 2 * I, d2: 1 * I };
    checkSmooth(id);
    const f = feature(id, 'double');
    expect([f.first.code, f.second.code]).toEqual(['G3', 'G2']);
  });
  it('small radii: 90° each with a straight face, still smooth, and it says so', () => {
    const p = dbl(0.1, 0.2);
    const f = feature(p, 'double');
    expect(f.tangent).toBe(false);
    at(f.firstEnd, 1.2, -1.1);
    at(f.secondStart, 1.6, -1.1);
    at(f.end, 2, -1.3);
    expect(ok(p).messages.some((m) => /straight face/.test(m.text))).toBe(true);
    checkSmooth(p);
  });
  it('solves a missing radius or a missing start from the other values', () => {
    const end = 1 + Math.sin(Math.PI / 3);
    expect(feature(dbl(0.5, null, end), 'double').second.radius / I).toBeCloseTo(0.5, 6);
    expect(feature(dbl(null, 0.2, 1.3), 'double').first.radius / I).toBeCloseTo(0.1, 6);
    expect(ok(dbl(0.5, 0.5, end, null)).length! / I).toBeCloseTo(1, 6);
  });
  it('amber when more is needed, red on a conflict', () => {
    expect(solveStep(dbl(null, null)).status).toBe('amber');
    expect(solveStep(dbl(0.5, null)).status).toBe('amber');
    expect(solveStep(dbl(0.5, 0.5, 1.5)).status).toBe('red');
    expect(solveStep(dbl(3, null, 1.6)).status).toBe('red');
  });
});

describe('contour — program', () => {
  it('starts at the front face and ends every block with a semicolon', () => {
    const p: StepProfile = { ...OD, end2: 2 * I, startRadius: 0.125 * I };
    expect(gcodeText(ok(p).moves, 'in').split('\n')).toEqual(['(CONTOUR IQ PROFILE ONLY - INCH);', 'G1 X1.0000 Z0.0000;', 'G1 X1.0000 Z-0.8750;', 'G2 X1.2500 Z-1.0000 R0.1250;', 'G1 X2.0000 Z-1.0000;', 'G1 X2.0000 Z-2.0000;']);
    expect(gcodeText(ok(p).moves, 'mm')).toContain('G2 X31.750 Z-25.400 R3.175;');
  });
  it('no coordinates at all unless solved', () => {
    for (const bad of [{ ...OD, d2: OD.d1 }, { ...OD, length: null }, { ...OD, end2: 0.5 * I }, { ...OD, d1: Number.NaN }]) {
      const r = solveStep(bad);
      expect(r.status).not.toBe('green');
      expect(r.moves).toEqual([]);
      expect(r.features).toEqual([]);
    }
  });
  it('an undercut step is flagged but solved with the arcs reversed', () => {
    const p = { ...OD, d1: 2 * I, d2: 1 * I, end2: 2 * I, startRadius: 0.1 * I, endRadius: 0.1 * I };
    expect(ok(p).messages[0]!.text).toMatch(/undercut/);
    checkSmooth(p);
  });
});
