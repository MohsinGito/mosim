//! Style lock (doc 20, C1/C2; doc 19, engine split), 0 tokens: a style card measured from a
//! character's master painting (palette, outline width and colour), drift of any later sheet
//! against it, and key-colour removal for image models that can't return alpha. Pictures are
//! straight RGBA.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    clippy::many_single_char_names
)]

use serde::{Deserialize, Serialize};

use super::geom::js_round;
use super::png::Bitmap;

/// One palette colour.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Swatch {
    /// `#rrggbb`.
    pub hex: String,
    /// Share of opaque pixels, 0..1.
    pub share: f64,
}

/// What a master painting looks like (`style.json`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleCard {
    /// Most-used colours first.
    pub palette: Vec<Swatch>,
    /// Median outline thickness in pixels (dark rim along the art's edge).
    pub outline: f64,
    /// `#rrggbb` of the outline, or `None` when the art has none.
    pub outline_color: Option<String>,
    /// Opaque pixels measured.
    pub pixels: usize,
    /// Picture size the card was measured on (outline widths scale with it).
    pub size: [u32; 2],
}

/// How far a sheet's style is from the card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Drift {
    /// Mean colour distance (CIE76 ΔE) from the sheet's colours to the card's nearest ones.
    pub palette: f64,
    /// Sheet outline / card outline (1 is the same).
    pub outline: f64,
    /// Sheet colours far from every card colour (ΔE > 25), with their share.
    pub stray: Vec<Swatch>,
    /// Under the limits ([`DRIFT_PALETTE`], [`DRIFT_OUTLINE`]).
    pub ok: bool,
}

/// Above this mean ΔE a sheet reads as another artist.
pub const DRIFT_PALETTE: f64 = 12.0;
/// Outline ratio range that still reads as the same hand.
pub const DRIFT_OUTLINE: (f64, f64) = (0.6, 1.6);

type Lab = [f64; 3];
type Rgb = [u8; 3];

/// `Math.hypot` over any number of values, summed the way JavaScript engines do.
fn hypot_n(values: &[f64]) -> f64 {
    let mut max = 0.0f64;
    for v in values {
        let a = v.abs();
        if a.is_infinite() {
            return f64::INFINITY;
        }
        max = max.max(a);
    }
    if values.iter().any(|v| v.is_nan()) {
        return f64::NAN;
    }
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut comp) = (0.0, 0.0);
    for v in values {
        let n = v.abs() / max;
        let summand = n * n - comp;
        let pre = sum + summand;
        comp = (pre - sum) - summand;
        sum = pre;
    }
    sum.sqrt() * max
}

fn hex2(v: f64) -> String {
    format!("{:02x}", js_round(v.clamp(0.0, 255.0)) as u8)
}

fn to_hex(r: f64, g: f64, b: f64) -> String {
    format!("#{}{}{}", hex2(r), hex2(g), hex2(b))
}

/// `#rrggbb` → r, g, b (bad digits read as 0).
#[must_use]
pub fn hex_rgb(hex: &str) -> Rgb {
    let h = hex.trim_start_matches('#');
    let part = |i: usize| {
        h.get(i..i + 2)
            .and_then(|s| u8::from_str_radix(s, 16).ok())
            .unwrap_or(0)
    };
    [part(0), part(2), part(4)]
}

