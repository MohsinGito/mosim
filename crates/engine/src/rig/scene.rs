//! Scene image work (doc 19 Parts; doc 19, engine split): pieces placed over the master painting are
//! cropped for the art agent, cut from the master, placed back by their crop, drawn into the in-place
//! `parts/<piece>.png` files, stacked against the master (holes and spill), and turned around
//! their joint to show what is missing behind them. Pictures are straight RGBA; the layers they
//! are stacked on are premultiplied 32-bit floats.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    clippy::cast_possible_wrap,
    clippy::many_single_char_names
)]

use serde::Serialize;
use serde_json::Value;

use super::geom::{Pt, hypot, js_round, point_in_poly};
use super::png::Bitmap;
use crate::scene::{SceneCrop, ScenePiece};

/// A crop's side in pixels and the share of it left around the piece for the art agent to extend
/// into.
pub const FRAME: u32 = 512;
pub const MARGIN: f64 = 0.12;

/// Where a picture sits on the canvas: its centre, canvas pixels per picture pixel, clockwise
/// turn in degrees, and a mirror.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Placement {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub rotate: f64,
    pub flip: bool,
}

/// A piece's placement, when it has one.
#[must_use]
pub fn placement_of(p: &ScenePiece) -> Option<Placement> {
    Some(Placement {
        x: p.x?,
        y: p.y?,
        scale: p.scale.unwrap_or(1.0),
        rotate: p.rotate.unwrap_or(0.0),
        flip: p.flip.unwrap_or(false),
    })
}

fn outline_of(p: &ScenePiece) -> Option<&[Pt]> {
    p.outline.as_deref().filter(|o| o.len() >= 3)
}

/// The piece's outline bounds (or its crop's square) on the canvas: x, y, w, h.
#[must_use]
pub fn piece_box(p: &ScenePiece) -> Option<[f64; 4]> {
    if let Some(o) = outline_of(p) {
        let x0 = o.iter().map(|q| q[0]).fold(f64::INFINITY, f64::min);
        let y0 = o.iter().map(|q| q[1]).fold(f64::INFINITY, f64::min);
        let x1 = o.iter().map(|q| q[0]).fold(f64::NEG_INFINITY, f64::max);
        let y1 = o.iter().map(|q| q[1]).fold(f64::NEG_INFINITY, f64::max);
        return Some([x0, y0, x1 - x0, y1 - y0]);
    }
    p.crop.as_ref().map(|c| {
        let s = c.span * (1.0 - 2.0 * MARGIN);
        [c.x - s / 2.0, c.y - s / 2.0, s, s]
    })
}

// ── sampling and drawing ────────────────────────────────────────────────

/// Bilinear sample at picture pixel (x, y), premultiplied 0..1.
fn sample(img: &Bitmap, x: f64, y: f64) -> [f64; 4] {
    let fx0 = x - 0.5;
    let fy0 = y - 0.5;
    let x0 = fx0.floor();
    let y0 = fy0.floor();
    let fx = fx0 - x0;
    let fy = fy0 - y0;
    let mut out = [0.0; 4];
    for k in 0..4u32 {
        let sx = x0 + f64::from(k & 1);
        let sy = y0 + f64::from(k >> 1);
        if sx < 0.0 || sy < 0.0 || sx >= f64::from(img.width) || sy >= f64::from(img.height) {
            continue;
        }
        let w =
            (if k & 1 == 1 { fx } else { 1.0 - fx }) * (if k >> 1 == 1 { fy } else { 1.0 - fy });
        let o = (sy as usize * img.width as usize + sx as usize) * 4;
        let a = (f64::from(img.data[o + 3]) / 255.0) * w;
        out[0] += (f64::from(img.data[o]) / 255.0) * a;
        out[1] += (f64::from(img.data[o + 1]) / 255.0) * a;
        out[2] += (f64::from(img.data[o + 2]) / 255.0) * a;
        out[3] += a;
    }
    out
}

/// A premultiplied float layer the size of the canvas, with the piece on top at each pixel.
struct Layer {
    w: usize,
    h: usize,
    px: Vec<f32>,
    top: Vec<i16>,
}

impl Layer {
    fn new(w: u32, h: u32) -> Self {
        let (w, h) = (w as usize, h as usize);
        Self {
            w,
            h,
            px: vec![0.0; w * h * 4],
            top: vec![-1; w * h],
        }
    }

    fn get(&self, i: usize) -> f64 {
        f64::from(self.px[i])
    }

    fn bitmap(&self) -> Bitmap {
        let data = self
            .px
            .iter()
            .map(|&v| js_round(f64::from(v).min(1.0) * 255.0) as u8)
            .collect();
        straight(&Bitmap {
            width: self.w as u32,
            height: self.h as u32,
            data,
        })
    }
}

