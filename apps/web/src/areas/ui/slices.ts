/**
 * Proposes 9-slice insets from an image: the stretchable middle is the longest run of rows (and
 * columns) that don't change from one to the next, so corners and edges stay outside it (doc 03,
 * `slices.json`). Returns `[top, right, bottom, left]` in source pixels.
 */
export function detectInsets(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 6,
): [number, number, number, number] {
  const px = (x: number, y: number) => (y * width + x) * 4;
  const same = (a: number, b: number) =>
    Math.abs((data[a] ?? 0) - (data[b] ?? 0)) <= tolerance &&
    Math.abs((data[a + 1] ?? 0) - (data[b + 1] ?? 0)) <= tolerance &&
    Math.abs((data[a + 2] ?? 0) - (data[b + 2] ?? 0)) <= tolerance &&
    Math.abs((data[a + 3] ?? 0) - (data[b + 3] ?? 0)) <= tolerance;
  const rowSame = (y: number) => {
    for (let x = 0; x < width; x++) if (!same(px(x, y), px(x, y - 1))) return false;
    return true;
  };
  const colSame = (x: number) => {
    for (let y = 0; y < height; y++) if (!same(px(x, y), px(x - 1, y))) return false;
    return true;
  };
  const longest = (n: number, isSame: (i: number) => boolean): [number, number] => {
    let best: [number, number] = [Math.floor(n / 2), Math.floor(n / 2)];
    let start = -1;
    for (let i = 1; i <= n; i++) {
      if (i < n && isSame(i)) {
        if (start < 0) start = i - 1;
      } else if (start >= 0) {
        if (i - 1 - start > best[1] - best[0]) best = [start, i - 1];
        start = -1;
      }
    }
    return best;
  };
  const [y0, y1] = longest(height, rowSame);
  const [x0, x1] = longest(width, colSame);
  return [y0, width - 1 - x1, height - 1 - y1, x0];
}

/** Insets clamped so the middle keeps at least one pixel. */
export function clampInsets(
  insets: [number, number, number, number],
  width: number,
  height: number,
): [number, number, number, number] {
  let [t, r, b, l] = insets.map((v) => Math.max(0, Math.round(v))) as [
    number,
    number,
    number,
    number,
  ];
  if (t + b >= height) b = Math.max(0, height - t - 1);
  if (t >= height) t = height - 1;
  if (l + r >= width) r = Math.max(0, width - l - 1);
  if (l >= width) l = width - 1;
  return [t, r, b, l];
}
