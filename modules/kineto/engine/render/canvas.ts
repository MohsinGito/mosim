import type { Skeleton } from '../core/Skeleton';
import { SkeletonRendererCore } from '../core/SkeletonRendererCore';
import { BlendMode } from '../core/SlotData';
import { TextureAtlasPage } from '../core/TextureAtlas';
import type { Camera } from './webgl';

type Img = CanvasImageSource & { width: number; height: number };

const core = new SkeletonRendererCore();
const byTexture = new Map<unknown, Img>();
const COMPOSITE: Record<BlendMode, GlobalCompositeOperation> = {
  [BlendMode.Normal]: 'source-over', [BlendMode.Additive]: 'lighter', [BlendMode.Multiply]: 'multiply', [BlendMode.Screen]: 'screen',
};

/**
 * Canvas 2D fallback: each triangle drawn with an affine image transform. Slower than WebGL; tint is alpha only.
 * `images` is keyed by atlas page (or page name). A page with no texture yet gets itself as its texture.
 */
export function drawCanvas(
  ctx: CanvasRenderingContext2D, skeleton: Skeleton, images: Map<TextureAtlasPage | string, CanvasImageSource>, cam: Camera,
) {
  byTexture.clear();
  for (const [key, img] of images) {
    if (!(key instanceof TextureAtlasPage)) continue;
    if (!key.texture) key.setTexture(key);
    byTexture.set(key.texture, img as Img);
  }
  const { width, height } = ctx.canvas;
  const z = cam.zoom, ox = width / 2 - cam.x * z, oy = height / 2 + cam.y * z;
  for (let cmd = core.render(skeleton, false); cmd; cmd = cmd.next) {
    const t = cmd.texture;
    const img = byTexture.get(t) ?? (t instanceof TextureAtlasPage ? (images.get(t.name) as Img | undefined) : undefined);
    if (!img) continue;
    ctx.globalAlpha = (cmd.colors[0] >>> 24) / 255;
    ctx.globalCompositeOperation = COMPOSITE[cmd.blendMode];
    const P = cmd.positions, U = cmd.uvs, I = cmd.indices, w = img.width, h = img.height;
    for (let i = 0; i < cmd.numIndices; i += 3) {
      const a = I[i] * 2, b = I[i + 1] * 2, c = I[i + 2] * 2;
      tri(ctx, img,
        P[a] * z + ox, oy - P[a + 1] * z, P[b] * z + ox, oy - P[b + 1] * z, P[c] * z + ox, oy - P[c + 1] * z,
        U[a] * w, U[a + 1] * h, U[b] * w, U[b + 1] * h, U[c] * w, U[c + 1] * h);
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

function tri(ctx: CanvasRenderingContext2D, img: Img,
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number,
  u0: number, v0: number, u1: number, v1: number, u2: number, v2: number) {
  const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
  if (Math.abs(det) < 1e-9) return;
  // Grow the clip triangle by half a pixel so neighbours don't show seams.
  const cx = (x0 + x1 + x2) / 3, cy = (y0 + y1 + y2) / 3;
  ctx.save();
  ctx.beginPath();
  growTo(ctx, x0, y0, cx, cy, true);
  growTo(ctx, x1, y1, cx, cy, false);
  growTo(ctx, x2, y2, cx, cy, false);
  ctx.closePath();
  ctx.clip();
  const a = ((x1 - x0) * (v2 - v0) - (x2 - x0) * (v1 - v0)) / det;
  const b = ((y1 - y0) * (v2 - v0) - (y2 - y0) * (v1 - v0)) / det;
  const c = ((x2 - x0) * (u1 - u0) - (x1 - x0) * (u2 - u0)) / det;
  const d = ((y2 - y0) * (u1 - u0) - (y1 - y0) * (u2 - u0)) / det;
  ctx.setTransform(a, b, c, d, x0 - a * u0 - c * v0, y0 - b * u0 - d * v0);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

function growTo(ctx: CanvasRenderingContext2D, x: number, y: number, cx: number, cy: number, move: boolean) {
  const dx = x - cx, dy = y - cy, l = Math.hypot(dx, dy) || 1;
  const gx = x + (dx / l) * 0.5, gy = y + (dy / l) * 0.5;
  if (move) ctx.moveTo(gx, gy);
  else ctx.lineTo(gx, gy);
}
