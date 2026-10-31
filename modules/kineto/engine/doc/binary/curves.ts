import type { J } from './context';
import type { BinaryOutput } from './output';

const STEPPED = 1, BEZIER = 2;

/** Bezier count core allocates for a timeline: one per value for each key with a bezier curve (last key excluded). */
export function bezierCount(keys: J[], values: number): number {
  let n = 0;
  for (let i = 0; i < keys.length - 1; i++) if (Array.isArray(keys[i].curve)) n += values;
  return n;
}

/** Curve of key `k`, written after key k+1 the way core binary/timelines.ts reads it. */
export function writeCurve(out: BinaryOutput, key: J, values: number) {
  const curve = key.curve;
  if (curve === 'stepped') return out.byte(STEPPED);
  if (!Array.isArray(curve)) return out.byte(0);
  out.byte(BEZIER);
  for (let v = 0; v < values; v++) for (let i = 0; i < 4; i++) out.float(curve[v * 4 + i]);
}

/**
 * `frameCount, bezierCount, time, values, (time, values, curve)*` for a curve timeline.
 * `value` writes one key's values; `count` how many values each key has.
 */
export function writeKeys(out: BinaryOutput, keys: J[], count: number, value: (key: J) => void, withBezierCount = true) {
  out.int(keys.length);
  if (withBezierCount) out.int(bezierCount(keys, count));
  keys.forEach((key, i) => {
    out.float(key.time ?? 0);
    value(key);
    if (i > 0) writeCurve(out, keys[i - 1], count);
  });
}

/** One float value per key, as core json readTimeline1 defaults it. */
export const floats = (out: BinaryOutput, names: string[], defaults: number[]) => (key: J) => {
  names.forEach((n, i) => out.float(key[n] ?? defaults[i]));
};
