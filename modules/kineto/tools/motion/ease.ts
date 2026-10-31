import type { Curve } from '../../engine/doc/data';
import type { Ease } from './spec';

export const EASES: Record<string, number[]> = {
  in: [0.5, 0, 1, 1],
  out: [0, 0, 0.5, 1],
  inOut: [0.45, 0, 0.55, 1],
  snap: [0.05, 0.75, 0.15, 1],
  overshoot: [0.25, 1.45, 0.55, 1],
  backIn: [0.6, -0.35, 0.75, 0.2],
};

export interface Key { t: number; v: number; ease: Ease }

/**
 * Bezier curve per segment. 'auto' uses monotone (Fritsch-Carlson) tangents: smooth through
 * breakdowns, flat at extremes, never overshooting between keys.
 */
export function curvesFor(keys: Key[], loop: boolean, duration: number): Curve[] {
  const n = keys.length;
  const slope = new Array<number>(n).fill(0);
  const sec = (i: number) => {
    const a = keys[i], b = keys[i + 1];
    return b.t > a.t ? (b.v - a.v) / (b.t - a.t) : 0;
  };
  for (let i = 0; i < n; i++) {
    const e = keys[i].ease;
    if (e === 'hold' || e === 'stepped') continue;
    let prev: number | null = i > 0 ? sec(i - 1) : null;
    let next: number | null = i < n - 1 ? sec(i) : null;
    // A loop's ends meet: use the wrapped neighbour.
    if (loop && n > 2 && keys[n - 1].t >= duration - 1e-6) {
      if (i === 0) prev = sec(n - 2);
      if (i === n - 1) next = sec(0);
    }
    if (prev === null || next === null) { slope[i] = 0; continue; }
    if (prev * next <= 0) { slope[i] = 0; continue; }
    slope[i] = (2 * prev * next) / (prev + next);
  }
  if (loop && n > 2 && keys[n - 1].t >= duration - 1e-6) slope[n - 1] = slope[0];
  const out: Curve[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    const arrive = b.ease;
    if (a.ease === 'stepped') { out.push('stepped'); continue; }
    if (arrive === 'linear') { out.push('linear'); continue; }
    const dt = b.t - a.t;
    if (typeof arrive === 'object' || (typeof arrive === 'string' && EASES[arrive])) {
      const e = typeof arrive === 'object' ? arrive : EASES[arrive];
      out.push([a.t + e[0] * dt, a.v + e[1] * (b.v - a.v), a.t + e[2] * dt, a.v + e[3] * (b.v - a.v)]);
      continue;
    }
    const m0 = a.ease === 'hold' ? 0 : slope[i];
    const m1 = arrive === 'hold' ? 0 : slope[i + 1];
    out.push([a.t + dt / 3, a.v + (m0 * dt) / 3, b.t - dt / 3, b.v - (m1 * dt) / 3]);
  }
  out.push('linear');
  return out;
}

/** Monotone cubic through dense samples (for baked channels). */
export function smoothCurves(times: number[], values: number[]): Curve[] {
  return curvesFor(times.map((t, i) => ({ t, v: values[i], ease: 'auto' as Ease })), false, times[times.length - 1]);
}
