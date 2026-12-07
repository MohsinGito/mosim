//! Look sheets (doc 20, C2), the Rust home of `runtime/src/core/rig/looksheet.ts`: one image
//! call draws a whole family of looks (every hand pose, the sleeve angles, the faces), so the
//! style holds inside the family. The guide is a grid; each cell shows the piece it redraws,
//! faint, exactly where it sits, so a look cut from a cell lands back on the canvas in place with
//! no fitting. Then 0-token checks per cell: drawn, size, place, edge, and style drift against
//! the character's style card.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    clippy::cast_possible_wrap,
    clippy::many_single_char_names,
    clippy::manual_midpoint
)]

use std::collections::HashMap;
use std::hash::BuildHasher;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::draw;
use super::geom::{hypot, js_round, opaque_box};
use super::png::Bitmap;
use super::style::{self, Drift, StyleCard};

/// A family of looks the template knows (`lookSheets` in the template file).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LookFamily {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
    /// Pieces on these joints (`{side}` is r and l).
    pub joints: Vec<String>,
    /// And whose name contains one of these (all pieces on the joints when absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#match: Option<Vec<String>>,
    pub looks: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LookCell {
    pub piece: String,
    pub look: String,
    /// Cell in the sheet, sheet pixels.
    pub x: i64,
    pub y: i64,
    pub w: i64,
    pub h: i64,
    /// Canvas box the cell maps onto (the piece's box, padded), canvas pixels.
    pub r#box: [i64; 4],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LookSheetLayout {
    pub family: String,
    pub template: Value,
    /// Sheet size (an image-model size).
    pub size: [i64; 2],
    /// Sheet pixels per canvas pixel.
    pub scale: f64,
    pub canvas: [i64; 2],
    pub cells: Vec<LookCell>,
}

/// One cut cell's checks.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CellCheck {
    pub piece: String,
    pub look: String,
    pub file: String,
    pub ok: bool,
    /// `empty`, `size`, `place`, `edge`, `style`.
    pub problems: Vec<String>,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drift: Option<Drift>,
}

/// Sizes image models take; the layout picks the one that draws cells biggest.
pub const SHEET_SIZES: [[i64; 2]; 3] = [[1536, 1024], [1024, 1024], [1024, 1536]];

const GAP: i64 = 24;
const PAD: f64 = 0.3;
/// Cell frame line width in the guide (sheet px); cuts start inside it.
const FRAME: f64 = 2.0;

#[must_use]
pub fn look_file(piece: &str, look: &str) -> String {
    format!("parts/{piece}--{look}.png")
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn pieces(body: &Value) -> &[Value] {
    body.get("pieces")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn box_of(v: &Value) -> Option<[f64; 4]> {
    serde_json::from_value(v.get("box")?.clone()).ok()
}

/// Pieces a family redraws, base pieces only.
#[must_use]
pub fn family_pieces<'a>(body: &'a Value, family: &LookFamily) -> Vec<&'a Value> {
    let joints: Vec<String> = family
        .joints
        .iter()
        .flat_map(|j| {
            if j.contains("{side}") {
                vec![j.replace("{side}", "r"), j.replace("{side}", "l")]
            } else {
                vec![j.clone()]
            }
        })
        .collect();
    pieces(body)
        .iter()
        .filter(|p| {
            let name = text(p, "name").unwrap_or_default().to_lowercase();
            p.get("outfit")
                .is_none_or(|o| o.is_null() || o == &json!(false))
                && text(p, "joint").is_some_and(|j| joints.iter().any(|x| x == j))
                && family
                    .r#match
                    .as_ref()
                    .is_none_or(|m| m.is_empty() || m.iter().any(|m| name.contains(m.as_str())))
        })
        .collect()
}

