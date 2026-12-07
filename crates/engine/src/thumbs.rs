//! UI gallery thumbnails (doc 08): real renders of every layout state on a device, captured from
//! the game's own `?mosim=layout` stage mode in headless Chrome, so a tile shows what the player
//! sees. Saved under `.mosim/local/cache/thumbs/<id>@<state>.<device>.png`; the daemon re-renders
//! the affected ones when a layout, states file, actor, scene or the kit changes. Actor tiles are
//! cropped to the actor and scene tiles to what the scene draws, so they fill the tile instead of
//! sitting small (or cut off) in a whole screen.

use std::collections::BTreeMap;
use std::path::PathBuf;

use mosim_index::Index;
use mosim_project::Project;
use mosim_project::devices::resolve_devices;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::rig::png::{self, Bitmap};
use crate::show::capture::{self, dev_server_up};

/// What the gallery knows about thumbnails.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ThumbsState {
    /// Whether the game's dev server answers (live renders need it).
    pub live: bool,
    /// A render is running.
    pub rendering: bool,
    /// `<id>@<state>.<device>` → last render time (ms), used to bust the image cache.
    pub shots: BTreeMap<String, f64>,
    /// Project-relative folder holding the PNGs.
    pub dir: String,
    /// The last render's problem, if any.
    pub error: Option<String>,
}

#[must_use]
pub fn dir(project: &Project) -> PathBuf {
    project.local_dir().join("cache").join("thumbs")
}

/// The key of one thumbnail.
#[must_use]
pub fn key(id: &str, state: &str, device: &str) -> String {
    format!("{id}@{state}.{device}")
}

/// Splits a key back into `(id, state, device)`.
#[must_use]
pub fn parse_key(key: &str) -> Option<(&str, &str, &str)> {
    let (rest, device) = key.rsplit_once('.')?;
    let (id, state) = rest.split_once('@')?;
    Some((id, state, device))
}

/// The state of an actor or scene tile (`actor~chest@cut.iphone-se`). Tiles named with an older
/// state (`@default`, `@stage`, `@fit`: drawn before they were cropped, or before actors were cut
/// out of the stage) are left out, so they're drawn again.
pub const STAGE_STATE: &str = "cut";

/// The files actor and scene tiles show, by tile id (`actor~chest`, `scene~forest`): the game's
/// own `<id>.actor.json` and `<id>.scene.ts` files, then the content folder's.
fn stage_files(project: &Project) -> BTreeMap<String, PathBuf> {
    let mut out = BTreeMap::new();
    for (id, path) in
        crate::content_files::list(project, mosim_project::content::ContentKind::Actor)
    {
        out.insert(format!("actor~{id}"), project.root().join(path));
    }
    let cfg = mosim_index::ScanConfig {
        content: project.config.content.clone(),
    };
    for path in mosim_index::scene_files(project.root(), &cfg) {
        if let Some(id) = mosim_index::scene_file_id(&path) {
            out.entry(format!("scene~{id}"))
                .or_insert_with(|| project.root().join(path));
        }
    }
    let scenes = project.content_dir().join("scenes");
    for entry in std::fs::read_dir(&scenes).into_iter().flatten().flatten() {
        if let Some(id) = entry
            .file_name()
            .to_str()
            .and_then(|n| n.strip_suffix(".scene.json"))
        {
            out.entry(format!("scene~{id}"))
                .or_insert_with(|| entry.path());
        }
    }
    out
}

fn modified_ms(path: &std::path::Path) -> Option<f64> {
    let at = std::fs::metadata(path).ok()?.modified().ok()?;
    let ms = at.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs_f64() * 1000.0;
    Some(ms.round())
}

/// The thumbnails on disk (no network check). Actor and scene tiles older than their file, or
/// from before they were cropped, are left out, so the browser asks for them again.
#[must_use]
pub fn shots(project: &Project) -> BTreeMap<String, f64> {
    let files = stage_files(project);
    std::fs::read_dir(dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.strip_suffix(".png")?.to_owned();
            let at = modified_ms(&e.path())?;
            if let Some((id, state, _)) = parse_key(&name)
                && let Some(file) = files.get(id)
            {
                let stale = state != STAGE_STATE || modified_ms(file).is_some_and(|f| f > at);
                if stale {
                    return None;
                }
            }
            Some((name, at))
        })
        .collect()
}

