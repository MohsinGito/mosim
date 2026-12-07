/**
 * Points and opaque bounds for the player and the editor. Outlines, triangulation and weights for
 * bendy pieces are built by the Rust builder (`crates/engine/src/rig/geom.rs`, `mesh.rs`).
 */

import type { Bitmap } from "./raster";

export type Pt = [number, number];

/** Opaque bounds of an image: x, y, w, h (null when empty). */
export function opaqueBox(img: Bitmap, threshold = 8): [number, number, number, number] | null {
  let x0 = img.width;
  let y0 = img.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if ((img.data[(y * img.width + x) * 4 + 3] ?? 0) > threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
}