/// Premultiplied → straight alpha.
#[must_use]
pub fn straight(img: &Bitmap) -> Bitmap {
    let mut out = vec![0u8; img.data.len()];
    for (o, px) in out.chunks_exact_mut(4).zip(img.data.chunks_exact(4)) {
        let a = px[3];
        let k = if a > 0 { 255.0 / f64::from(a) } else { 0.0 };
        for c in 0..3 {
            o[c] = js_round(f64::from(px[c]) * k).min(255.0) as u8;
        }
        o[3] = a;
    }
    Bitmap {
        width: img.width,
        height: img.height,
        data: out,
    }
}

fn corners(t: &Placement, w: f64, h: f64) -> [Pt; 4] {
    let c = (t.rotate * std::f64::consts::PI / 180.0).cos();
    let s = (t.rotate * std::f64::consts::PI / 180.0).sin();
    let sx = t.scale * if t.flip { -1.0 } else { 1.0 };
    [
        [-w / 2.0, -h / 2.0],
        [w / 2.0, -h / 2.0],
        [w / 2.0, h / 2.0],
        [-w / 2.0, h / 2.0],
    ]
    .map(|[u, v]| {
        let px = u * sx;
        let py = v * t.scale;
        [t.x + px * c - py * s, t.y + px * s + py * c]
    })
}

/// Draws a placed picture over a layer. Returns its opaque pixel count and how many of them
/// fall where `inside` (the master's silhouette) is empty.
fn draw_over(
    l: &mut Layer,
    img: &Bitmap,
    t: &Placement,
    index: i16,
    inside: Option<&[bool]>,
) -> (usize, usize) {
    let pts = corners(t, f64::from(img.width), f64::from(img.height));
    let min = |k: usize| pts.iter().map(|p| p[k]).fold(f64::INFINITY, f64::min);
    let max = |k: usize| pts.iter().map(|p| p[k]).fold(f64::NEG_INFINITY, f64::max);
    let x0 = min(0).floor().max(0.0);
    let y0 = min(1).floor().max(0.0);
    let x1 = max(0).ceil().min(l.w as f64);
    let y1 = max(1).ceil().min(l.h as f64);
    let c = (-t.rotate * std::f64::consts::PI / 180.0).cos();
    let s = (-t.rotate * std::f64::consts::PI / 180.0).sin();
    let sx = t.scale * if t.flip { -1.0 } else { 1.0 };
    let (iw, ih) = (f64::from(img.width), f64::from(img.height));
    let (mut area, mut outside) = (0, 0);
    let mut y = y0;
    while y < y1 {
        let mut x = x0;
        while x < x1 {
            let dx = x + 0.5 - t.x;
            let dy = y + 0.5 - t.y;
            let u = (dx * c - dy * s) / sx + iw / 2.0;
            let v = (dx * s + dy * c) / t.scale + ih / 2.0;
            if !(u < -1.0 || v < -1.0 || u > iw + 1.0 || v > ih + 1.0) {
                let px = sample(img, u, v);
                let a = px[3];
                if a > 0.0 {
                    let i = y as usize * l.w + x as usize;
                    let o = i * 4;
                    let k = 1.0 - a;
                    for (ch, v) in px.iter().take(3).enumerate() {
                        l.px[o + ch] = (v + l.get(o + ch) * k) as f32;
                    }
                    l.px[o + 3] = (a + l.get(o + 3) * k) as f32;
                    if a > 0.5 {
                        l.top[i] = index;
                        area += 1;
                        if inside.is_some_and(|m| !m[i]) {
                            outside += 1;
                        }
                    }
                }
            }
            x += 1.0;
        }
        y += 1.0;
    }
    (area, outside)
}

/// One placed picture alone on a canvas-sized clear picture: a `parts/` file.
#[must_use]
pub fn render_piece(size: [u32; 2], img: &Bitmap, t: &Placement) -> Bitmap {
    let mut l = Layer::new(size[0], size[1]);
    draw_over(&mut l, img, t, 0, None);
    l.bitmap()
}

/// The master resampled onto the canvas (straight alpha).
#[must_use]
pub fn master_on_canvas(master: &Bitmap, size: [u32; 2]) -> Bitmap {
    if master.width == size[0] && master.height == size[1] {
        return master.clone();
    }
    let t = Placement {
        x: f64::from(size[0]) / 2.0,
        y: f64::from(size[1]) / 2.0,
        scale: f64::from(size[0]) / f64::from(master.width),
        rotate: 0.0,
        flip: false,
    };
    render_piece(size, master, &t)
}

fn silhouette(img: &Bitmap) -> Vec<bool> {
    img.data.chunks_exact(4).map(|p| p[3] > 127).collect()
}

// ── crops and cuts ──────────────────────────────────────────────────────