fn lab(c: Rgb) -> Lab {
    let lin = |c: u8| {
        let v = f64::from(c) / 255.0;
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    let (r, g, b) = (lin(c[0]), lin(c[1]), lin(c[2]));
    let f = |t: f64| {
        if t > 0.008_856 {
            t.cbrt()
        } else {
            7.787 * t + 16.0 / 116.0
        }
    };
    let x = f((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047);
    let y = f(r * 0.2126 + g * 0.7152 + b * 0.0722);
    let z = f((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883);
    [116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z)]
}

fn delta_e(a: Lab, b: Lab) -> f64 {
    hypot_n(&[a[0] - b[0], a[1] - b[1], a[2] - b[2]])
}

fn luma(r: u8, g: u8, b: u8) -> f64 {
    (0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b)) / 255.0
}

/// Opaque pixels, sampled so big paintings stay fast (≤ ~60k samples).
fn samples(img: &Bitmap) -> Vec<Rgb> {
    let total = f64::from(img.width) * f64::from(img.height);
    let step = ((total / 60000.0).sqrt().floor() as usize).max(1);
    let mut out = Vec::new();
    for y in (0..img.height as usize).step_by(step) {
        for x in (0..img.width as usize).step_by(step) {
            let o = (y * img.width as usize + x) * 4;
            if img.data[o + 3] < 200 {
                continue;
            }
            out.push([img.data[o], img.data[o + 1], img.data[o + 2]]);
        }
    }
    out
}

/// k-means in Lab, seeded by farthest points so small accent colours survive.
#[must_use]
pub fn palette_of(img: &Bitmap, k: usize) -> Vec<Swatch> {
    let px = samples(img);
    if px.is_empty() {
        return Vec::new();
    }
    let labs: Vec<Lab> = px.iter().map(|&c| lab(c)).collect();
    let mut centres: Vec<Lab> = vec![labs[0]];
    let mut nearest: Vec<f64> = labs.iter().map(|&l| delta_e(l, centres[0])).collect();
    while centres.len() < k.min(labs.len()) {
        let mut far = 0;
        for (i, &d) in nearest.iter().enumerate() {
            if d > nearest[far] {
                far = i;
            }
        }
        if nearest[far] < 4.0 {
            break;
        }
        let c = labs[far];
        centres.push(c);
        for (i, &l) in labs.iter().enumerate() {
            nearest[i] = nearest[i].min(delta_e(l, c));
        }
    }
    let mut assign = vec![0usize; labs.len()];
    for _ in 0..12 {
        for (i, &l) in labs.iter().enumerate() {
            let (mut best, mut bd) = (0, f64::INFINITY);
            for (ci, &c) in centres.iter().enumerate() {
                let d = delta_e(l, c);
                if d < bd {
                    bd = d;
                    best = ci;
                }
            }
            assign[i] = best;
        }
        let mut sums = vec![[0.0f64; 4]; centres.len()];
        for (i, l) in labs.iter().enumerate() {
            let s = &mut sums[assign[i]];
            s[0] += l[0];
            s[1] += l[1];
            s[2] += l[2];
            s[3] += 1.0;
        }
        for (ci, s) in sums.iter().enumerate() {
            if s[3] > 0.0 {
                centres[ci] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
            }
        }
    }
    // Each cluster by the mean sRGB of its pixels.
    let mut rgb = vec![[0.0f64; 4]; centres.len()];
    for (i, c) in px.iter().enumerate() {
        let s = &mut rgb[assign[i]];
        s[0] += f64::from(c[0]);
        s[1] += f64::from(c[1]);
        s[2] += f64::from(c[2]);
        s[3] += 1.0;
    }
    let mut out: Vec<Swatch> = rgb
        .iter()
        .filter(|s| s[3] > 0.0)
        .map(|s| Swatch {
            hex: to_hex(s[0] / s[3], s[1] / s[3], s[2] / s[3]),
            share: s[3] / px.len() as f64,
        })
        .collect();
    out.sort_by(|a, b| b.share.total_cmp(&a.share));
    out
}

/// Outline thickness: from every edge pixel (opaque, next to transparent), walk inward and count
/// dark pixels. The median over edges that start dark is the outline width; the colour is their
/// mean (`None` when most edges don't start dark).
#[must_use]
pub fn outline_of(img: &Bitmap) -> (f64, Option<String>) {
    let (w, h) = (i64::from(img.width), i64::from(img.height));
    let data = &img.data;
    let a = |x: i64, y: i64| {
        if x < 0 || y < 0 || x >= w || y >= h {
            0
        } else {
            data[((y * w + x) * 4 + 3) as usize]
        }
    };
    let dark = |x: i64, y: i64| {
        let o = ((y * w + x) * 4) as usize;
        luma(data[o], data[o + 1], data[o + 2]) < 0.3
    };
    let step = (((w * h) as f64 / 400_000.0).sqrt().floor() as usize).max(1);
    let mut widths: Vec<i64> = Vec::new();
    let mut edges = 0usize;
    let (mut cr, mut cg, mut cb) = (0.0, 0.0, 0.0);
    for y in (0..h).step_by(step) {
        for x in (0..w).step_by(step) {
            if a(x, y) < 128 {
                continue;
            }
            for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                if a(x - dx, y - dy) >= 128 {
                    continue;
                }
                edges += 1;
                if !dark(x, y) {
                    break;
                }
                let mut n = 0;
                while n < 64 && a(x + dx * n, y + dy * n) >= 128 && dark(x + dx * n, y + dy * n) {
                    n += 1;
                }
                // Thin parts (an eye line) are all dark: those aren't outlines.
                if a(x + dx * n, y + dy * n) >= 128 {
                    widths.push(n);
                    let o = ((y * w + x) * 4) as usize;
                    cr += f64::from(data[o]);
                    cg += f64::from(data[o + 1]);
                    cb += f64::from(data[o + 2]);
                }
                break;
            }
        }
    }
    if (widths.len() as f64) < 8f64.max(edges as f64 * 0.4) {
        return (0.0, None);
    }
    widths.sort_unstable();
    let n = widths.len() as f64;
    (
        widths[widths.len() / 2] as f64,
        Some(to_hex(cr / n, cg / n, cb / n)),
    )
}

