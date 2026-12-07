/*
 * Pixel work done on the CPU (in the worker): clearing a flat background, picking regions by
 * color, finding what's drawn and the selection's outline. Plain functions over RGBA bytes.
 */

export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/**
 * Clears the flat background: the colour of the corners, spreading from the edges through pixels
 * within `tolerance` of it (so the same colour inside the subject stays). Pixels near the limit go
 * half clear, which softens the cut edge. Returns how many pixels it cleared.
 */
export function keyBackground(img: Pixels, tolerance: number): number {
  const { width: w, height: h, data } = img;
  if (w === 0 || h === 0) return 0;
  const corners = [0, w - 1, (h - 1) * w, h * w - 1];
  const bg = [0, 1, 2].map(
    (k) => corners.reduce((s, i) => s + (data[i * 4 + k] ?? 0), 0) / corners.length,
  );
  const dist = (i: number) =>
    Math.max(
      Math.abs((data[i * 4] ?? 0) - (bg[0] ?? 0)),
      Math.abs((data[i * 4 + 1] ?? 0) - (bg[1] ?? 0)),
      Math.abs((data[i * 4 + 2] ?? 0) - (bg[2] ?? 0)),
    );
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (i: number) => {
    if (seen[i]) return;
    seen[i] = 1;
    if ((data[i * 4 + 3] ?? 0) === 0 || dist(i) <= tolerance) stack.push(i);
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  let cleared = 0;
  const soft = Math.max(1, tolerance * 0.5);
  while (stack.length) {
    const i = stack.pop() ?? 0;
    const d = dist(i);
    const a = d <= tolerance - soft ? 0 : Math.min(1, (d - (tolerance - soft)) / soft);
    data[i * 4 + 3] = Math.round((data[i * 4 + 3] ?? 0) * a);
    cleared++;
    const x = i % w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (i >= w) push(i - w);
    if (i < w * (h - 1)) push(i + w);
  }
  return cleared;
}

/**
 * The pixels like the one at (`x`, `y`): within `tolerance` (0..255, on each of red, green, blue
 * and alpha), joined to it (`contiguous`) or anywhere. Answers one byte per pixel, 255 = in.
 */
export function regionAt(
  img: Pixels,
  x: number,
  y: number,
  tolerance: number,
  contiguous: boolean,
): Uint8Array {
  const { width: w, height: h, data } = img;
  const out = new Uint8Array(w * h);
  const px = Math.floor(x);
  const py = Math.floor(y);
  if (px < 0 || py < 0 || px >= w || py >= h) return out;
  const s = (py * w + px) * 4;
  const ref = [data[s] ?? 0, data[s + 1] ?? 0, data[s + 2] ?? 0, data[s + 3] ?? 0];
  const like = (i: number) => {
    const o = i * 4;
    // Clear pixels match each other whatever their color.
    if ((ref[3] ?? 0) === 0 && (data[o + 3] ?? 0) === 0) return true;
    return (
      Math.abs((data[o] ?? 0) - (ref[0] ?? 0)) <= tolerance &&
      Math.abs((data[o + 1] ?? 0) - (ref[1] ?? 0)) <= tolerance &&
      Math.abs((data[o + 2] ?? 0) - (ref[2] ?? 0)) <= tolerance &&
      Math.abs((data[o + 3] ?? 0) - (ref[3] ?? 0)) <= tolerance
    );
  };
  if (!contiguous) {
    for (let i = 0; i < w * h; i++) if (like(i)) out[i] = 255;
    return out;
  }
  const stack = [py * w + px];
  out[py * w + px] = 255;
  while (stack.length) {
    const i = stack.pop() ?? 0;
    const cx = i % w;
    const next = [cx > 0 ? i - 1 : -1, cx < w - 1 ? i + 1 : -1, i - w, i + w];
    for (const n of next) {
      if (n < 0 || n >= w * h || out[n]) continue;
      if (like(n)) {
        out[n] = 255;
        stack.push(n);
      }
    }
  }
  return out;
}

/** The box around pixels whose alpha is over `min`, or `null` when none is. */
export function alphaBounds(
  img: Pixels,
  min = 0,
): { x: number; y: number; w: number; h: number } | null {
  const { width: w, height: h, data } = img;
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if ((data[row + x * 4 + 3] ?? 0) > min) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * The selection's outline (pixels in, with a neighbour out) as white pixels on clear, for the
 * marching ants. `img` holds the selection in its alpha.
 */
export function outline(img: Pixels): Uint8ClampedArray<ArrayBuffer> {
  const { width: w, height: h, data } = img;
  const out = new Uint8ClampedArray(w * h * 4);
  const inside = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < w && y < h && (data[(y * w + x) * 4 + 3] ?? 0) >= 128;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!inside(x, y)) continue;
      if (inside(x - 1, y) && inside(x + 1, y) && inside(x, y - 1) && inside(x, y + 1)) continue;
      const o = (y * w + x) * 4;
      out[o] = 255;
      out[o + 1] = 255;
      out[o + 2] = 255;
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Sets alpha to 255 where it is over `at` (0..255) and 0 elsewhere (a hard selection edge). */
export function threshold(img: Pixels, at: number): void {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) d[i] = (d[i] ?? 0) > at ? 255 : 0;
}

/** Whether every pixel has this alpha. */
export function allAlpha(img: Pixels, a: number): boolean {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] !== a) return false;
  return true;
}

export function hexOf(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
}

/** The first 12 bytes of SHA-256 in hex: a blob's name, as the engine names it. */
export async function blobHash(bytes: ArrayBuffer): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...d.subarray(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