/// A tight square crop of one piece from the master for the art agent to clean and extend: the piece
/// centred with `margin` room around it, everything outside its outline faded. The crop's
/// transform comes back with it, so the result is placed back by it.
pub fn crop_piece(
    master: &Bitmap,
    size: [u32; 2],
    piece: &ScenePiece,
    frame: u32,
    margin: f64,
) -> Result<(Bitmap, SceneCrop), String> {
    let bx = piece_box(piece).ok_or_else(|| {
        format!(
            "{} has no outline: draw one on the master first",
            piece.name
        )
    })?;
    let cx = bx[0] + bx[2] / 2.0;
    let cy = bx[1] + bx[3] / 2.0;
    let span = 1f64.max(bx[2]).max(bx[3]) / (1.0 - 2.0 * margin);
    let kx = f64::from(master.width) / f64::from(size[0]);
    let ky = f64::from(master.height) / f64::from(size[1]);
    let f = frame as usize;
    let mut out = vec![0u8; f * f * 4];
    let outline = outline_of(piece);
    for v in 0..f {
        for u in 0..f {
            let x = cx + ((u as f64 + 0.5) / f64::from(frame) - 0.5) * span;
            let y = cy + ((v as f64 + 0.5) / f64::from(frame) - 0.5) * span;
            let px = sample(master, x * kx, y * ky);
            let mut a = px[3];
            if a <= 0.0 {
                continue;
            }
            let o = (v * f + u) * 4;
            for ch in 0..3 {
                out[o + ch] = js_round((px[ch] / a) * 255.0) as u8;
            }
            if outline.is_some_and(|o| !point_in_poly([x, y], o)) {
                a *= 0.3;
            }
            out[o + 3] = js_round(a * 255.0) as u8;
        }
    }
    Ok((
        Bitmap {
            width: frame,
            height: frame,
            data: out,
        },
        SceneCrop {
            x: cx,
            y: cy,
            span,
            frame,
        },
    ))
}

/// The piece cut exactly from the master by its outline (or box), at the master's resolution.
pub fn cut_piece(
    master: &Bitmap,
    size: [u32; 2],
    piece: &ScenePiece,
) -> Result<(Bitmap, Placement), String> {
    let bx = piece_box(piece).ok_or_else(|| {
        format!(
            "{} has no outline: draw one on the master first",
            piece.name
        )
    })?;
    let k = f64::from(master.width) / f64::from(size[0]);
    let w = (bx[2] * k).ceil().max(1.0) as usize;
    let h = (bx[3] * k).ceil().max(1.0) as usize;
    let mut out = vec![0u8; w * h * 4];
    let outline = outline_of(piece);
    let (left, top) = ((bx[0] * k).floor(), (bx[1] * k).floor());
    for y in 0..h {
        for x in 0..w {
            let mx = left + x as f64;
            let my = top + y as f64;
            if mx < 0.0
                || my < 0.0
                || mx >= f64::from(master.width)
                || my >= f64::from(master.height)
            {
                continue;
            }
            if outline.is_some_and(|o| !point_in_poly([(mx + 0.5) / k, (my + 0.5) / k], o)) {
                continue;
            }
            let s = (my as usize * master.width as usize + mx as usize) * 4;
            let d = (y * w + x) * 4;
            out[d..d + 4].copy_from_slice(&master.data[s..s + 4]);
        }
    }
    Ok((
        Bitmap {
            width: w as u32,
            height: h as u32,
            data: out,
        },
        Placement {
            x: (left + w as f64 / 2.0) / k,
            y: (top + h as f64 / 2.0) / k,
            scale: 1.0 / k,
            rotate: 0.0,
            flip: false,
        },
    ))
}

/// Where a picture drawn from a crop goes: the crop's centre, scaled so its side covers the
/// crop's span, whatever size the art agent returned it at. The note says when it isn't square.
#[must_use]
pub fn place_from_crop(crop: &SceneCrop, w: u32, h: u32) -> (Placement, Option<String>) {
    let (wf, hf) = (f64::from(w), f64::from(h));
    let note = ((wf - hf).abs() / wf.max(hf) > 0.02)
        .then(|| format!("came back {w}×{h}, not square: placed by its width"));
    (
        Placement {
            x: crop.x,
            y: crop.y,
            scale: crop.span / wf,
            rotate: 0.0,
            flip: false,
        },
        note,
    )
}

// ── checks ──────────────────────────────────────────────────────────────

/// A piece with its picture.
pub struct Placed<'a> {
    pub piece: &'a ScenePiece,
    pub image: &'a Bitmap,
}

/// One piece in the stack check.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AssemblePiece {
    pub name: String,
    /// Opaque pixels of the piece on the canvas.
    pub area: usize,
    /// Share of them where the master is empty.
    pub outside: f64,
    /// Mean colour difference (0..255) from the master where the piece is on top.
    pub colour: f64,
}

/// The stack check.
#[derive(Debug, Clone, PartialEq)]
pub struct Assembled {
    pub image: Bitmap,
    /// Share of the master's silhouette no piece covers.
    pub holes: f64,
    /// Share of the stack outside the master's silhouette.
    pub spill: f64,
    /// Most outside first.
    pub pieces: Vec<AssemblePiece>,
}

const RED: [f64; 4] = [1.0, 0.16, 0.16, 0.9];
const BLUE: [f64; 4] = [0.16, 0.47, 1.0, 0.75];

