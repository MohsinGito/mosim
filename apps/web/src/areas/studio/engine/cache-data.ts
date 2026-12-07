import type { IndexTrackView } from "@/generated/IndexTrackView";

/*
 * The media cache's file formats and the pure picks around them (kept apart from the workers so
 * tests can load them).
 */

/** Lowest and highest sample per step, at a few zoom levels (finest first). */
export interface Peaks {
  /** Steps per second at the finest level. */
  rate: number;
  levels: { merged: number; values: Int8Array }[];
}

/** Reads the core's `peaks.bin` (see `crates/media/src/peaks.rs`). */
export function parsePeaks(buf: ArrayBuffer): Peaks | null {
  const v = new DataView(buf);
  if (buf.byteLength < 12 || v.getUint32(0, false) !== 0x4d504b31) return null;
  const rate = v.getUint32(4, true);
  const count = v.getUint32(8, true);
  const levels: Peaks["levels"] = [];
  let at = 12;
  for (let i = 0; i < count; i++) {
    if (at + 8 > buf.byteLength) return null;
    const merged = v.getUint32(at, true);
    const n = v.getUint32(at + 4, true);
    at += 8;
    if (at + n * 2 > buf.byteLength) return null;
    levels.push({ merged, values: new Int8Array(buf, at, n * 2) });
    at += n * 2;
  }
  return { rate, levels };
}

/**
 * The coarsest level that still has at least one value per pixel, and how many seconds each of
 * its values covers.
 */
export function peakLevel(p: Peaks, pxPerSec: number): Peaks["levels"][number] | undefined {
  let best = p.levels[0];
  for (const l of p.levels) if (p.rate / l.merged >= pxPerSec) best = l;
  return best;
}

export interface ThumbMeta {
  times: number[];
  tileW: number;
  tileH: number;
  /** Tiles per row in the strip picture. */
  cols: number;
}

/** A video's thumbnail strip: one small picture per time, side by side in one JPEG. */
export interface Thumbs extends ThumbMeta {
  image: ImageBitmap;
}

/** The tile to show for a file time: the last one at or before it. */
export function tileAt(t: Pick<ThumbMeta, "times">, time: number): number {
  let lo = 0;
  let hi = t.times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((t.times[mid] as number) <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Tile height in pixels (sharp on 2× screens at the timeline's row height). */
export const TILE_H = 72;
export const MAX_TILES = 160;
export const COLS = 16;

/** Key samples spread over the file: at least 1 s apart and at most `MAX_TILES`. */
export function pickKeys(track: IndexTrackView, duration: number): number[] {
  const gap = Math.max(1_000_000, duration / MAX_TILES);
  const out: number[] = [];
  let last = -Infinity;
  for (const k of track.keys) {
    const t = track.pts[k] as number;
    if (t - last >= gap || out.length === 0) {
      out.push(k);
      last = t;
    }
  }
  return out;
}

/** Copies of a video kept in the media cache (see `derive.worker.ts`). */
export type DeriveKind = "proxy" | "reverse";

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The copy's size: proxies are 540 tall, reversed copies at most 1080. */
export function deriveSize(w: number, h: number, kind: DeriveKind): [number, number] {
  const tall = kind === "proxy" ? Math.min(h, 540) : Math.min(h, 1080);
  return [even((w * tall) / h), even(tall)];
}

/** Presentation-order sample indexes per key-frame group (decode order within each group). */
export function groups(t: IndexTrackView): number[][] {
  const out: number[][] = [];
  const keys = t.keys.length ? t.keys : [0];
  for (let g = 0; g < keys.length; g++) {
    const from = keys[g] as number;
    const to = (keys[g + 1] as number | undefined) ?? t.pts.length;
    const list: number[] = [];
    for (let i = from; i < to; i++) list.push(i);
    if (list.length) out.push(list);
  }
  return out;
}
