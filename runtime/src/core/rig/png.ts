/**
 * Minimal PNG decode/encode for headless renders. Zlib is passed in (`node:zlib`'s
 * `inflateSync` / `deflateSync`) so this file stays free of Node imports.
 */

import type { Bitmap } from "./raster";

export interface Zlib {
  inflate(data: Uint8Array): Uint8Array;
  deflate(data: Uint8Array): Uint8Array;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of bytes) c = (crcTable[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const u32 = (b: Uint8Array, o: number) =>
  (((b[o] ?? 0) << 24) | ((b[o + 1] ?? 0) << 16) | ((b[o + 2] ?? 0) << 8) | (b[o + 3] ?? 0)) >>> 0;

/** Decodes 8-bit (and 16-bit) non-interlaced PNGs of any colour type to straight RGBA. */
export function decodePng(bytes: Uint8Array, zlib: Zlib): Bitmap {
  if (!SIGNATURE.every((v, i) => bytes[i] === v)) throw new Error("not a PNG");
  let o = 8;
  let width = 0;
  let height = 0;
  let depth = 8;
  let type = 6;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (o < bytes.length) {
    const len = u32(bytes, o);
    const kind = String.fromCharCode(...bytes.subarray(o + 4, o + 8));
    const body = bytes.subarray(o + 8, o + 8 + len);
    if (kind === "IHDR") {
      width = u32(body, 0);
      height = u32(body, 4);
      depth = body[8] ?? 8;
      type = body[9] ?? 6;
      interlace = body[12] ?? 0;
    } else if (kind === "PLTE") palette = body;
    else if (kind === "tRNS") trns = body;
    else if (kind === "IDAT") idat.push(body);
    else if (kind === "IEND") break;
    o += 12 + len;
  }
  if (interlace) throw new Error("interlaced PNGs are not supported");
  const total = idat.reduce((s, c) => s + c.length, 0);
  const packed = new Uint8Array(total);
  let p = 0;
  for (const c of idat) {
    packed.set(c, p);
    p += c.length;
  }
  const raw = zlib.inflate(packed);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type as 0 | 2 | 3 | 4 | 6] ?? 4;
  const bpp = Math.max(1, (channels * depth) / 8);
  const stride = Math.ceil((width * channels * depth) / 8);
  const pixels = new Uint8Array(stride * height);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)] ?? 0;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? (out[x - bpp] ?? 0) : 0;
      const b = prev[x] ?? 0;
      const c = x >= bpp ? (prev[x - bpp] ?? 0) : 0;
      const v = line[x] ?? 0;
      let r: number;
      switch (f) {
        case 1:
          r = v + a;
          break;
        case 2:
          r = v + b;
          break;
        case 3:
          r = v + ((a + b) >> 1);
          break;
        case 4: {
          const pa = Math.abs(b - c);
          const pb = Math.abs(a - c);
          const pc = Math.abs(a + b - 2 * c);
          r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default:
          r = v;
      }
      out[x] = r & 0xff;
    }
    prev = out;
  }
  const data = new Uint8Array(width * height * 4);
  const sampleAt = (row: Uint8Array, i: number): number => {
    if (depth === 8) return row[i] ?? 0;
    if (depth === 16) return row[i * 2] ?? 0;
    const per = 8 / depth;
    const byte = row[Math.floor(i / per)] ?? 0;
    const shift = 8 - depth * ((i % per) + 1);
    return (byte >> shift) & ((1 << depth) - 1);
  };
  const scale = depth < 8 && type !== 3 ? 255 / ((1 << depth) - 1) : 1;
  for (let y = 0; y < height; y++) {
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < width; x++) {
      const d = (y * width + x) * 4;
      if (type === 3) {
        const idx = sampleAt(row, x);
        data[d] = palette?.[idx * 3] ?? 0;
        data[d + 1] = palette?.[idx * 3 + 1] ?? 0;
        data[d + 2] = palette?.[idx * 3 + 2] ?? 0;
        data[d + 3] = trns?.[idx] ?? 255;
      } else if (type === 0 || type === 4) {
        const g = sampleAt(row, x * (type === 4 ? 2 : 1)) * scale;
        data[d] = g;
        data[d + 1] = g;
        data[d + 2] = g;
        data[d + 3] = type === 4 ? sampleAt(row, x * 2 + 1) : 255;
      } else {
        for (let k = 0; k < channels; k++) data[d + k] = sampleAt(row, x * channels + k);
        if (channels === 3) data[d + 3] = 255;
      }
    }
  }
  return { width, height, data };
}

function chunk(kind: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = kind.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

/** Encodes straight RGBA as an 8-bit PNG. */
export function encodePng(img: Bitmap, zlib: Zlib): Uint8Array {
  const { width, height } = img;
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    raw.set(img.data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const parts = [
    new Uint8Array(SIGNATURE),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflate(raw)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
