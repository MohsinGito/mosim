import { BlendMode } from '../../engine/core/SlotData';
import type { DrawItem } from './sim';

export interface Image { width: number; height: number; data: Uint8Array | Uint8ClampedArray; pma: boolean }
export interface View { width: number; height: number; x: number; y: number; zoom: number }

/** Premultiplied RGBA float canvas. */
export class Raster {
  readonly px: Float32Array;
  constructor(readonly width: number, readonly height: number, bg: [number, number, number, number] = [0, 0, 0, 0]) {
    this.px = new Float32Array(width * height * 4);
    if (bg[3]) for (let i = 0; i < width * height; i++) this.px.set([bg[0] * bg[3], bg[1] * bg[3], bg[2] * bg[3], bg[3]], i * 4);
  }

  toRGBA(): Uint8Array {
    const out = new Uint8Array(this.width * this.height * 4);
    for (let i = 0; i < out.length; i += 4) {
      const a = this.px[i + 3];
      const k = a > 0 ? 255 / a : 0;
      out[i] = Math.min(255, this.px[i] * k); out[i + 1] = Math.min(255, this.px[i + 1] * k);
      out[i + 2] = Math.min(255, this.px[i + 2] * k); out[i + 3] = Math.min(255, a * 255);
    }
    return out;
  }

  /** Line in screen space, for overlays (premultiplied colour). */
  line(x0: number, y0: number, x1: number, y1: number, c: [number, number, number, number], w = 1) {
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0)) + 1;
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * i) / n;
      this.dot(x, y, w / 2, c);
    }
  }

  dot(x: number, y: number, r: number, c: [number, number, number, number]) {
    for (let yy = Math.floor(y - r); yy <= Math.ceil(y + r); yy++) {
      for (let xx = Math.floor(x - r); xx <= Math.ceil(x + r); xx++) {
        if (xx < 0 || yy < 0 || xx >= this.width || yy >= this.height) continue;
        if ((xx - x) ** 2 + (yy - y) ** 2 > r * r + 0.5) continue;
        this.over((yy * this.width + xx) * 4, c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]);
      }
    }
  }

  over(o: number, r: number, g: number, b: number, a: number) {
    const k = 1 - a, p = this.px;
    p[o] = r + p[o] * k; p[o + 1] = g + p[o + 1] * k; p[o + 2] = b + p[o + 2] * k; p[o + 3] = a + p[o + 3] * k;
  }
}

/** Draws items with bilinear sampling and the two-colour tint. World is y-up; the view centres (x, y). */
export function rasterize(r: Raster, list: DrawItem[], v: View, alphaMul = 1) {
  const sx = (x: number) => (x - v.x) * v.zoom + r.width / 2;
  const sy = (y: number) => r.height / 2 - (y - v.y) * v.zoom;
  for (const cmd of list) {
    const img = cmd.texture as Image | null;
    const P = cmd.positions, U = cmd.uvs, I = cmd.indices;
    const ca = ((cmd.color >>> 24) / 255) * alphaMul;
    const lr = ((cmd.color >>> 16) & 255) / 255, lg = ((cmd.color >>> 8) & 255) / 255, lb = (cmd.color & 255) / 255;
    const dr = ((cmd.dark >>> 16) & 255) / 255, dg = ((cmd.dark >>> 8) & 255) / 255, db = (cmd.dark & 255) / 255;
    const add = cmd.blend === BlendMode.Additive;
    for (let t = 0; t < I.length; t += 3) {
      const ia = I[t], ib = I[t + 1], ic = I[t + 2];
      const x0 = sx(P[ia * 2]), y0 = sy(P[ia * 2 + 1]), x1 = sx(P[ib * 2]), y1 = sy(P[ib * 2 + 1]), x2 = sx(P[ic * 2]), y2 = sy(P[ic * 2 + 1]);
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (Math.abs(area) < 1e-9) continue;
      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(r.width - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(r.height - 1, Math.ceil(Math.max(y0, y1, y2)));
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const qx = px + 0.5, qy = py + 0.5;
          const w0 = ((x1 - qx) * (y2 - qy) - (x2 - qx) * (y1 - qy)) / area;
          const w1 = ((x2 - qx) * (y0 - qy) - (x0 - qx) * (y2 - qy)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          let sr = 1, sg = 1, sb = 1, sa = 1;
          if (img) {
            const u = w0 * U[ia * 2] + w1 * U[ib * 2] + w2 * U[ic * 2];
            const vv = w0 * U[ia * 2 + 1] + w1 * U[ib * 2 + 1] + w2 * U[ic * 2 + 1];
            [sr, sg, sb, sa] = sample(img, u, vv);
          }
          if (sa <= 0) continue;
          const a = sa * ca;
          const o = (py * r.width + px) * 4;
          // Two-colour tint on a premultiplied texel: light * s + dark * (s.a - s).
          const rr = (sr * lr + (sa - sr) * dr) * ca, gg = (sg * lg + (sa - sg) * dg) * ca, bb = (sb * lb + (sa - sb) * db) * ca;
          if (add) { r.px[o] += rr; r.px[o + 1] += gg; r.px[o + 2] += bb; }
          else r.over(o, rr, gg, bb, a);
        }
      }
    }
  }
}

/** Premultiplied sample. */
function sample(img: Image, u: number, v: number): [number, number, number, number] {
  const x = u * img.width - 0.5, y = v * img.height - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let k = 0; k < 4; k++) {
    const xx = Math.min(img.width - 1, Math.max(0, x0 + (k & 1))), yy = Math.min(img.height - 1, Math.max(0, y0 + (k >> 1)));
    const w = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy);
    const o = (yy * img.width + xx) * 4, a = img.data[o + 3] / 255;
    const m = img.pma ? 1 / 255 : a / 255;
    out[0] += img.data[o] * m * w; out[1] += img.data[o + 1] * m * w; out[2] += img.data[o + 2] * m * w; out[3] += a * w;
  }
  return out;
}