/// The grid: one cell per (piece, look) still missing (or every look with `all`), every cell
/// the same size so a piece reads at one scale across the sheet.
#[must_use]
pub fn layout<S: BuildHasher>(
    body: &Value,
    family: &LookFamily,
    images: &HashMap<String, Bitmap, S>,
    all: bool,
    looks: &[String],
) -> LookSheetLayout {
    let canvas = body
        .get("canvas")
        .and_then(|c| serde_json::from_value::<[f64; 2]>(c.clone()).ok())
        .map_or([1024, 1024], |c| [c[0] as i64, c[1] as i64]);
    let wanted: &[String] = if looks.is_empty() {
        &family.looks
    } else {
        looks
    };
    let mut items: Vec<(String, String, [f64; 4])> = Vec::new();
    let (mut cw, mut ch) = (1.0f64, 1.0f64);
    for p in family_pieces(body, family) {
        let src = text(p, "image").and_then(|i| images.get(i));
        let Some(b) =
            box_of(p).or_else(|| src.and_then(|s| opaque_box(s, 8)).map(|b| b.map(f64::from)))
        else {
            continue;
        };
        let pw = (b[2] * PAD).ceil();
        let ph = (b[3] * PAD).ceil();
        let bx = [b[0] - pw, b[1] - ph, b[2] + pw * 2.0, b[3] + ph * 2.0];
        cw = cw.max(bx[2]);
        ch = ch.max(bx[3]);
        for look in wanted {
            if !all
                && p.pointer(&format!("/looks/{look}"))
                    .is_some_and(|v| !v.is_null())
            {
                continue;
            }
            items.push((
                text(p, "name").unwrap_or_default().to_owned(),
                look.clone(),
                bx,
            ));
        }
    }
    // Centre every box in a common cell size.
    let n = items.len() as f64;
    let (mut size, mut scale, mut cols) = (SHEET_SIZES[0], 0.0, 1.0);
    for s in SHEET_SIZES {
        let mut c = 1.0;
        while c <= n.max(1.0) {
            let rows = (n / c).ceil();
            let k = ((s[0] as f64 - GAP as f64 * (c + 1.0)) / (cw * c))
                .min((s[1] as f64 - GAP as f64 * (rows + 1.0)) / (ch * rows))
                .min(2.0);
            if k > scale {
                (size, scale, cols) = (s, k, c);
            }
            c += 1.0;
        }
    }
    let cell_w = (cw * scale).floor();
    let cell_h = (ch * scale).floor();
    let rows = (n / cols).ceil().max(1.0);
    let gap = GAP as f64;
    let ox = ((size[0] as f64 - (cell_w * cols + gap * (cols - 1.0))) / 2.0).floor();
    let oy = ((size[1] as f64 - (cell_h * rows + gap * (rows - 1.0))) / 2.0).floor();
    let cells = items
        .into_iter()
        .enumerate()
        .map(|(i, (piece, look, b))| {
            let col = (i as f64) % cols;
            let row = (i as f64 / cols).floor();
            // The canvas box grows to the common cell size around its centre.
            let cx = b[0] + b[2] / 2.0;
            let cy = b[1] + b[3] / 2.0;
            LookCell {
                piece,
                look,
                x: (ox + col * (cell_w + gap)) as i64,
                y: (oy + row * (cell_h + gap)) as i64,
                w: cell_w as i64,
                h: cell_h as i64,
                r#box: [
                    js_round(cx - cw / 2.0) as i64,
                    js_round(cy - ch / 2.0) as i64,
                    cw as i64,
                    ch as i64,
                ],
            }
        })
        .collect();
    LookSheetLayout {
        family: family.name.clone(),
        template: body.get("template").cloned().unwrap_or(Value::Null),
        size,
        scale,
        canvas,
        cells,
    }
}

/// Bilinear sample (premultiplied while filtering so clear pixels don't bleed), straight out.
fn sample(img: &Bitmap, x: f64, y: f64) -> [f64; 4] {
    let (w, h) = (i64::from(img.width), i64::from(img.height));
    let x0 = (x.floor() as i64).clamp(0, w - 1);
    let y0 = (y.floor() as i64).clamp(0, h - 1);
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let fx = (x - x0 as f64).clamp(0.0, 1.0);
    let fy = (y - y0 as f64).clamp(0.0, 1.0);
    let mut out = [0.0; 4];
    for (k, o) in out.iter_mut().enumerate() {
        let p = |xx: i64, yy: i64| {
            let i = ((yy * w + xx) * 4) as usize;
            let a = f64::from(img.data[i + 3]) / 255.0;
            if k == 3 {
                f64::from(img.data[i + 3])
            } else {
                f64::from(img.data[i + k]) * a
            }
        };
        let top = p(x0, y0) * (1.0 - fx) + p(x1, y0) * fx;
        let bot = p(x0, y1) * (1.0 - fx) + p(x1, y1) * fx;
        *o = top * (1.0 - fy) + bot * fy;
    }
    let a = out[3] / 255.0;
    for v in &mut out[..3] {
        *v = if a > 0.0 { *v / a } else { 0.0 };
    }
    out
}

