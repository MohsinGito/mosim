import { host } from '../core/host';
import type { Bone } from '../../../engine/core/Bone';
import { toParent } from '../view/manip';
import type { ExampleCtx } from './types';

/** Sets an animation if the skeleton has it; returns the entry or null. */
export function play(ctx: ExampleCtx, track: number, name: string, loop: boolean, mix?: number) {
  if (!ctx.data.findAnimation(name)) return null;
  const e = ctx.state.setAnimation(track, name, loop);
  if (mix !== undefined) e.mixDuration = mix;
  return e;
}

export function queue(ctx: ExampleCtx, track: number, name: string, loop: boolean, delay = 0) {
  return ctx.data.findAnimation(name) ? ctx.state.addAnimation(track, name, loop, delay) : null;
}

/** Moves a bone so its origin sits at a world point (writes its local pose). */
export function placeBone(ctx: ExampleCtx, bone: Bone, wx: number, wy: number) {
  const [x, y] = toParent(ctx.skeleton, bone, wx, wy);
  bone.pose.x = x;
  bone.pose.y = y;
}

/** Fires `fn` every `seconds` of example time; `key` names the timer in ctx.vars. */
export function every(ctx: ExampleCtx, key: string, seconds: number, fn: () => void) {
  const next = (ctx.vars[key] as number | undefined) ?? ctx.time + seconds;
  if (ctx.time >= next) { fn(); ctx.vars[key] = ctx.time + seconds; } else ctx.vars[key] = next;
}

export const keyDown = (ctx: ExampleCtx, ...keys: string[]) => keys.some((k) => ctx.keys.has(k));
export const keyHit = (ctx: ExampleCtx, ...keys: string[]) => keys.some((k) => ctx.pressed.has(k));

export const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a', 'd', 'w', 's', ' '];

/** Horizontal input from arrows / A-D: -1, 0 or 1. */
export function axisX(ctx: ExampleCtx) {
  return (keyDown(ctx, 'ArrowRight', 'd') ? 1 : 0) - (keyDown(ctx, 'ArrowLeft', 'a') ? 1 : 0);
}

export interface FxImage { image: HTMLCanvasElement }

/** Loads an example's effect art from examples/<name>/fx/, trimmed to its visible pixels. */
export function fxImage(name: string, file: string): Promise<FxImage> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error(`fx ${name}/${file} failed`));
    img.onload = () => resolve({ image: trim(img) });
    img.src = `${host.base}/api/files/fx/${encodeURIComponent(name)}/${encodeURIComponent(file)}`;
  });
}

function trim(img: HTMLImageElement): HTMLCanvasElement {
  const full = document.createElement('canvas');
  full.width = img.width; full.height = img.height;
  const fctx = full.getContext('2d')!;
  fctx.drawImage(img, 0, 0);
  const px = fctx.getImageData(0, 0, img.width, img.height).data;
  let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (!px[(y * img.width + x) * 4 + 3]) continue;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return full;
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext('2d')!.drawImage(full, -x0, -y0);
  return out;
}