/// The current state (checks whether the dev server answers).
#[must_use]
pub fn state(project: &Project) -> ThumbsState {
    ThumbsState {
        live: dev_server_up(project),
        rendering: false,
        shots: shots(project),
        dir: project.relative(&dir(project)).unwrap_or_default(),
        error: None,
    }
}

/// Devices that already have thumbnails (what a background refresh re-renders).
#[must_use]
pub fn rendered_devices(project: &Project) -> Vec<String> {
    let mut out: Vec<String> = shots(project)
        .keys()
        .filter_map(|k| parse_key(k).map(|(_, _, d)| d.to_owned()))
        .collect();
    out.sort();
    out.dedup();
    out
}

/// An actor or scene thumbnail id: `actor~chest`, `scene~frost-1` (`~`, not `:`, so the file
/// name works on Windows). Returns the content ref.
#[must_use]
pub fn stage_ref(id: &str) -> Option<String> {
    let (kind, rest) = id.split_once('~')?;
    matches!(kind, "actor" | "scene").then(|| format!("{kind}:{rest}"))
}

/// Which layouts to render and their states: `layouts` (all layouts when empty), from the
/// index. Actor and scene ids (`actor~chest`) render their stage once, as `default`.
pub fn plan(index: &Index, layouts: &[String]) -> Result<Vec<(String, Vec<String>)>> {
    let mut out: Vec<(String, Vec<String>)> = layouts
        .iter()
        .filter(|id| stage_ref(id).is_some())
        .map(|id| (id.clone(), vec![STAGE_STATE.to_owned()]))
        .collect();
    if !layouts.is_empty() && out.len() == layouts.len() {
        return Ok(out);
    }
    for item in index.items(&["ui"])? {
        let id = item.item.id;
        if !layouts.is_empty() && !layouts.contains(&id) {
            continue;
        }
        let mut states = index.states(&id)?;
        if states.is_empty() {
            states.push("default".to_owned());
        }
        out.push((id, states));
    }
    Ok(out)
}

/// Renders every planned layout state on `devices` (the first project device when empty).
/// Thumbnails of states that no longer exist are removed. Runs without the index.
pub fn render(
    project: &Project,
    plan: &[(String, Vec<String>)],
    devices: &[String],
) -> Result<ThumbsState> {
    let device_ids = if devices.is_empty() {
        project.config.devices.iter().take(1).cloned().collect()
    } else {
        devices.to_vec()
    };
    // Tiles are small: a 2× render is sharp enough and far cheaper to draw, save and crop.
    let devices: Vec<_> = resolve_devices(&device_ids)
        .into_iter()
        .map(|mut d| {
            d.dpr = d.dpr.min(2.0);
            d
        })
        .collect();
    if devices.is_empty() {
        return Err(Error::Invalid("no devices to render on".to_owned()));
    }
    let out_dir = dir(project);
    let base = capture::game_base(project)?;
    // (name, ref, file, page or why it can't be staged)
    let mut items = Vec::new();
    for (id, states) in plan {
        // Drop thumbnails of states that are gone.
        for (k, _) in shots(project) {
            if let Some((kid, kstate, _)) = parse_key(&k) {
                if kid == id && !states.iter().any(|s| s == kstate) {
                    let _ = std::fs::remove_file(out_dir.join(format!("{k}.png")));
                }
            }
        }
        for state in states {
            for device in &devices {
                let r = stage_ref(id).unwrap_or_else(|| format!("ui:{id}@{state}"));
                let name = key(id, state, &device.id);
                let out = out_dir.join(format!("{name}.png"));
                let page = crate::show::stage_page(&base, &r, device, &out);
                items.push((name, r, out, page));
            }
        }
    }
    let pages: Vec<capture::Page> = items
        .iter()
        .filter_map(|(.., p)| p.as_ref().ok().cloned())
        .collect();
    let mut got = capture::run(&pages, SETTLED_PAGES)?.into_iter();
    let results: Vec<std::result::Result<(), String>> = items
        .iter()
        .map(|(.., p)| match p {
            Ok(_) => {
                let g = got.next().unwrap_or_default();
                if g.ok {
                    Ok(())
                } else {
                    Err(g.error.unwrap_or_else(|| "failed".to_owned()))
                }
            }
            Err(e) => Err(e.to_string()),
        })
        .collect();
    for ((_, r, out, _), result) in items.iter().zip(&results) {
        let crop = if r.starts_with("actor:") {
            Crop::Centre
        } else if r.starts_with("scene:") {
            Crop::All
        } else {
            continue;
        };
        if result.is_ok() {
            if let Err(err) = crop_file(out, crop) {
                tracing::warn!(file = %out.display(), %err, "could not crop a stage tile");
            }
        }
    }
    let failed: Vec<String> = items
        .iter()
        .zip(&results)
        .filter_map(|((name, ..), r)| r.as_ref().err().map(|e| format!("{name}: {e}")))
        .collect();
    let mut st = state(project);
    if !failed.is_empty() {
        st.error = Some(format!(
            "{} of {} renders failed ({})",
            failed.len(),
            items.len(),
            failed.first().cloned().unwrap_or_default()
        ));
    }
    Ok(st)
}

