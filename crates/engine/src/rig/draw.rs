//! Flat fills and lines on premultiplied pictures, for the builder's guide pictures (look sheets,
//! the scene plan), as `blank` and `line` in `runtime/src/core/rig/raster.ts` draw them. Save with
//! [`super::scene::straight`].

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::many_single_char_names
)]

use super::geom::{hypot, js_round};
use super::png::Bitmap;

/// Straight RGBA, 0..1.
pub type Rgba = [f64; 4];

/// A picture filled with one colour (premultiplied).
#[must_use]
pub fn filled(width: u32, height: u32, fill: Rgba) -> Bitmap {
    let mut img = Bitmap::blank(width, height);
    let a = fill[3];
    let px = [
        js_round(fill[0] * a * 255.0) as u8,
        js_round(fill[1] * a * 255.0) as u8,
        js_round(fill[2] * a * 255.0) as u8,
        js_round(a * 255.0) as u8,
    ];
    for o in img.data.chunks_exact_mut(4) {
        o.copy_from_slice(&px);
    }
    img
}

/// Source-over blend of a premultiplied colour into pixel byte offset `o`.
fn blend(img: &mut Bitmap, o: usize, s: [f64; 4]) {
    let d = &mut img.data[o..o + 4];
    let k = 1.0 - s[3];
    for c in 0..4 {
        let v = s[c] + f64::from(d[c]) / 255.0 * k;
        d[c] = js_round(v * 255.0).min(255.0) as u8;
    }
}

/// A round-capped line `thickness` px wide (premultiplied target).
pub fn line(img: &mut Bitmap, a: [f64; 2], b: [f64; 2], color: Rgba, thickness: f64) {
    let steps = (hypot(b[0] - a[0], b[1] - a[1]) * 2.0).ceil() + 1.0;
    let px = [
        color[0] * color[3],
        color[1] * color[3],
        color[2] * color[3],
        color[3],
    ];
    let r = thickness / 2.0;
    let (w, h) = (f64::from(img.width), f64::from(img.height));
    let mut i = 0.0;
    while i <= steps {
        let cx = a[0] + ((b[0] - a[0]) * i) / steps;
        let cy = a[1] + ((b[1] - a[1]) * i) / steps;
        let mut y = (cy - r).floor();
        while y <= (cy + r).ceil() {
            let mut x = (cx - r).floor();
            while x <= (cx + r).ceil() {
                if x >= 0.0 && y >= 0.0 && x < w && y < h && hypot(x + 0.5 - cx, y + 0.5 - cy) <= r
                {
                    let o = ((y as u32 * img.width + x as u32) * 4) as usize;
                    blend(img, o, px);
                }
                x += 1.0;
            }
            y += 1.0;
        }
        i += 1.0;
    }
}