fn round3(v: f64) -> f64 {
    js_round(v * 1000.0) / 1000.0
}

/// Greys every pixel, so the check's red and blue are the only colours.
fn grey(l: &mut Layer) {
    for o in (0..l.px.len()).step_by(4) {
        let v = 0.3 * l.get(o) + 0.59 * l.get(o + 1) + 0.11 * l.get(o + 2);
        let a = l.get(o + 3);
        let k = (0.35 * a + 0.65 * v) as f32;
        l.px[o] = k;
        l.px[o + 1] = k;
        l.px[o + 2] = k;
    }
}

fn tint(l: &mut Layer, i: usize, c: [f64; 4]) {
    let o = i * 4;
    let k = 1.0 - c[3];
    for ch in 0..3 {
        l.px[o + ch] = (c[ch] * c[3] + l.get(o + ch) * k) as f32;
    }
    l.px[o + 3] = (c[3] + l.get(o + 3) * k) as f32;
}

/// Stacks every shown piece and compares it with the master: red where the master shows and no
/// piece covers it, blue where a piece spills past the master, and per piece how much of it lies
/// outside and how far its colour is from the master under it.
#[must_use]
pub fn assemble(master: &Bitmap, size: [u32; 2], placed: &[Placed<'_>]) -> Assembled {
    let reference = master_on_canvas(master, size);
    let inside = silhouette(&reference);
    let mut l = Layer::new(size[0], size[1]);
    let stats: Vec<(usize, usize)> = placed
        .iter()
        .enumerate()
        .map(|(i, p)| match placement_of(p.piece) {
            Some(t) if p.piece.hidden != Some(true) => {
                draw_over(&mut l, p.image, &t, i as i16, Some(&inside))
            }
            _ => (0, 0),
        })
        .collect();
    let mut colour = vec![(0.0f64, 0usize); placed.len()];
    for (i, &is_in) in inside.iter().enumerate() {
        let top = l.top[i];
        if is_in && top >= 0 {
            let a = l.get(i * 4 + 3);
            let o = i * 4;
            let d = (0..3)
                .map(|ch| ((l.get(o + ch) / a) * 255.0 - f64::from(reference.data[o + ch])).abs())
                .fold(0.0, |s, v| s + v);
            if let Some(c) = colour.get_mut(top as usize) {
                c.0 += d / 3.0;
                c.1 += 1;
            }
        }
    }
    grey(&mut l);
    let (mut master_px, mut stack_px, mut holes, mut spill) = (0usize, 0usize, 0usize, 0usize);
    for (i, &is_in) in inside.iter().enumerate() {
        let covered = l.get(i * 4 + 3) > 0.5;
        if is_in {
            master_px += 1;
        }
        if covered {
            stack_px += 1;
        }
        if is_in && !covered {
            holes += 1;
            tint(&mut l, i, RED);
        } else if !is_in && covered {
            spill += 1;
            tint(&mut l, i, BLUE);
        }
    }
    let mut pieces: Vec<AssemblePiece> = placed
        .iter()
        .zip(stats.iter().zip(&colour))
        .map(|(p, (&(area, outside), &(sum, n)))| AssemblePiece {
            name: p.piece.name.clone(),
            area,
            outside: if area > 0 {
                round3(outside as f64 / area as f64)
            } else {
                0.0
            },
            colour: if n > 0 { js_round(sum / n as f64) } else { 0.0 },
        })
        .filter(|p| p.area > 0)
        .collect();
    pieces.sort_by(|a, b| {
        b.outside
            .total_cmp(&a.outside)
            .then(b.colour.total_cmp(&a.colour))
    });
    Assembled {
        image: l.bitmap(),
        holes: if master_px > 0 {
            round3(holes as f64 / master_px as f64)
        } else {
            0.0
        },
        spill: if stack_px > 0 {
            round3(spill as f64 / stack_px as f64)
        } else {
            0.0
        },
        pieces,
    }
}

/// Joints under `joint` in the body (itself included).
fn branch(body: Option<&Value>, joint: &str) -> Vec<String> {
    let mut out = vec![joint.to_owned()];
    let joints: Vec<(String, Option<String>)> = body
        .and_then(|b| b.get("joints"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|j| {
            (
                j.get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                j.get("parent").and_then(Value::as_str).map(str::to_owned),
            )
        })
        .collect();
    let mut grew = true;
    while grew {
        grew = false;
        for (name, parent) in &joints {
            if parent.as_ref().is_some_and(|p| out.contains(p)) && !out.contains(name) {
                out.push(name.clone());
                grew = true;
            }
        }
    }
    out
}

/// The lift test.
#[derive(Debug, Clone, PartialEq)]
pub struct Lifted {
    pub image: Bitmap,
    /// Pieces that turned with it.
    pub moved: Vec<String>,
    pub pivot: Pt,
    /// Pixels that showed before and show nothing after.
    pub holes: usize,
    /// Bounds of the holes (x, y, w, h), when any.
    pub bx: Option<[usize; 4]>,
    /// Why the pivot may be wrong (the body isn't fitted to the art there yet).
    pub note: Option<String>,
}

/// Turns a piece (and every piece on joints below its joint) by `angle` degrees around its joint
/// and paints red where something showed before and nothing shows now: what is missing behind it.
pub fn lift(
    size: [u32; 2],
    placed: &[Placed<'_>],
    body: Option<&Value>,
    name: &str,
    angle: f64,
) -> Result<Lifted, String> {
    let target = placed
        .iter()
        .find(|p| p.piece.name == name)
        .ok_or_else(|| format!("no piece {name} in the scene"))?;
    let t0 = placement_of(target.piece).ok_or_else(|| format!("{name} is not placed yet"))?;
    let joints = target.piece.joint.as_deref().map(|j| branch(body, j));
    let moves = |p: &ScenePiece| {
        p.name == name
            || joints
                .as_ref()
                .is_some_and(|js| p.joint.as_ref().is_some_and(|j| js.contains(j)))
    };
    let at: Option<Pt> = target.piece.joint.as_deref().and_then(|jn| {
        body?
            .get("joints")?
            .as_array()?
            .iter()
            .find(|j| j.get("name").and_then(Value::as_str) == Some(jn))
            .and_then(|j| {
                let a = j.get("at")?.as_array()?;
                Some([a.first()?.as_f64()?, a.get(1)?.as_f64()?])
            })
    });
    let pivot = at.unwrap_or([t0.x, t0.y]);
    let r = f64::from(target.image.width.max(target.image.height)) * t0.scale * 0.6;
    let note = if at.is_none() {
        Some(format!(
            "{name} has no joint in the body: turned around its centre"
        ))
    } else if hypot(pivot[0] - t0.x, pivot[1] - t0.y) > r {
        Some(format!(
            "{} is off {name}: fit the body (or drag the joint in the Scene tab) first",
            target.piece.joint.as_deref().unwrap_or_default()
        ))
    } else {
        None
    };
    let c = (angle * std::f64::consts::PI / 180.0).cos();
    let s = (angle * std::f64::consts::PI / 180.0).sin();
    let mut before = Layer::new(size[0], size[1]);
    let mut after = Layer::new(size[0], size[1]);
    let mut turned_names = Vec::new();
    for (i, p) in placed.iter().enumerate() {
        let Some(t) = placement_of(p.piece) else {
            continue;
        };
        if p.piece.hidden == Some(true) {
            continue;
        }
        draw_over(&mut before, p.image, &t, i as i16, None);
        if !moves(p.piece) {
            draw_over(&mut after, p.image, &t, i as i16, None);
            continue;
        }
        turned_names.push(p.piece.name.clone());
        let dx = t.x - pivot[0];
        let dy = t.y - pivot[1];
        let turned = Placement {
            x: pivot[0] + dx * c - dy * s,
            y: pivot[1] + dx * s + dy * c,
            rotate: t.rotate + angle,
            ..t
        };
        draw_over(&mut after, p.image, &turned, i as i16, None);
    }
    grey(&mut after);
    let w = size[0] as usize;
    let mut holes = 0;
    let (mut x0, mut y0, mut x1, mut y1) = (w, size[1] as usize, None::<usize>, 0usize);
    for i in 0..w * size[1] as usize {
        if before.get(i * 4 + 3) > 0.5 && after.get(i * 4 + 3) <= 0.5 {
            holes += 1;
            tint(&mut after, i, RED);
            let (x, y) = (i % w, i / w);
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = Some(x1.map_or(x, |m| m.max(x)));
            y1 = y1.max(y);
        }
    }
    Ok(Lifted {
        image: after.bitmap(),
        moved: turned_names,
        pivot,
        holes,
        bx: x1.map(|x1| [x0, y0, x1 - x0 + 1, y1 - y0 + 1]),
        note,
    })
}

// ── plan ────────────────────────────────────────────────────────────────

const KEY_COLOURS: [&str; 17] = [
    "#e6194b", "#3cb44b", "#ffe119", "#4363d8", "#f58231", "#911eb4", "#46f0f0", "#f032e6",
    "#bcf60c", "#fabebe", "#008080", "#e6beff", "#9a6324", "#800000", "#aaffc3", "#808000",
    "#000075",
];

fn hex_rgba(hex: &str) -> [f64; 4] {
    let h = hex.trim_start_matches('#');
    let c = |i: usize| f64::from(u8::from_str_radix(&h[i..i + 2], 16).unwrap_or(0)) / 255.0;
    [c(0), c(2), c(4), 1.0]
}

/// `lowercase_snake_case`.
fn is_piece_name(n: &str) -> bool {
    !n.is_empty()
        && n.split('_').all(|w| {
            !w.is_empty()
                && w.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

/// The plan's guide.
pub struct PlanGuide {
    /// The master faint, each piece's outline in its own colour (straight alpha).
    pub image: Bitmap,
    /// One line per piece, back to front.
    pub key: Vec<String>,
    /// What is wrong with the plan.
    pub issues: Vec<String>,
}

/// The plan's guide (the master faint, each piece's outline in its own colour) and one key line
/// per piece, back to front, plus what is wrong with the plan.
#[must_use]
pub fn plan_guide(
    master: Option<&Bitmap>,
    size: [u32; 2],
    pieces: &[ScenePiece],
    body: Option<&Value>,
    template: &Value,
) -> PlanGuide {
    let mut img = super::draw::filled(size[0], size[1], [1.0, 1.0, 1.0, 1.0]);
    if let Some(master) = master {
        let r = master_on_canvas(master, size);
        for (o, px) in img.data.chunks_exact_mut(4).zip(r.data.chunks_exact(4)) {
            let a = (f64::from(px[3]) / 255.0) * 0.35;
            if a <= 0.0 {
                continue;
            }
            let luma = (0.3 * f64::from(px[0]) + 0.59 * f64::from(px[1]) + 0.11 * f64::from(px[2]))
                / 255.0;
            for c in &mut o[..3] {
                *c = js_round((luma * a + (1.0 - a)) * 255.0) as u8;
            }
        }
    }
    let joints: Vec<&str> = body
        .and_then(|b| b.get("joints"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|j| j.get("name").and_then(Value::as_str))
        .collect();
    let (w, h) = (f64::from(size[0]), f64::from(size[1]));
    let mut seen: Vec<&str> = Vec::new();
    let mut key = Vec::new();
    let mut issues = Vec::new();
    for (i, p) in pieces.iter().enumerate() {
        let colour = KEY_COLOURS[i % KEY_COLOURS.len()];
        if !is_piece_name(&p.name) {
            issues.push(format!(
                "{}: use lowercase snake_case (no \"--\", that is a look)",
                p.name
            ));
        }
        if seen.contains(&p.name.as_str()) {
            issues.push(format!("{}: named twice", p.name));
        }
        seen.push(&p.name);
        let joint = p
            .joint
            .clone()
            .or_else(|| super::fit::joint_for_name(template, &p.name).map(|g| g.0));
        match &joint {
            None => issues.push(format!("{}: no joint, and the name says none", p.name)),
            Some(j) if body.is_some() && !joints.contains(&j.as_str()) => {
                issues.push(format!("{}: no joint {j} in the body", p.name));
            }
            _ => {}
        }
        let bx = piece_box(p);
        if bx.is_none() && p.image.is_none() {
            issues.push(format!("{}: no outline yet", p.name));
        }
        if let Some(b) = bx
            && (b[0] < 0.0 || b[1] < 0.0 || b[0] + b[2] > w || b[1] + b[3] > h)
        {
            issues.push(format!(
                "{}: outline leaves the {}×{} canvas",
                p.name, size[0], size[1]
            ));
        }
        let c = hex_rgba(colour);
        if let Some(pts) = outline_of(p) {
            for (j, a) in pts.iter().enumerate() {
                let b = pts[(j + 1) % pts.len()];
                super::draw::line(&mut img, *a, b, c, 2.0);
            }
        } else if let Some([x, y, bw, bh]) = bx {
            super::draw::line(&mut img, [x, y], [x + bw, y], c, 2.0);
            super::draw::line(&mut img, [x + bw, y], [x + bw, y + bh], c, 2.0);
            super::draw::line(&mut img, [x + bw, y + bh], [x, y + bh], c, 2.0);
            super::draw::line(&mut img, [x, y + bh], [x, y], c, 2.0);
        }
        let at = bx.map_or_else(String::new, |b| {
            format!(
                " box {}",
                b.iter()
                    .map(|v| js_round(*v).to_string())
                    .collect::<Vec<_>>()
                    .join(",")
            )
        });
        key.push(format!(
            "{} {} {colour} {} {}{at}",
            i + 1,
            p.name,
            joint.as_deref().unwrap_or("?"),
            p.make_kind()
        ));
    }
    PlanGuide {
        image: straight(&img),
        key,
        issues,
    }
}

// ── apply ───────────────────────────────────────────────────────────────

/// The body with the scene's placed pieces as its pieces, in the scene's order: their joint from
/// the scene, the body, or the name; pieces the body has that the scene never made stay where
/// they were. `managed` are the pieces an earlier apply wrote (the ones the scene dropped leave
/// the body), and `changed` the ones whose picture changed (their box and unpainted mesh are
/// fitted again). Returns the body and the placed pieces that couldn't join it, with why.
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn apply_to_body(
    body: &Value,
    pieces: &[ScenePiece],
    template: &Value,
    managed: &[String],
    changed: &[String],
) -> (Value, Vec<String>) {
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
    let joints: Vec<String> = body
        .get("joints")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|j| text(j, "name"))
        .collect();
    let old: &[Value] = body
        .get("pieces")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice);
    let find_old = |name: &str| {
        old.iter()
            .find(|p| text(p, "name").as_deref() == Some(name))
    };
    let mut in_scene: Vec<String> = Vec::new();
    let mut skipped = Vec::new();
    let mut ours: Vec<Value> = Vec::new();
    for sp in pieces {
        if sp.image.is_none() || placement_of(sp).is_none() {
            continue;
        }
        let was = find_old(&sp.name);
        let guess = super::fit::joint_for_name(template, &sp.name);
        let joint = sp
            .joint
            .clone()
            .or_else(|| was.and_then(|w| text(w, "joint")))
            .or_else(|| guess.as_ref().map(|g| g.0.clone()));
        let Some(joint) = joint.filter(|j| joints.contains(j)) else {
            let why = match sp
                .joint
                .clone()
                .or_else(|| was.and_then(|w| text(w, "joint")))
                .or_else(|| guess.as_ref().map(|g| g.0.clone()))
            {
                Some(j) => format!("no joint {j} in the body"),
                None => "no joint".into(),
            };
            skipped.push(format!("{}: {why}", sp.name));
            continue;
        };
        in_scene.push(sp.name.clone());
        let to = match (was, &guess) {
            (Some(w), _) if text(w, "joint").as_deref() == Some(joint.as_str()) => text(w, "to"),
            (_, Some(g)) if g.0 == joint => g.1.clone(),
            _ => None,
        };
        let mut base = if let Some(w) = was.and_then(Value::as_object) {
            w.clone()
        } else {
            let mut m = serde_json::Map::new();
            m.insert("name".into(), Value::from(sp.name.clone()));
            m.insert("image".into(), Value::from(""));
            m.insert("joint".into(), Value::from(joint.clone()));
            m
        };
        base.insert(
            "image".into(),
            Value::from(format!("parts/{}.png", sp.name)),
        );
        base.insert("joint".into(), Value::from(joint.clone()));
        match &sp.outfit {
            Some(o) => {
                base.insert("outfit".into(), Value::from(o.clone()));
            }
            None => {
                base.shift_remove("outfit");
            }
        }
        match to {
            Some(t) => {
                base.insert("to".into(), Value::from(t));
            }
            None => {
                base.shift_remove("to");
            }
        }
        let moved = was.is_some_and(|w| text(w, "joint").as_deref() != Some(joint.as_str()));
        if changed.contains(&sp.name) || moved {
            base.shift_remove("box");
            if base
                .get("mesh")
                .and_then(|m| m.get("painted"))
                .and_then(Value::as_bool)
                != Some(true)
            {
                base.shift_remove("mesh");
            }
        }
        ours.push(Value::Object(base));
    }
    // Pieces the scene never made keep their place after the piece before them.
    let mut out = ours;
    let mut after: Option<String> = None;
    for p in old {
        let name = text(p, "name").unwrap_or_default();
        if in_scene.contains(&name) {
            after = Some(name);
            continue;
        }
        if managed.contains(&name) {
            continue;
        }
        let at = after.as_ref().map_or(0, |a| {
            out.iter()
                .position(|q| text(q, "name").as_ref() == Some(a))
                .map_or(0, |i| i + 1)
        });
        out.insert(at, p.clone());
        after = Some(name);
    }
    let mut next = body.as_object().cloned().unwrap_or_default();
    next.insert("pieces".into(), Value::Array(out));
    (Value::Object(next), skipped)
}

/// The body with the scene's outfits in it: each one listed, its looks written this apply
/// (`written`, keyed `<outfit>/<piece>`) pointing at `parts/<outfit>/<piece>.png`, and looks an
/// earlier apply wrote (`managed`) that the scene dropped taken out. Outfits and looks the scene
/// never made stay as they are.
#[must_use]
pub fn outfits_to_body(
    body: &Value,
    outfits: &[crate::scene::SceneOutfit],
    managed: &[String],
    written: &serde_json::Map<String, Value>,
) -> Value {
    let mut list: Vec<Value> = body
        .get("outfits")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let had = body.get("outfits").is_some();
    let name_of = |v: &Value| v.get("name").and_then(Value::as_str).map(str::to_owned);
    for o in outfits {
        if !list
            .iter()
            .any(|v| name_of(v).as_deref() == Some(o.name.as_str()))
        {
            list.push(serde_json::json!({ "name": o.name }));
        }
    }
    for key in managed.iter().chain(written.keys()) {
        let Some((outfit, piece)) = key.split_once('/') else {
            continue;
        };
        let Some(entry) = list
            .iter_mut()
            .find(|v| name_of(v).as_deref() == Some(outfit))
            .and_then(Value::as_object_mut)
        else {
            continue;
        };
        let path = format!("parts/{key}.png");
        let looks = entry
            .entry("looks")
            .or_insert_with(|| Value::Object(serde_json::Map::new()));
        let Some(looks) = looks.as_object_mut() else {
            continue;
        };
        if written.contains_key(key) {
            looks.insert(piece.to_owned(), Value::from(path));
        } else if looks.get(piece).and_then(Value::as_str) == Some(path.as_str()) {
            looks.shift_remove(piece);
        }
        if looks.is_empty() {
            entry.shift_remove("looks");
        }
    }
    let mut next = body.as_object().cloned().unwrap_or_default();
    if had || !list.is_empty() {
        next.insert("outfits".into(), Value::Array(list));
    }
    Value::Object(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outfits_reach_the_body() {
        let body = serde_json::json!({
            "pieces": [],
            "outfits": [{ "name": "old", "looks": { "arm": "parts/old/arm.png" } }]
        });
        let outfits = vec![crate::scene::SceneOutfit {
            name: "knight".into(),
            ..Default::default()
        }];
        let mut written = serde_json::Map::new();
        written.insert("knight/body".into(), Value::Null);
        let managed = vec!["knight/head".to_owned(), "body".to_owned()];
        let out = outfits_to_body(&body, &outfits, &managed, &written);
        assert_eq!(out["outfits"][0]["looks"]["arm"], "parts/old/arm.png");
        assert_eq!(out["outfits"][1]["name"], "knight");
        assert_eq!(out["outfits"][1]["looks"]["body"], "parts/knight/body.png");
        assert!(out["outfits"][1]["looks"].get("head").is_none());
    }

    fn square(w: u32, h: u32, rgba: [u8; 4]) -> Bitmap {
        let mut img = Bitmap::blank(w, h);
        for px in img.data.chunks_exact_mut(4) {
            px.copy_from_slice(&rgba);
        }
        img
    }

    fn piece(name: &str, x: f64, y: f64, joint: Option<&str>) -> ScenePiece {
        ScenePiece {
            name: name.into(),
            joint: joint.map(Into::into),
            image: Some(format!("scene/pieces/{name}.png")),
            x: Some(x),
            y: Some(y),
            ..ScenePiece::default()
        }
    }

    #[test]
    fn a_piece_is_drawn_in_place_and_the_stack_shows_holes() {
        let red = square(20, 20, [255, 0, 0, 255]);
        let part = render_piece(
            [100, 100],
            &red,
            &placement_of(&piece("a", 30.0, 30.0, None)).unwrap(),
        );
        let at = |x: usize, y: usize| part.data[(y * 100 + x) * 4 + 3];
        assert_eq!(at(30, 30), 255);
        assert_eq!(at(60, 60), 0);
        // Master: a 40×40 block; the piece covers a quarter of it.
        let mut master = Bitmap::blank(100, 100);
        for y in 20..60 {
            for x in 20..60 {
                master.data[(y * 100 + x) * 4..(y * 100 + x) * 4 + 4]
                    .copy_from_slice(&[255, 0, 0, 255]);
            }
        }
        let p = piece("a", 30.0, 30.0, None);
        let r = assemble(
            &master,
            [100, 100],
            &[Placed {
                piece: &p,
                image: &red,
            }],
        );
        assert!((r.holes - 0.75).abs() < 0.02, "{}", r.holes);
        assert_eq!(r.pieces[0].colour, 0.0);
    }

    fn plan_body() -> (Value, Value) {
        let body = serde_json::json!({
            "template": "humanoid", "canvas": [100, 100],
            "joints": [
                { "name": "hip", "at": [45, 70] },
                { "name": "shoulder.r", "parent": "hip", "at": [60, 40] }
            ],
            "pieces": [{ "name": "shadow", "image": "parts/shadow.png", "joint": "hip" }]
        });
        let template = serde_json::json!({
            "id": "humanoid", "joints": body["joints"],
            "parts": [
                { "match": ["torso"], "joint": "hip" },
                { "match": ["arm"], "joint": "shoulder.{side}" }
            ],
            "dangles": []
        });
        (body, template)
    }

    #[test]
    fn placed_pieces_join_the_body_in_scene_order_beside_its_own() {
        let (body, template) = plan_body();
        let pieces = [
            piece("torso", 45.0, 50.0, None),
            piece("arm_f", 72.0, 40.0, None),
            ScenePiece {
                name: "plan_only".into(),
                ..ScenePiece::default()
            },
        ];
        let (b, skipped) = apply_to_body(
            &body,
            &pieces,
            &template,
            &["gone".to_owned()],
            &["torso".to_owned()],
        );
        let got: Vec<(String, String, String)> = b["pieces"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| {
                let f = |k: &str| p[k].as_str().unwrap_or_default().to_owned();
                (f("name"), f("joint"), f("image"))
            })
            .collect();
        let want = [
            ("shadow", "hip", "parts/shadow.png"),
            ("torso", "hip", "parts/torso.png"),
            ("arm_f", "shoulder.r", "parts/arm_f.png"),
        ];
        assert_eq!(
            got,
            want.map(|(a, b, c)| (a.to_owned(), b.to_owned(), c.to_owned()))
        );
        assert_eq!(skipped, Vec::<String>::new());
    }
}