/// Tiles shot side by side.
const SETTLED_PAGES: usize = 4;

/// The stage's background (`StageScene` in the runtime).
const STAGE_BG: [u8; 3] = [0x1b, 0x1d, 0x24];

/// What a stage tile is cropped to.
#[derive(Clone, Copy)]
enum Crop {
    /// The thing nearest the centre (an actor; a game's corner overlay is left out), cut out of
    /// the stage so the tile shows the actor alone.
    Centre,
    /// The main group of what's drawn (a scene, wherever its pieces sit), so a game's own
    /// button far from it is left out.
    All,
}

fn crop_file(path: &std::path::Path, crop: Crop) -> Result<()> {
    let img = png::read(path)?;
    if let Some(cropped) = crop_to_ink(&img, crop) {
        png::write(path, &cropped)?;
    }
    Ok(())
}

/// The part of a stage render that's drawn on, with a margin: the rows and columns holding
/// something other than the stage background. `Crop::Centre` keeps the run nearest the centre
/// (where the stage puts an actor), so a game's own overlay in a corner is left out. `None` when
/// there's nothing to crop to, or the render isn't on the stage background.
fn crop_to_ink(img: &Bitmap, crop: Crop) -> Option<Bitmap> {
    let (w, h) = (img.width as usize, img.height as usize);
    if w == 0 || h == 0 {
        return None;
    }
    let ink = |x: usize, y: usize| {
        let i = (y * w + x) * 4;
        let px = &img.data[i..i + 3];
        img.data[i + 3] > 16 && px.iter().zip(STAGE_BG).any(|(a, b)| a.abs_diff(b) > 8)
    };
    let mut rows = vec![0usize; h];
    let mut cols = vec![0usize; w];
    for (y, row) in rows.iter_mut().enumerate() {
        for (x, col) in cols.iter_mut().enumerate() {
            if ink(x, y) {
                *row += 1;
                *col += 1;
            }
        }
    }
    let count: usize = rows.iter().sum();
    // Mostly not the stage background: the game drew a whole screen; leave it as it is.
    if count == 0 || count * 2 > w * h {
        return None;
    }
    let marks = |counts: &[usize]| counts.iter().map(|c| *c > 0).collect::<Vec<_>>();
    let ((y0, y1), (x0, x1)) = match crop {
        Crop::Centre => {
            let gap = (w.min(h) / 20).max(4);
            (
                run_near(&marks(&rows), h / 2, gap)?,
                run_near(&marks(&cols), w / 2, gap)?,
            )
        }
        Crop::All => {
            let gap = (w.max(h) / 5).max(4);
            let (y0, y1) = run_heaviest(&rows, gap)?;
            // Columns again, counting only the chosen rows.
            let cols: Vec<usize> = (0..w)
                .map(|x| (y0..=y1).filter(|&y| ink(x, y)).count())
                .collect();
            let (x0, x1) = run_heaviest(&cols, gap)?;
            // Only something small in a corner (the game's own button on an empty scene): leave
            // the whole screen rather than zoom in on it.
            let edge = |a: usize, b: usize, n: usize| a * 5 > n * 4 || b * 5 < n;
            if edge(x0, x1, w) && edge(y0, y1, h) {
                return None;
            }
            ((y0, y1), (x0, x1))
        }
    };
    // A square-ish margin around it, so small actors don't touch the tile's edges.
    let pad = ((x1 - x0).max(y1 - y0) / 8).max(8);
    let (x0, x1) = (x0.saturating_sub(pad), (x1 + pad).min(w - 1));
    let (y0, y1) = (y0.saturating_sub(pad), (y1 + pad).min(h - 1));
    let (cw, ch) = (x1 - x0 + 1, y1 - y0 + 1);
    let mut out = Bitmap::blank(u32::try_from(cw).ok()?, u32::try_from(ch).ok()?);
    for y in 0..ch {
        let from = ((y0 + y) * w + x0) * 4;
        out.data[y * cw * 4..(y + 1) * cw * 4].copy_from_slice(&img.data[from..from + cw * 4]);
        // An actor alone, without the stage behind it.
        if matches!(crop, Crop::Centre) {
            for x in 0..cw {
                if !ink(x0 + x, y0 + y) {
                    out.data[(y * cw + x) * 4 + 3] = 0;
                }
            }
        }
    }
    Some(out)
}

