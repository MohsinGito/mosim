/// <reference lib="webworker" />
import type { IndexTrackView } from "@/generated/IndexTrackView";
import { COLS, pickKeys, type ThumbMeta, TILE_H } from "./cache-data";
import { readRange } from "./video";

/*
 * Makes a video's thumbnail strip for the timeline: only key frames are decoded (each stands on
 * its own, so no frames in between are touched), by the hardware decoder, scaled into tiles of
 * one picture. Done once per file; the strip is kept in the media cache.
 */

export interface ThumbRequest {
  id: number;
  url: string;
  track: IndexTrackView;
  /** File length (µs). */
  duration: number;
}

export interface ThumbReply {
  id: number;
  jpg?: Blob;
  meta?: ThumbMeta;
}

async function make(r: ThumbRequest): Promise<ThumbReply> {
  const t = r.track;
  const keys = pickKeys(t, r.duration);
  if (keys.length === 0 || !t.width || !t.height) return { id: r.id };
  const tileH = TILE_H;
  const tileW = Math.max(8, Math.round((TILE_H * t.width) / t.height));
  const cols = Math.min(COLS, keys.length);
  const rows = Math.ceil(keys.length / cols);
  const canvas = new OffscreenCanvas(cols * tileW, rows * tileH);
  const g = canvas.getContext("2d");
  if (!g) return { id: r.id };
  const slot = new Map<number, number>();
  for (const [i, k] of keys.entries()) slot.set(t.pts[k] as number, i);
  const drawn = new Set<number>();
  const dec = new VideoDecoder({
    output: (f) => {
      const i = slot.get(f.timestamp);
      if (i !== undefined) {
        g.drawImage(f, (i % cols) * tileW, Math.floor(i / cols) * tileH, tileW, tileH);
        drawn.add(i);
      }
      f.close();
    },
    error: () => {},
  });
  dec.configure({
    codec: t.codec,
    description: new Uint8Array(t.description),
    codedWidth: t.width,
    codedHeight: t.height,
    hardwareAcceleration: "prefer-hardware",
  });
  for (const k of keys) {
    const off = t.offset[k] as number;
    const size = t.size[k] as number;
    const data = await readRange(r.url, off, off + size);
    while (dec.decodeQueueSize > 4) await new Promise((res) => setTimeout(res, 2));
    if (dec.state !== "configured") break;
    dec.decode(new EncodedVideoChunk({ type: "key", timestamp: t.pts[k] as number, data }));
  }
  if (dec.state === "configured") await dec.flush().catch(() => {});
  dec.close();
  if (drawn.size === 0) return { id: r.id };
  // Tiles a frame never came for take the one before (rare: a damaged key frame).
  for (let i = 1; i < keys.length; i++) {
    if (drawn.has(i)) continue;
    const p = i - 1;
    g.drawImage(
      canvas,
      (p % cols) * tileW,
      Math.floor(p / cols) * tileH,
      tileW,
      tileH,
      (i % cols) * tileW,
      Math.floor(i / cols) * tileH,
      tileW,
      tileH,
    );
    drawn.add(i);
  }
  const jpg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.72 });
  return {
    id: r.id,
    jpg,
    meta: { times: keys.map((k) => t.pts[k] as number), tileW, tileH, cols },
  };
}

self.onmessage = (e: MessageEvent<ThumbRequest>) => {
  void make(e.data)
    .catch(() => ({ id: e.data.id }))
    .then((reply) => self.postMessage(reply));
};
