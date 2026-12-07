import type { Curve, Keys, StepKeys } from "./model";

/** Index of the last key at or before `t` (-1 before the first). */
export function keyAt(times: ArrayLike<number>, t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  if (hi < 0 || t < (times[0] ?? 0)) return -1;
  if (t >= (times[hi] ?? 0)) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((times[mid] ?? 0) <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function cubic(p0: number, p1: number, p2: number, p3: number, s: number): number {
  const u = 1 - s;
  return u * u * u * p0 + 3 * u * u * s * p1 + 3 * u * s * s * p2 + s * s * s * p3;
}

/** Straight pieces a bezier key is read through (as Spine does; measured, doc 19a). */
const BEZIER_PIECES = 10;

/**
 * Value of a cubic bezier from (t0,v0) to (t3,v3) with absolute handles, at time t. Read like
 * Spine: through `BEZIER_PIECES` straight pieces at even steps along the curve, at the first
 * piece that reaches t (a handle past the next key bends time back; the first crossing wins).
 */
export function bezierAt(
  t0: number,
  v0: number,
  t1: number,
  v1: number,
  t2: number,
  v2: number,
  t3: number,
  v3: number,
  t: number,
): number {
  if (t3 <= t0) return v3;
  let px = t0;
  let pv = v0;
  for (let i = 1; i <= BEZIER_PIECES; i++) {
    const s = i / BEZIER_PIECES;
    const x = cubic(t0, t1, t2, t3, s);
    const v = cubic(v0, v1, v2, v3, s);
    if (x >= t) return x === px ? v : pv + ((v - pv) * (t - px)) / (x - px);
    px = x;
    pv = v;
  }
  return t3 === px ? v3 : pv + ((v3 - pv) * (t - px)) / (t3 - px);
}

/** Interpolated value `k` of key `i` towards key `i + 1` at time t. */
function between(keys: Keys, i: number, k: number, t: number): number {
  const { n, times, values, curves } = keys;
  const t0 = times[i] ?? 0;
  const v0 = values[i * n + k] ?? 0;
  if (i + 1 >= times.length) return v0;
  const curve: Curve = curves[i] ?? 0;
  if (curve === 1) return v0;
  const t3 = times[i + 1] ?? t0;
  const v3 = values[(i + 1) * n + k] ?? v0;
  if (curve === 0) {
    const span = t3 - t0;
    return span <= 0 ? v3 : v0 + ((v3 - v0) * (t - t0)) / span;
  }
  const b = k * 4;
  return bezierAt(
    t0,
    v0,
    curve[b] ?? t0,
    curve[b + 1] ?? v0,
    curve[b + 2] ?? t3,
    curve[b + 3] ?? v3,
    t3,
    v3,
    t,
  );
}

/**
 * Samples every value of `keys` at time t into `out`. Before the first key, the first key's
 * values; after the last, the last's. Returns false when there are no keys.
 */
export function sample(keys: Keys, t: number, out: number[] | Float64Array): boolean {
  const count = keys.times.length;
  if (count === 0) return false;
  const i = Math.max(0, keyAt(keys.times, t));
  const before = t < (keys.times[0] ?? 0);
  for (let k = 0; k < keys.n; k++) {
    out[k] = before ? (keys.values[k] ?? 0) : between(keys, i, k, t);
  }
  return true;
}

/** One value of `keys` at time t. */
export function sample1(keys: Keys, t: number, k = 0): number {
  if (keys.times.length === 0) return 0;
  if (t < (keys.times[0] ?? 0)) return keys.values[k] ?? 0;
  return between(keys, Math.max(0, keyAt(keys.times, t)), k, t);
}

/** The stepped value at time t, or undefined before the first key. */
export function stepAt<T>(keys: StepKeys<T>, t: number): T | undefined {
  const i = keyAt(keys.times, t);
  return i < 0 ? undefined : keys.values[i];
}