/// The run of non-zero `counts` (gaps up to `gap` bridged) with the largest total.
fn run_heaviest(counts: &[usize], gap: usize) -> Option<(usize, usize)> {
    let mut runs: Vec<(usize, usize, usize)> = Vec::new();
    for (i, &c) in counts.iter().enumerate().filter(|(_, c)| **c > 0) {
        match runs.last_mut() {
            Some((_, end, sum)) if i - *end <= gap => {
                *end = i;
                *sum += c;
            }
            _ => runs.push((i, i, c)),
        }
    }
    runs.into_iter().max_by_key(|r| r.2).map(|(a, b, _)| (a, b))
}

/// The run of `true` (gaps up to `gap` bridged) that holds `centre`, else the one nearest it.
fn run_near(marks: &[bool], centre: usize, gap: usize) -> Option<(usize, usize)> {
    let mut runs: Vec<(usize, usize)> = Vec::new();
    for (i, _) in marks.iter().enumerate().filter(|(_, m)| **m) {
        match runs.last_mut() {
            Some((_, end)) if i - *end <= gap => *end = i,
            _ => runs.push((i, i)),
        }
    }
    runs.into_iter().min_by_key(|&(a, b)| {
        if (a..=b).contains(&centre) {
            0
        } else {
            a.abs_diff(centre).min(b.abs_diff(centre))
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stage(w: u32, h: u32) -> Bitmap {
        let mut img = Bitmap::blank(w, h);
        for px in img.data.chunks_mut(4) {
            px.copy_from_slice(&[STAGE_BG[0], STAGE_BG[1], STAGE_BG[2], 255]);
        }
        img
    }

    fn paint(img: &mut Bitmap, x: std::ops::Range<u32>, y: std::ops::Range<u32>) {
        for yy in y {
            for xx in x.clone() {
                let i = ((yy * img.width + xx) * 4) as usize;
                img.data[i..i + 4].copy_from_slice(&[230, 190, 90, 255]);
            }
        }
    }

    #[test]
    fn scene_tiles_crop_to_everything_drawn() {
        let mut img = stage(300, 500);
        // Pieces near the top, far from the centre.
        paint(&mut img, 40..100, 60..90);
        paint(&mut img, 180..260, 80..120);
        // The game's own button in a corner.
        paint(&mut img, 260..290, 470..495);
        let out = crop_to_ink(&img, Crop::All).unwrap();
        // 220 x 60 drawn, plus a 27 px margin (1/8 of 220) each side.
        assert_eq!((out.width, out.height), (274, 114));
        // Only the corner button: left as it is.
        let mut empty = stage(300, 500);
        paint(&mut empty, 260..290, 470..495);
        assert!(crop_to_ink(&empty, Crop::All).is_none());
    }
}
