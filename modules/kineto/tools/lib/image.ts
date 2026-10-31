import sharp from 'sharp';

export interface RGBA { width: number; height: number; data: Uint8Array }
export interface Box { x: number; y: number; w: number; h: number }

export async function readPng(path: string): Promise<RGBA> {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data) };
}

export async function writeRgba(path: string, img: RGBA) {
  await sharp(Buffer.from(img.data), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toFile(path);
}

export const alphaAt = (img: RGBA, x: number, y: number) =>
  x < 0 || y < 0 || x >= img.width || y >= img.height ? 0 : img.data[(y * img.width + x) * 4 + 3];

/** Bounds of pixels with alpha > threshold, or null when empty. */
export function opaqueBox(img: RGBA, threshold = 8): Box | null {
  let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.data[(y * img.width + x) * 4 + 3] <= threshold) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export function crop(img: RGBA, b: Box): RGBA {
  const out = new Uint8Array(b.w * b.h * 4);
  for (let y = 0; y < b.h; y++) {
    const sy = b.y + y;
    if (sy < 0 || sy >= img.height) continue;
    for (let x = 0; x < b.w; x++) {
      const sx = b.x + x;
      if (sx < 0 || sx >= img.width) continue;
      out.set(img.data.subarray((sy * img.width + sx) * 4, (sy * img.width + sx) * 4 + 4), (y * b.w + x) * 4);
    }
  }
  return { width: b.w, height: b.h, data: out };
}

/** Resamples `img` by similarity transform about canvas centre (bilinear), same canvas size. */
export function transform(img: RGBA, dx: number, dy: number, scale = 1, deg = 0): RGBA {
  const { width: w, height: h } = img;
  const out = new Uint8Array(w * h * 4);
  const cx = w / 2, cy = h / 2, r = (-deg * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ux = (x + 0.5 - cx - dx) / scale, uy = (y + 0.5 - cy - dy) / scale;
      const sx = ux * cos - uy * sin + cx - 0.5, sy = ux * sin + uy * cos + cy - 0.5;
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      const o = (y * w + x) * 4;
      let a = 0;
      const acc = [0, 0, 0];
      for (let k = 0; k < 4; k++) {
        const xx = x0 + (k & 1), yy = y0 + (k >> 1);
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const wt = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy);
        const i = (yy * w + xx) * 4, pa = (img.data[i + 3] / 255) * wt;
        a += pa;
        for (let c = 0; c < 3; c++) acc[c] += img.data[i + c] * pa;
      }
      if (a <= 0) continue;
      out[o] = acc[0] / a; out[o + 1] = acc[1] / a; out[o + 2] = acc[2] / a; out[o + 3] = Math.round(a * 255);
    }
  }
  return { width: w, height: h, data: out };
}

/** Straight-alpha "over" of src onto dst (same size). */
export function over(dst: RGBA, src: RGBA) {
  for (let i = 0; i < dst.data.length; i += 4) {
    const sa = src.data[i + 3] / 255;
    if (!sa) continue;
    const da = dst.data[i + 3] / 255, oa = sa + da * (1 - sa);
    for (let c = 0; c < 3; c++) dst.data[i + c] = (src.data[i + c] * sa + dst.data[i + c] * da * (1 - sa)) / oa;
    dst.data[i + 3] = oa * 255;
  }
}

export const blank = (width: number, height: number): RGBA => ({ width, height, data: new Uint8Array(width * height * 4) });
