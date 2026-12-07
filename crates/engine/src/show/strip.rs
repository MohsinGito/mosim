//! A strip: frames in a row, each with its time printed under it. With a second row (a reference
//! clip), that row goes on top and the frames line up by column.
// Pixel math on pictures a few thousand pixels wide at most.
#![allow(
    clippy::cast_possible_truncation,
    clippy::many_single_char_names,
    clippy::needless_range_loop
)]

use std::path::Path;

use crate::error::Result;
use crate::rig::png::{self, Bitmap};

/// The height each frame is drawn at in the strip (the single frames keep their full size).
const CELL_H: u32 = 320;
const GAP: u32 = 8;
const LABEL_H: u32 = 26;
const BG: [u8; 4] = [24, 25, 30, 255];
const INK: [u8; 4] = [225, 228, 235, 255];

/// Lays `rows` of frames (each a list of PNG files and their times, in seconds) out as one PNG.
pub fn write(rows: &[Vec<(&Path, f64)>], out: &Path) -> Result<()> {
    let mut loaded = Vec::new();
    for row in rows {
        let mut cells = Vec::new();
        for (file, t) in row {
            cells.push((scale_to_height(&png::read(file)?, CELL_H), *t));
        }
        loaded.push(cells);
    }
    let cols = loaded.iter().map(Vec::len).max().unwrap_or(0) as u32;
    let cell_w = loaded
        .iter()
        .flatten()
        .map(|(b, _)| b.width)
        .max()
        .unwrap_or(1);
    let rows_n = loaded.len() as u32;
    let width = GAP + cols * (cell_w + GAP);
    let height = GAP + rows_n * (CELL_H + LABEL_H + GAP);
    let mut sheet = Bitmap::blank(width, height);
    for px in sheet.data.chunks_exact_mut(4) {
        px.copy_from_slice(&BG);
    }
    for (r, row) in loaded.iter().enumerate() {
        let y = GAP + r as u32 * (CELL_H + LABEL_H + GAP);
        for (c, (img, t)) in row.iter().enumerate() {
            let x = GAP + c as u32 * (cell_w + GAP) + (cell_w - img.width) / 2;
            blit(&mut sheet, img, x, y);
            let label = format!("{t:.2} s");
            let text_w = text_width(&label);
            let tx = GAP + c as u32 * (cell_w + GAP) + cell_w.saturating_sub(text_w) / 2;
            text(&mut sheet, &label, tx, y + CELL_H + 6);
        }
    }
    png::write(out, &sheet)?;
    Ok(())
}

fn scale_to_height(img: &Bitmap, h: u32) -> Bitmap {
    if img.height == 0 {
        return Bitmap::blank(1, h);
    }
    let w = ((u64::from(img.width) * u64::from(h)) / u64::from(img.height)).max(1) as u32;
    let mut out = Bitmap::blank(w, h);
    // Box filter: each output pixel averages the source pixels it covers.
    for oy in 0..h {
        let sy0 = (u64::from(oy) * u64::from(img.height) / u64::from(h)) as u32;
        let sy1 = ((u64::from(oy + 1) * u64::from(img.height) / u64::from(h)) as u32).max(sy0 + 1);
        for ox in 0..w {
            let sx0 = (u64::from(ox) * u64::from(img.width) / u64::from(w)) as u32;
            let sx1 =
                ((u64::from(ox + 1) * u64::from(img.width) / u64::from(w)) as u32).max(sx0 + 1);
            let mut acc = [0u32; 4];
            let mut n = 0u32;
            for sy in sy0..sy1.min(img.height) {
                for sx in sx0..sx1.min(img.width) {
                    let i = (sy as usize * img.width as usize + sx as usize) * 4;
                    for k in 0..4 {
                        acc[k] += u32::from(img.data[i + k]);
                    }
                    n += 1;
                }
            }
            let o = (oy as usize * w as usize + ox as usize) * 4;
            for k in 0..4 {
                out.data[o + k] = (acc[k] / n.max(1)) as u8;
            }
        }
    }
    out
}

fn blit(dst: &mut Bitmap, src: &Bitmap, x: u32, y: u32) {
    for sy in 0..src.height {
        let dy = y + sy;
        if dy >= dst.height {
            break;
        }
        for sx in 0..src.width {
            let dx = x + sx;
            if dx >= dst.width {
                break;
            }
            let s = (sy as usize * src.width as usize + sx as usize) * 4;
            let d = (dy as usize * dst.width as usize + dx as usize) * 4;
            let a = u32::from(src.data[s + 3]);
            for k in 0..3 {
                let v = u32::from(src.data[s + k]) * a + u32::from(dst.data[d + k]) * (255 - a);
                dst.data[d + k] = (v / 255) as u8;
            }
            dst.data[d + 3] = 255;
        }
    }
}

/// A 3×5 font for times: digits, `.`, `s`, `-` and space. Each row is 3 bits, left bit first.
fn glyph(c: char) -> [u8; 5] {
    match c {
        '0' => [7, 5, 5, 5, 7],
        '1' => [2, 6, 2, 2, 7],
        '2' => [7, 1, 7, 4, 7],
        '3' => [7, 1, 3, 1, 7],
        '4' => [5, 5, 7, 1, 1],
        '5' => [7, 4, 7, 1, 7],
        '6' => [7, 4, 7, 5, 7],
        '7' => [7, 1, 2, 2, 2],
        '8' => [7, 5, 7, 5, 7],
        '9' => [7, 5, 7, 1, 7],
        '.' => [0, 0, 0, 0, 2],
        's' => [0, 3, 4, 1, 6],
        '-' => [0, 0, 7, 0, 0],
        _ => [0; 5],
    }
}

const PX: u32 = 3;

fn text_width(s: &str) -> u32 {
    s.chars().count() as u32 * 4 * PX
}

fn text(img: &mut Bitmap, s: &str, x: u32, y: u32) {
    for (i, c) in s.chars().enumerate() {
        let gx = x + i as u32 * 4 * PX;
        for (row, bits) in glyph(c).iter().enumerate() {
            for col in 0..3u32 {
                if bits & (4 >> col) == 0 {
                    continue;
                }
                for dy in 0..PX {
                    for dx in 0..PX {
                        let px = gx + col * PX + dx;
                        let py = y + row as u32 * PX + dy;
                        if px < img.width && py < img.height {
                            let i = (py as usize * img.width as usize + px as usize) * 4;
                            img.data[i..i + 4].copy_from_slice(&INK);
                        }
                    }
                }
            }
        }
    }
}