/// The style card of a master painting.
#[must_use]
pub fn style_of(img: &Bitmap) -> StyleCard {
    let (outline, outline_color) = outline_of(img);
    StyleCard {
        palette: palette_of(img, 8),
        outline,
        outline_color,
        pixels: samples(img).len(),
        size: [img.width, img.height],
    }
}

/// How far a sheet's style is from the card. `scale` is sheet px per card px.
#[must_use]
pub fn drift_of(card: &StyleCard, img: &Bitmap, scale: f64) -> Drift {
    let sheet = palette_of(img, 8);
    let refs: Vec<Lab> = card.palette.iter().map(|s| lab(hex_rgb(&s.hex))).collect();
    let (mut sum, mut weight) = (0.0, 0.0);
    let mut stray = Vec::new();
    for s in sheet {
        let l = lab(hex_rgb(&s.hex));
        let d = refs.iter().map(|&r| delta_e(l, r)).fold(100.0, f64::min);
        sum += d * s.share;
        weight += s.share;
        if d > 25.0 && s.share > 0.02 {
            stray.push(s);
        }
    }
    let palette = if weight > 0.0 { sum / weight } else { 0.0 };
    let line = outline_of(img).0;
    let want = card.outline * scale;
    let outline = if want > 0.0 {
        line / want
    } else if line > 0.0 {
        2.0
    } else {
        1.0
    };
    let ok = palette <= DRIFT_PALETTE && outline >= DRIFT_OUTLINE.0 && outline <= DRIFT_OUTLINE.1;
    Drift {
        palette: js_round(palette * 10.0) / 10.0,
        outline: js_round(outline * 100.0) / 100.0,
        stray,
        ok,
    }
}

/// The flat colour the picture was drawn on: the most common corner colour.
#[must_use]
pub fn guess_key(img: &Bitmap) -> Rgb {
    let w = img.width as usize;
    let h = img.height as usize;
    let at = |x: usize, y: usize| {
        let o = (y * w + x) * 4;
        [img.data[o], img.data[o + 1], img.data[o + 2]]
    };
    if w == 0 || h == 0 {
        return [0, 255, 0];
    }
    let corners = [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)];
    let mut best = corners[0];
    let mut votes = 0;
    for c in corners {
        let n = corners
            .iter()
            .filter(|d| {
                hypot_n(&[
                    f64::from(c[0]) - f64::from(d[0]),
                    f64::from(c[1]) - f64::from(d[1]),
                    f64::from(c[2]) - f64::from(d[2]),
                ]) < 30.0
            })
            .count();
        if n > votes {
            votes = n;
            best = c;
        }
    }
    best
}

/// A keyed-out picture.
#[derive(Debug, Clone, PartialEq)]
pub struct Keyed {
    pub image: Bitmap,
    /// Share of pixels made fully clear.
    pub removed: f64,
    /// The key colour, `#rrggbb`.
    pub key: String,
}

