/**
 * Curve keys (doc 19, Curves): the master layer under poses. A key is `[frame, value]` (linear to
 * the next key), `[frame, value, "step" | "smooth" | "linear"]`, or `[frame, value, in, out]` with
 * explicit slopes in value per frame (broken when `in` and `out` differ). The gap after a key plays
 * by that key's kind: linear, a hold (step), or a Hermite curve through both keys' slopes.
 */

export type KeyKind = "linear" | "step" | "smooth";

export type CurveKey =
  | [number, number]
  | [number, number, KeyKind]
  | [number, number, number, number];

export const CURVE_CHANNELS = ["rotate", "x", "y", "scaleX", "scaleY", "shearX", "shearY"] as const;
export type CurveChannel = (typeof CURVE_CHANNELS)[number];

/** Joint → channel → keys. */
export type CurveSet = Record<string, Partial<Record<CurveChannel, CurveKey[]>>>;

/** How the gap after this key plays. */
export function kindOf(key: CurveKey): KeyKind | "tangent" {
  if (key.length === 4) return "tangent";
  return key.length === 3 ? key[2] : "linear";
}

/** Explicit slopes of a key (`null` when it has none). */
export function slopesOf(key: CurveKey): [number, number] | null {
  return key.length === 4 ? [key[2], key[3]] : null;
}

/** A key with new kind (tangent keys keep their slopes until another kind is picked). */
export function withKind(key: CurveKey, kind: KeyKind): CurveKey {
  return kind === "linear" ? [key[0], key[1]] : [key[0], key[1], kind];
}

/** Keys sorted by frame (one per frame, the last written wins). */
export function sortKeys(keys: readonly CurveKey[]): CurveKey[] {
  const byFrame = new Map<number, CurveKey>();
  for (const k of keys) byFrame.set(k[0], k);
  return [...byFrame.values()].sort((a, b) => a[0] - b[0]);
}

/** Auto slope at key i: through its neighbours, flat on a peak or at an end (no overshoot). */
function autoSlope(keys: readonly CurveKey[], i: number): number {
  const a = keys[i - 1];
  const b = keys[i];
  const c = keys[i + 1];
  if (!a || !b || !c) return 0;
  if ((b[1] - a[1]) * (c[1] - b[1]) <= 0) return 0;
  const span = c[0] - a[0];
  return span > 0 ? (c[1] - a[1]) / span : 0;
}

/** The slope leaving key i (towards i + 1). */
export function outSlope(keys: readonly CurveKey[], i: number): number {
  const k = keys[i];
  if (!k) return 0;
  const s = slopesOf(k);
  if (s) return s[1];
  const kind = kindOf(k);
  if (kind === "smooth") return autoSlope(keys, i);
  const n = keys[i + 1];
  if (!n || kind === "step") return 0;
  return n[0] > k[0] ? (n[1] - k[1]) / (n[0] - k[0]) : 0;
}

/** The slope arriving at key i (from i - 1). */
export function inSlope(keys: readonly CurveKey[], i: number): number {
  const k = keys[i];
  if (!k) return 0;
  const s = slopesOf(k);
  if (s) return s[0];
  if (kindOf(k) === "smooth") return autoSlope(keys, i);
  const p = keys[i - 1];
  if (!p) return 0;
  return k[0] > p[0] ? (k[1] - p[1]) / (k[0] - p[0]) : 0;
}

/**
 * Value of sorted keys at frame f. Before the first key, the first value; after the last, the
 * last value (the caller decides what outside means by adding anchor keys).
 */
export function keyValue(keys: readonly CurveKey[], f: number): number {
  const first = keys[0];
  if (!first) return 0;
  if (f <= first[0]) return first[1];
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = keys[i] as CurveKey;
    const b = keys[i + 1] as CurveKey;
    if (f > b[0]) continue;
    const span = b[0] - a[0];
    if (span <= 0 || f === b[0]) return b[1];
    const kind = kindOf(a);
    if (kind === "step") return a[1];
    const u = (f - a[0]) / span;
    if (kind === "linear") return a[1] + (b[1] - a[1]) * u;
    // Hermite through both slopes (per frame, so scaled by the span).
    const m0 = outSlope(keys, i) * span;
    const m1 = inSlope(keys, i + 1) * span;
    const u2 = u * u;
    const u3 = u2 * u;
    return (
      (2 * u3 - 3 * u2 + 1) * a[1] +
      (u3 - 2 * u2 + u) * m0 +
      (-2 * u3 + 3 * u2) * b[1] +
      (u3 - u2) * m1
    );
  }
  return (keys[keys.length - 1] as CurveKey)[1];
}

/** A key's frame moved to `frame` (its value, kind and slopes kept). */
export function atFrame(key: CurveKey, frame: number): CurveKey {
  const out = [...key] as CurveKey;
  out[0] = frame;
  return out;
}

/** Number of keys in a curve set (Measure). */
export function countKeys(set: CurveSet | undefined): number {
  let n = 0;
  for (const chans of Object.values(set ?? {})) {
    for (const keys of Object.values(chans)) n += keys?.length ?? 0;
  }
  return n;
}

/** `#rgb`, `#rrggbb` or `#rrggbbaa` → 0..1 rgba (white when unreadable). */
export function hexColor(hex: string): [number, number, number, number] {
  let h = hex.trim().replace(/^#/, "");
  if (h.length === 3 || h.length === 4) {
    h = [...h].map((c) => c + c).join("");
  }
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h)) return [1, 1, 1, 1];
  const c = (i: number) => Number.parseInt(h.slice(i, i + 2), 16) / 255;
  return [c(0), c(2), c(4), h.length >= 8 ? c(6) : 1];
}

/** 0..1 rgba → `#rrggbb` (or `#rrggbbaa` when not opaque). */
export function colorHex(c: readonly number[]): string {
  const b = (v: number | undefined) =>
    Math.round(Math.max(0, Math.min(1, v ?? 1)) * 255)
      .toString(16)
      .padStart(2, "0");
  const a = c[3] ?? 1;
  return `#${b(c[0])}${b(c[1])}${b(c[2])}${a < 0.999 ? b(a) : ""}`;
}
