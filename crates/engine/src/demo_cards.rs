//! Finding demo characters by text. Each local demo pack may hold a `card.json` (what it looks
//! like, its body, kind, skeleton parts and moves in plain words), written once by an agent that
//! looked at its picture. Agents search one combined list, `~/.mosim/demos/cards.jsonl` (one line
//! per character, so a matching line is the whole card), with their own text search, and confirm
//! their picks on one picture sheet.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use rayon::prelude::*;
use serde_json::Value;
use sha2::{Digest as _, Sha256};

use crate::demos;
use crate::error::{Error, Result};
use crate::rig::png::{self, Bitmap};

/// The combined list, in the local demos folder.
pub const CATALOG: &str = "cards.jsonl";
const CARD: &str = "card.json";
/// Picture sheets, beside the list (hidden, so it never reads as a game folder).
const SHEETS: &str = ".sheets";
const CELL: u32 = 200;
const GAP: u32 = 6;
const MAX_COLS: usize = 6;
pub const MAX_SHEET: usize = 24;
const SHEET_BG: [u8; 3] = [0x26, 0x26, 0x26];
const CELL_BG: [u8; 3] = [0x46, 0x46, 0x46];

/// The combined list and how many cards it holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Catalog {
    pub path: PathBuf,
    pub cards: usize,
    /// Demo packs without a card (not in the list).
    pub missing: usize,
}

/// Pack folders in the local demos folder: `<root>/<game>/<id>/` and `<root>/<id>/`.
fn packs(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let path = entry.path();
        if entry.file_name().to_string_lossy().starts_with('.') || !path.is_dir() {
            continue;
        }
        if path.join("demo.json").is_file() {
            out.push(path);
            continue;
        }
        for pack in std::fs::read_dir(&path).into_iter().flatten().flatten() {
            let p = pack.path();
            if p.join("demo.json").is_file() {
                out.push(p);
            }
        }
    }
    out.sort();
    out
}

fn modified(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// `~/.mosim/demos/cards.jsonl`, rebuilt first when a card is newer than it (or it's missing).
pub fn catalog() -> Result<Catalog> {
    let root = demos::local_root().ok_or_else(|| Error::NotFound("home folder".into()))?;
    catalog_in(&root)
}

fn catalog_in(root: &Path) -> Result<Catalog> {
    let packs = packs(root);
    let cards: Vec<(PathBuf, Option<SystemTime>)> = packs
        .par_iter()
        .map(|p| p.join(CARD))
        .filter(|c| c.is_file())
        .map(|c| {
            let t = modified(&c);
            (c, t)
        })
        .collect();
    let path = root.join(CATALOG);
    let newest = cards.iter().filter_map(|(_, t)| *t).max();
    let fresh = match (modified(&path), newest) {
        (Some(list), Some(card)) => list >= card,
        (Some(_), None) => true,
        (None, _) => false,
    };
    let count = if fresh {
        std::fs::read_to_string(&path)
            .map_err(|e| mosim_project::Error::io(&path, e))?
            .lines()
            .count()
    } else {
        write_catalog(root, &path, &cards)?
    };
    Ok(Catalog {
        path,
        cards: count,
        missing: packs.len().saturating_sub(cards.len()),
    })
}

fn write_catalog(
    root: &Path,
    path: &Path,
    cards: &[(PathBuf, Option<SystemTime>)],
) -> Result<usize> {
    let lines: Vec<String> = cards
        .par_iter()
        .filter_map(|(card, _)| {
            let text = std::fs::read_to_string(card).ok()?;
            let mut v: Value = match serde_json::from_str(&text) {
                Ok(v) => v,
                Err(e) => {
                    tracing::warn!(card = %card.display(), error = %e, "card.json is not valid");
                    return None;
                }
            };
            let pack = card.parent()?;
            let obj = v.as_object_mut()?;
            // The folder decides id and game, whatever the card says.
            let id = pack.file_name()?.to_string_lossy().into_owned();
            let game = pack
                .parent()
                .filter(|g| *g != root)
                .and_then(Path::file_name)
                .map(|g| g.to_string_lossy().into_owned())
                .unwrap_or_default();
            obj.insert("id".into(), Value::String(id));
            obj.insert("game".into(), Value::String(game));
            serde_json::to_string(&v).ok()
        })
        .collect();
    let mut body = lines.join("\n");
    body.push('\n');
    let tmp = path.with_extension("jsonl.tmp");
    std::fs::write(&tmp, body).map_err(|e| mosim_project::Error::io(&tmp, e))?;
    std::fs::rename(&tmp, path).map_err(|e| mosim_project::Error::io(path, e))?;
    Ok(lines.len())
}

/// One picture sheet of these demos' thumbnails, left to right then down, in the order given.
/// Returns the sheet's path and the ids it couldn't show.
pub fn sheet(ids: &[String]) -> Result<(PathBuf, Vec<String>)> {
    let root = demos::local_root().ok_or_else(|| Error::NotFound("home folder".into()))?;
    let thumbs: Vec<(String, Option<PathBuf>)> = ids
        .iter()
        .map(|id| (id.clone(), demos::dir(id).map(|d| d.join("thumb.png"))))
        .collect();
    sheet_in(&root, &thumbs)
}

fn sheet_in(root: &Path, thumbs: &[(String, Option<PathBuf>)]) -> Result<(PathBuf, Vec<String>)> {
    if thumbs.is_empty() {
        return Err(Error::Invalid("no demo ids".into()));
    }
    if thumbs.len() > MAX_SHEET {
        return Err(Error::Invalid(format!("at most {MAX_SHEET} ids per sheet")));
    }
    let pictures: Vec<Option<Bitmap>> = thumbs
        .par_iter()
        .map(|(_, p)| p.as_deref().and_then(|p| png::read(p).ok()))
        .collect();
    let missing: Vec<String> = thumbs
        .iter()
        .zip(&pictures)
        .filter(|(_, b)| b.is_none())
        .map(|((id, _), _)| id.clone())
        .collect();
    let cols = thumbs.len().min(MAX_COLS);
    let rows = thumbs.len().div_ceil(cols);
    let step = CELL + GAP;
    let width = u32::try_from(cols).unwrap_or(1) * step + GAP;
    let height = u32::try_from(rows).unwrap_or(1) * step + GAP;
    let mut out = Bitmap::blank(width, height);
    fill(&mut out, 0, 0, width, height, SHEET_BG);
    for (i, pic) in pictures.iter().enumerate() {
        let x = GAP + u32::try_from(i % cols).unwrap_or(0) * step;
        let y = GAP + u32::try_from(i / cols).unwrap_or(0) * step;
        fill(&mut out, x, y, CELL, CELL, CELL_BG);
        if let Some(pic) = pic {
            paste_fit(&mut out, pic, x, y, CELL);
        }
    }
    let mut hash = Sha256::new();
    for (id, _) in thumbs {
        hash.update(id.as_bytes());
        hash.update([0]);
    }
    let name: String = hash
        .finalize()
        .iter()
        .take(6)
        .fold(String::new(), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        });
    let path = root.join(SHEETS).join(format!("{name}.png"));
    png::write(&path, &out)?;
    Ok((path, missing))
}

