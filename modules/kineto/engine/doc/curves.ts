import type { Curve } from './data';

/** Index of the last frame whose time is <= t (frames sorted). -1 if t is before the first. */
export function frameAt(times: number[], t: number): number {
  let lo = 0, hi = times.length - 1;
  if (hi < 0 || t < times[0]) return -1;
  if (t >= times[hi]) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Value of component `v` of a curve between frame i and i+1 at time t. */
export function curveValue(
  curve: Curve, v: number, t0: number, a: number, t1: number, b: number, t: number,
): number {
  if (curve === 'stepped') return a;
  const span = t1 - t0;
  if (span <= 0) return b;
  if (curve === 'linear') return a + (b - a) * ((t - t0) / span);
  const o = v * 4;
  return bezierY(t0, a, curve[o], curve[o + 1], curve[o + 2], curve[o + 3], t1, b, t);
}

/** Solves x(s) = t on a cubic bezier, returns y(s). */
export function bezierY(
  x0: number, y0: number, cx1: number, cy1: number, cx2: number, cy2: number, x1: number, y1: number, t: number,
): number {
  let lo = 0, hi = 1, s = (t - x0) / (x1 - x0);
  for (let i = 0; i < 24; i++) {
    const x = cubic(x0, cx1, cx2, x1, s);
    if (Math.abs(x - t) < 1e-7) break;
    if (x < t) lo = s;
    else hi = s;
    const dx = cubicD(x0, cx1, cx2, x1, s);
    const next = dx > 1e-9 ? s - (x - t) / dx : -1;
    s = next > lo && next < hi ? next : (lo + hi) / 2;
  }
  return cubic(y0, cy1, cy2, y1, s);
}

const cubic = (p0: number, p1: number, p2: number, p3: number, s: number) => {
  const u = 1 - s;
  return u * u * u * p0 + 3 * u * u * s * p1 + 3 * u * s * s * p2 + s * s * s * p3;
};
const cubicD = (p0: number, p1: number, p2: number, p3: number, s: number) => {
  const u = 1 - s;
  return 3 * u * u * (p1 - p0) + 6 * u * s * (p2 - p1) + 3 * s * s * (p3 - p2);
};

/** CSS-style ease [x1, y1, x2, y2] (0..1 space) to absolute control points for one value. */
export function easeToCurve(ease: number[], t0: number, a: number, t1: number, b: number): number[] {
  return [t0 + ease[0] * (t1 - t0), a + ease[1] * (b - a), t0 + ease[2] * (t1 - t0), a + ease[3] * (b - a)];
}