/// The guide: cell frames and each piece's own picture, faint, where the look must sit
/// (premultiplied, opaque).
#[must_use]
pub fn guide<S: BuildHasher>(
    layout: &LookSheetLayout,
    body: &Value,
    images: &HashMap<String, Bitmap, S>,
) -> Bitmap {
    let [sw, sh] = layout.size;
    let mut img = draw::filled(sw as u32, sh as u32, [1.0, 1.0, 1.0, 1.0]);
    for c in &layout.cells {
        let src = pieces(body)
            .iter()
            .find(|p| text(p, "name") == Some(c.piece.as_str()))
            .and_then(|p| text(p, "image"))
            .and_then(|i| images.get(i));
        if let Some(src) = src {
            for y in 0..c.h {
                for x in 0..c.w {
                    let px = sample(
                        src,
                        c.r#box[0] as f64 + x as f64 / layout.scale,
                        c.r#box[1] as f64 + y as f64 / layout.scale,
                    );
                    let a = (px[3] / 255.0) * 0.22;
                    if a <= 0.0 {
                        continue;
                    }
                    let o = (((c.y + y) * sw + c.x + x) * 4) as usize;
                    // Greyscale ghost on white (premultiplied, opaque target).
                    let g = (px[0] * 0.3 + px[1] * 0.59 + px[2] * 0.11) * a;
                    for k in 0..3 {
                        img.data[o + k] =
                            js_round(f64::from(img.data[o + k]) * (1.0 - a) + g) as u8;
                    }
                }
            }
        }
        let grey = [0.75, 0.75, 0.78, 1.0];
        let (x0, y0, x1, y1) = (
            c.x as f64,
            c.y as f64,
            (c.x + c.w) as f64,
            (c.y + c.h) as f64,
        );
        draw::line(&mut img, [x0, y0], [x1, y0], grey, FRAME);
        draw::line(&mut img, [x1, y0], [x1, y1], grey, FRAME);
        draw::line(&mut img, [x1, y1], [x0, y1], grey, FRAME);
        draw::line(&mut img, [x0, y1], [x0, y0], grey, FRAME);
    }
    img
}

/// Key lines for the prompt: one per cell, in reading order.
#[must_use]
pub fn key(layout: &LookSheetLayout) -> Vec<String> {
    layout
        .cells
        .iter()
        .enumerate()
        .map(|(i, c)| {
            format!(
                "cell {} ({},{} {}×{}): {} as \"{}\"",
                i + 1,
                c.x,
                c.y,
                c.w,
                c.h,
                c.piece,
                c.look
            )
        })
        .collect()
}

/// Whether a cell of the drawn sheet still matches the guide (mean difference under 6 of 255).
fn same_as_guide(sheet: &Bitmap, guide: &Bitmap, c: &LookCell, sx: f64, sy: f64) -> bool {
    let (mut sum, mut n) = (0.0, 0.0);
    let step = ((c.w.min(c.h) as f64) / 64.0).floor().max(1.0) as i64;
    let mut y = 4;
    while y < c.h - 4 {
        let mut x = 4;
        while x < c.w - 4 {
            let g = (((c.y + y) * i64::from(guide.width) + c.x + x) * 4) as usize;
            let px = (js_round((c.x + x) as f64 * sx) as i64).min(i64::from(sheet.width) - 1);
            let py = (js_round((c.y + y) as f64 * sy) as i64).min(i64::from(sheet.height) - 1);
            let o = ((py * i64::from(sheet.width) + px) * 4) as usize;
            for k in 0..3 {
                let a = sheet.data.get(o + k).copied().unwrap_or(0);
                let b = guide.data.get(g + k).copied().unwrap_or(0);
                sum += (f64::from(a) - f64::from(b)).abs();
            }
            n += 3.0;
            x += step;
        }
        y += step;
    }
    n > 0.0 && sum / n < 6.0
}

