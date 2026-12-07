/**
 * Drawn effect art in feel layers (doc 03): `particles` may burst images instead of dots, and
 * `sprite` plays one image or a flipbook of frames where the moment happens. The players (Phaser,
 * Three, the editor stand-in) share this so a moment looks the same everywhere.
 */
import type { JsonObject } from "./json";
import { num, pair, str } from "./json";

/** Image paths (in the game's images folder) a layer field names: one path or a list. */
export function artImages(v: unknown): string[] {
  if (typeof v === "string") return v ? [v] : [];
  if (Array.isArray(v)) return v.filter((p): p is string => typeof p === "string" && p !== "");
  return [];
}

export interface SpriteSpec {
  /** One image, or the frames of a flipbook in order. */
  frames: string[];
  duration: number;
  /** Flipbook speed; without it the frames spread over `duration` once. */
  fps: number | undefined;
  scale: number;
  /** Scale it pops in from (a share of `scale`). */
  from: number;
  /** ms of fade-out at the end. */
  fade: number;
  offset: [number, number];
  angle: number;
  /** `add` for glows, fire and sparks drawn on black or meant to light up. */
  additive: boolean;
}

/** A `sprite` layer's art and timing; undefined when it names no image. */
export function spriteSpec(layer: JsonObject): SpriteSpec | undefined {
  const frames = artImages(layer.frames ?? layer.image);
  if (frames.length === 0) return undefined;
  const duration = num(layer.duration) ?? 200;
  const single = frames.length === 1;
  return {
    frames,
    duration,
    fps: num(layer.fps),
    scale: num(layer.scale) ?? 1,
    from: num(layer.from) ?? (single ? 0.6 : 1),
    fade: Math.min(duration, num(layer.fade) ?? (single ? duration / 2 : 0)),
    offset: pair(layer.offset) ?? [0, 0],
    angle: num(layer.angle) ?? 0,
    additive: str(layer.blend) === "add",
  };
}

/** What a sprite layer shows `ms` after it starts. */
export function spriteAt(
  spec: SpriteSpec,
  ms: number,
): { frame: number; scale: number; alpha: number } {
  const n = spec.frames.length;
  const t = Math.min(Math.max(ms, 0), spec.duration);
  const frame = spec.fps
    ? Math.floor((t * spec.fps) / 1000) % n
    : Math.min(n - 1, Math.floor((t / Math.max(spec.duration, 1)) * n));
  // Pop in over the first 120 ms (back-out), then hold.
  const k = Math.min(1, t / Math.min(120, spec.duration / 3 || 1));
  const back = 1 + 2.70158 * (k - 1) ** 3 + 1.70158 * (k - 1) ** 2;
  const scale = spec.scale * (spec.from + (1 - spec.from) * back);
  const left = spec.duration - t;
  const alpha = spec.fade > 0 && left < spec.fade ? left / spec.fade : 1;
  return { frame, scale, alpha };
}
