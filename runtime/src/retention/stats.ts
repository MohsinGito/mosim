/** Ranges and seeded randomness for the retention core (doc 22). */
import type { Share } from "./types";

/**
 * A 95% range wider than this tells nothing yet: the tab says "not enough players yet" instead of
 * two numbers (doc 22, rule 3). It is about how much the data says, not about the game.
 */
export const MAX_RANGE = 0.3;
const Z = 1.959964;

/** `k` of `n` with its Wilson 95% interval. */
export function share(k: number, n: number): Share {
  if (n <= 0) return { k, n, value: 0, lo: 0, hi: 1, wide: true };
  const p = k / n;
  const z2 = Z * Z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  const lo = Math.max(0, centre - half);
  const hi = Math.min(1, centre + half);
  return { k, n, value: p, lo, hi, wide: hi - lo > MAX_RANGE };
}

/** A small, fast seeded generator (mulberry32): the same seed plays the same run. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The `q` quantile (0–1) of numbers, sorted inside. */
export function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (pos - lo);
}

/** A stable hash of a JSON-able value (cache keys). */
export function hashOf(value: unknown): string {
  const text = JSON.stringify(value);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

/** `0.314` → `31%`. */
export function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

/** `31% (24–38%)`, or "not enough players yet" when the range is too wide. */
export function shareText(s: Share): string {
  if (s.wide) return "not enough players yet";
  return `${pct(s.value)} (${Math.round(s.lo * 100)}–${pct(s.hi)})`;
}