/// Whether the image has real transparency (else it was drawn on a flat colour).
fn has_alpha(img: &Bitmap) -> bool {
    let count = img.len();
    let step = (count / 20000).max(1);
    let (mut clear, mut n) = (0usize, 0usize);
    let mut i = 0;
    while i < count {
        n += 1;
        if img.data.get(i * 4 + 3).copied().unwrap_or(255) < 16 {
            clear += 1;
        }
        i += step;
    }
    clear as f64 > n as f64 * 0.05
}

/// What cutting a sheet made: the look files (character-relative path → picture), the body with
/// them registered, and one check per cell.
pub struct Cut {
    pub files: Vec<(String, Bitmap)>,
    pub body: Value,
    pub checks: Vec<CellCheck>,
}

/// Cuts a drawn sheet back into canvas-sized look files and registers them on the body. A sheet
/// at another resolution is mapped by ratio. Sheets with no alpha lose their flat background
/// (only the part connected to each cell's border, so white gloves stay white).
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn cut<S: BuildHasher>(
    layout: &LookSheetLayout,
    sheet: &Bitmap,
    body: &Value,
    images: &HashMap<String, Bitmap, S>,
    card: Option<&StyleCard>,
) -> Cut {
    let [cw, ch] = layout.canvas;
    let sx = f64::from(sheet.width) / layout.size[0] as f64;
    let sy = f64::from(sheet.height) / layout.size[1] as f64;
    let keyed = !has_alpha(sheet);
    let key = keyed.then(|| style::guess_key(sheet));
    // What the sheet would be if nothing were drawn: a cell that still matches it is empty.
    let guide = keyed.then(|| guide(layout, body, images));
    let mut files = Vec::new();
    let mut checks = Vec::new();
    let mut added: Vec<(String, Map<String, Value>)> = Vec::new();
    for c in &layout.cells {
        // The cell inside its frame line, at sheet resolution, background removed per cell.
        let inset = (FRAME * 2.0 * sx.max(sy)).ceil();
        let cell_w = (js_round(c.w as f64 * sx) - inset * 2.0).max(1.0) as u32;
        let cell_h = (js_round(c.h as f64 * sy) - inset * 2.0).max(1.0) as u32;
        let mut crop = Bitmap::blank(cell_w, cell_h);
        let left = (js_round(c.x as f64 * sx) + inset) as usize;
        let top = (js_round(c.y as f64 * sy) + inset) as usize;
        let row = cell_w as usize * 4;
        for y in 0..cell_h as usize {
            let src = ((top + y) * sheet.width as usize + left) * 4;
            let end = (src + row).min(sheet.data.len());
            if src < end {
                crop.data[y * row..y * row + (end - src)].copy_from_slice(&sheet.data[src..end]);
            }
        }
        let cell = match key {
            Some(k) => style::key_out(&crop, Some(k), 40.0, 110.0, true).image,
            None => crop,
        };
        // Back onto the canvas, in place.
        let mut out = Bitmap::blank(cw as u32, ch as u32);
        let k = layout.scale * sx;
        let mut touches = false;
        for y in 0..c.r#box[3] {
            let cy = c.r#box[1] + y;
            if cy < 0 || cy >= ch {
                continue;
            }
            for x in 0..c.r#box[2] {
                let cx = c.r#box[0] + x;
                if cx < 0 || cx >= cw {
                    continue;
                }
                let u = x as f64 * k - inset;
                let v = y as f64 * k - inset;
                if u < 0.0 || v < 0.0 || u > f64::from(cell_w) - 1.0 || v > f64::from(cell_h) - 1.0
                {
                    continue;
                }
                let px = sample(&cell, u, v);
                if px[3] < 1.0 {
                    continue;
                }
                let o = ((cy * cw + cx) * 4) as usize;
                for (d, v) in out.data[o..o + 4].iter_mut().zip(px) {
                    *d = js_round(v) as u8;
                }
                if px[3] > 128.0
                    && (u < 2.0
                        || v < 2.0
                        || u > f64::from(cell_w) - 3.0
                        || v > f64::from(cell_h) - 3.0)
                {
                    touches = true;
                }
            }
        }
        let file = look_file(&c.piece, &c.look);
        let mut problems: Vec<&str> = Vec::new();
        let mut notes: Vec<String> = Vec::new();
        let base = pieces(body)
            .iter()
            .find(|p| text(p, "name") == Some(c.piece.as_str()))
            .and_then(|p| text(p, "image"))
            .and_then(|i| images.get(i));
        let want = base
            .and_then(|b| opaque_box(b, 8))
            .map(|b| b.map(f64::from));
        let got = opaque_box(&out, 128).map(|b| b.map(f64::from));
        let small = want.map_or(16.0, |w| w[2] * w[3] * 0.05);
        match got {
            Some(g) if g[2] * g[3] >= small => {
                if guide
                    .as_ref()
                    .is_some_and(|gd| same_as_guide(sheet, gd, c, sx, sy))
                {
                    problems.push("empty");
                    notes.push("nothing drawn (only the guide's faint piece)".into());
                } else if let Some(w) = want {
                    let rw = g[2] / w[2];
                    let rh = g[3] / w[3];
                    if !(0.6..=1.6).contains(&rw) || !(0.6..=1.6).contains(&rh) {
                        problems.push("size");
                        notes.push(format!("size {}×{} vs {}×{}", g[2], g[3], w[2], w[3]));
                    }
                    let dx = g[0] + g[2] / 2.0 - (w[0] + w[2] / 2.0);
                    let dy = g[1] + g[3] / 2.0 - (w[1] + w[3] / 2.0);
                    if hypot(dx, dy) > w[2].max(w[3]) * 0.35 {
                        problems.push("place");
                        notes.push(format!(
                            "off its place by {},{} px",
                            js_round(dx),
                            js_round(dy)
                        ));
                    }
                }
            }
            _ => {
                problems.push("empty");
                notes.push("nothing drawn".into());
            }
        }
        if touches {
            problems.push("edge");
            notes.push("runs off its cell (cut off)".into());
        }
        let mut drift = None;
        if let Some(card) = card
            && !problems.contains(&"empty")
        {
            let d = style::drift_of(card, &out, 1.0);
            if !d.ok {
                problems.push("style");
                notes.push(format!(
                    "style drift: colour ΔE {}, outline ×{}",
                    d.palette, d.outline
                ));
            }
            drift = Some(d);
        }
        checks.push(CellCheck {
            piece: c.piece.clone(),
            look: c.look.clone(),
            file: file.clone(),
            ok: problems.is_empty(),
            problems: problems.iter().map(|p| (*p).to_owned()).collect(),
            message: if problems.is_empty() {
                "ok".into()
            } else {
                notes.join("; ")
            },
            drift,
        });
        // Style drift is advice; a look that is missing, mis-sized, off its place or cut off is
        // not registered until it is redrawn.
        if problems.iter().any(|p| *p != "style") {
            continue;
        }
        files.push((file.clone(), out));
        if let Some((_, m)) = added.iter_mut().find(|(p, _)| *p == c.piece) {
            m.insert(c.look.clone(), json!(file));
        } else {
            let mut m = Map::new();
            m.insert(c.look.clone(), json!(file));
            added.push((c.piece.clone(), m));
        }
    }
    let mut next = body.clone();
    if let Some(list) = next.get_mut("pieces").and_then(Value::as_array_mut) {
        for p in list.iter_mut() {
            let Some(name) = text(p, "name").map(str::to_owned) else {
                continue;
            };
            let Some((_, m)) = added.iter().find(|(n, _)| *n == name) else {
                continue;
            };
            let Some(o) = p.as_object_mut() else {
                continue;
            };
            let looks = o
                .entry("looks")
                .or_insert_with(|| Value::Object(Map::new()));
            if !looks.is_object() {
                *looks = Value::Object(Map::new());
            }
            if let Some(l) = looks.as_object_mut() {
                for (k, v) in m {
                    l.insert(k.clone(), v.clone());
                }
            }
        }
    }
    Cut {
        files,
        body: next,
        checks,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A filled box with a dark outline `line` px thick.
    fn outlined(img: &mut Bitmap, b: [i64; 4], fill: [u8; 3], line: i64) {
        let [x, y, w, h] = b;
        for py in y.max(0)..(y + h).min(i64::from(img.height)) {
            for px in x.max(0)..(x + w).min(i64::from(img.width)) {
                let inside =
                    px >= x + line && px < x + w - line && py >= y + line && py < y + h - line;
                let [r, g, bl] = if inside { fill } else { [20, 15, 25] };
                let o = ((py * i64::from(img.width) + px) * 4) as usize;
                img.data[o..o + 4].copy_from_slice(&[r, g, bl, 255]);
            }
        }
    }

    fn flat(w: u32, h: u32, rgba: [u8; 4]) -> Bitmap {
        let mut img = Bitmap::blank(w, h);
        for o in img.data.chunks_exact_mut(4) {
            o.copy_from_slice(&rgba);
        }
        img
    }

    #[test]
    fn lays_out_a_family_and_cuts_a_drawn_sheet_back_into_looks_in_place() {
        let t = crate::anim::library()
            .templates
            .into_iter()
            .find(|t| t["id"] == "humanoid")
            .unwrap();
        let joints = super::super::fit::place_template(&t, [200.0, 380.0], 200.0);
        let at = joints.iter().find(|j| j["name"] == "hand.r").unwrap()["at"].clone();
        let (hx, hy) = (at[0].as_f64().unwrap(), at[1].as_f64().unwrap());
        let mut hand = Bitmap::blank(400, 400);
        outlined(
            &mut hand,
            [js_round(hx) as i64 - 8, js_round(hy) as i64 - 6, 16, 18],
            [240, 200, 170],
            2,
        );
        let body = json!({
            "template": "humanoid", "canvas": [400, 400], "joints": joints,
            "pieces": [{ "name": "hand_r", "image": "parts/hand_r.png", "joint": "hand.r" }],
        });
        let images: HashMap<String, Bitmap> =
            [("parts/hand_r.png".to_owned(), hand.clone())].into();
        let family: LookFamily = serde_json::from_value(
            t["lookSheets"]
                .as_array()
                .unwrap()
                .iter()
                .find(|f| f["name"] == "hands")
                .unwrap()
                .clone(),
        )
        .unwrap();
        let layout = layout(&body, &family, &images, false, &[]);
        assert_eq!(layout.cells.len(), family.looks.len());
        assert!(SHEET_SIZES.contains(&layout.size));
        assert!(layout.scale > 1.0);
        assert_eq!(
            i64::from(guide(&layout, &body, &images).width),
            layout.size[0]
        );

        // The art agent draws each look where the ghost is, on magenta, at half resolution.
        let mut half = flat(
            (layout.size[0] / 2) as u32,
            (layout.size[1] / 2) as u32,
            [255, 0, 255, 255],
        );
        let b = opaque_box(&hand, 8).unwrap().map(f64::from);
        for c in &layout.cells {
            let k = layout.scale / 2.0;
            outlined(
                &mut half,
                [
                    js_round((c.x as f64 + (b[0] - c.r#box[0] as f64) * layout.scale) / 2.0) as i64,
                    js_round((c.y as f64 + (b[1] - c.r#box[1] as f64) * layout.scale) / 2.0) as i64,
                    js_round(b[2] * k) as i64,
                    js_round(b[3] * k) as i64,
                ],
                [230, 190, 160],
                2,
            );
        }
        let card = style::style_of(&hand);
        let r = cut(&layout, &half, &body, &images, Some(&card));
        assert_eq!(r.files.len(), family.looks.len());
        for c in &r.checks {
            assert!(c.problems.iter().all(|p| p == "style"), "{c:?}");
        }
        let fist = &r
            .files
            .iter()
            .find(|f| f.0 == "parts/hand_r--fist.png")
            .unwrap()
            .1;
        let got = opaque_box(fist, 128).unwrap().map(f64::from);
        assert!(
            (got[0] - b[0]).abs() <= 3.0 && (got[1] - b[1]).abs() <= 3.0,
            "{got:?} {b:?}"
        );
        assert_eq!(
            r.body["pieces"][0]["looks"]["fist"],
            "parts/hand_r--fist.png"
        );

        // An empty cell is reported, not registered.
        let blank = flat(
            layout.size[0] as u32,
            layout.size[1] as u32,
            [255, 0, 255, 255],
        );
        let none = cut(&layout, &blank, &body, &images, None);
        assert_eq!(none.files.len(), 0);
        assert!(
            none.checks
                .iter()
                .all(|c| c.problems.contains(&"empty".to_owned()))
        );
    }
}