/// Removes a flat key colour (green or magenta screen): alpha from the distance to the key, soft
/// between `inner` and `outer` (sRGB distance), and the key's spill taken out of the edge pixels.
/// `connected`: only key-coloured pixels reachable from the border are background.
#[must_use]
pub fn key_out(img: &Bitmap, key: Option<Rgb>, inner: f64, outer: f64, connected: bool) -> Keyed {
    let key = key.unwrap_or_else(|| guess_key(img));
    let (kr, kg, kb) = (f64::from(key[0]), f64::from(key[1]), f64::from(key[2]));
    let (w, h) = (img.width as usize, img.height as usize);
    let dist = |p: usize| {
        hypot_n(&[
            f64::from(img.data[p * 4]) - kr,
            f64::from(img.data[p * 4 + 1]) - kg,
            f64::from(img.data[p * 4 + 2]) - kb,
        ])
    };
    let reach = connected.then(|| {
        let mut reach = vec![false; w * h];
        let mut stack: Vec<usize> = Vec::new();
        if h > 0 {
            for x in 0..w {
                stack.extend([x, (h - 1) * w + x]);
            }
        }
        if w > 0 {
            for y in 0..h {
                stack.extend([y * w, y * w + w - 1]);
            }
        }
        while let Some(p) = stack.pop() {
            if reach[p] || dist(p) >= outer {
                continue;
            }
            reach[p] = true;
            let x = p % w;
            if x > 0 {
                stack.push(p - 1);
            }
            if x < w - 1 {
                stack.push(p + 1);
            }
            if p >= w {
                stack.push(p - w);
            }
            if p < w * (h - 1) {
                stack.push(p + w);
            }
        }
        reach
    });
    // The key's strongest channel is the one that spills.
    let spill = if kg >= kr && kg >= kb {
        1
    } else if kr >= kb {
        0
    } else {
        2
    };
    let mut out = vec![0u8; img.data.len()];
    let mut removed = 0usize;
    for (p, px) in img.data.chunks_exact(4).enumerate() {
        let mut ch = [f64::from(px[0]), f64::from(px[1]), f64::from(px[2])];
        let a0 = f64::from(px[3]);
        let d = hypot_n(&[ch[0] - kr, ch[1] - kg, ch[2] - kb]);
        let t = if reach.as_ref().is_some_and(|r| !r[p]) || d >= outer {
            1.0
        } else if d <= inner {
            0.0
        } else {
            (d - inner) / (outer - inner)
        };
        let alpha = js_round(a0 * t);
        if alpha < a0 {
            // Despill: the spill channel can't exceed the other two's mean on edge pixels.
            let others: Vec<f64> = (0..3).filter(|&k| k != spill).map(|k| ch[k]).collect();
            let cap = f64::midpoint(others[0], others[1]);
            if ch[spill] > cap {
                ch[spill] = cap;
            }
        }
        if alpha == 0.0 {
            removed += 1;
        }
        let o = p * 4;
        // Stored like a `Uint8Array` stores a fraction: cut, not rounded.
        out[o] = ch[0] as u8;
        out[o + 1] = ch[1] as u8;
        out[o + 2] = ch[2] as u8;
        out[o + 3] = alpha as u8;
    }
    Keyed {
        image: Bitmap {
            width: img.width,
            height: img.height,
            data: out,
        },
        removed: removed as f64 / (w * h).max(1) as f64,
        key: to_hex(kr, kg, kb),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn painted(w: u32, h: u32, f: impl Fn(u32, u32) -> [u8; 4]) -> Bitmap {
        let mut img = Bitmap::blank(w, h);
        for y in 0..h {
            for x in 0..w {
                let o = ((y * w + x) * 4) as usize;
                img.data[o..o + 4].copy_from_slice(&f(x, y));
            }
        }
        img
    }

    #[test]
    fn a_green_screen_is_keyed_out_but_green_paint_inside_stays() {
        // Green background, a black ring, and green paint inside the ring.
        let img = painted(60, 60, |x, y| {
            let d = (f64::from(x) - 30.0).hypot(f64::from(y) - 30.0);
            if (15.0..20.0).contains(&d) {
                [0, 0, 0, 255]
            } else {
                [0, 255, 0, 255]
            }
        });
        let r = key_out(&img, None, 40.0, 110.0, true);
        assert_eq!(r.key, "#00ff00");
        assert_eq!(r.image.data[3], 0);
        assert_eq!(r.image.data[(30 * 60 + 30) * 4 + 3], 255);
        let all = key_out(&img, None, 40.0, 110.0, false);
        assert_eq!(all.image.data[(30 * 60 + 30) * 4 + 3], 0);
    }
}