fn fill(img: &mut Bitmap, left: u32, top: u32, width: u32, height: u32, rgb: [u8; 3]) {
    for row in top..(top + height).min(img.height) {
        for col in left..(left + width).min(img.width) {
            let at = (row as usize * img.width as usize + col as usize) * 4;
            img.data[at..at + 4].copy_from_slice(&[rgb[0], rgb[1], rgb[2], 255]);
        }
    }
}

/// Shrinks `pic` (box filter, aspect kept) into a `cell` square at `left, top`, alpha over
/// what's there.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn paste_fit(dst: &mut Bitmap, pic: &Bitmap, left: u32, top: u32, cell: u32) {
    if pic.is_empty() {
        return;
    }
    let scale = (f64::from(cell) / f64::from(pic.width.max(pic.height))).min(1.0);
    let fit_w = ((f64::from(pic.width) * scale).round() as u32).clamp(1, cell);
    let fit_h = ((f64::from(pic.height) * scale).round() as u32).clamp(1, cell);
    let off_x = left + (cell - fit_w) / 2;
    let off_y = top + (cell - fit_h) / 2;
    let span = |out: u32, size: u32| {
        let lo = (f64::from(out) / scale) as u32;
        let hi = ((f64::from(out + 1) / scale) as u32).clamp(lo + 1, size);
        lo..hi
    };
    for row in 0..fit_h {
        let (py, rows) = (off_y + row, span(row, pic.height));
        for col in 0..fit_w {
            let px = off_x + col;
            if px >= dst.width || py >= dst.height {
                continue;
            }
            // Premultiplied average, so clear pixels don't darken edges.
            let mut sum = [0f64; 4];
            let mut count = 0f64;
            for sy in rows.clone() {
                for sx in span(col, pic.width) {
                    let src = (sy as usize * pic.width as usize + sx as usize) * 4;
                    let alpha = f64::from(pic.data[src + 3]) / 255.0;
                    for (k, total) in sum.iter_mut().take(3).enumerate() {
                        *total += f64::from(pic.data[src + k]) * alpha;
                    }
                    sum[3] += alpha;
                    count += 1.0;
                }
            }
            if sum[3] <= 0.0 {
                continue;
            }
            let cover = sum[3] / count;
            let at = (py as usize * dst.width as usize + px as usize) * 4;
            for k in 0..3 {
                let under = f64::from(dst.data[at + k]);
                dst.data[at + k] = (sum[k] / sum[3] * cover + under * (1.0 - cover)).round() as u8;
            }
        }
    }
}
