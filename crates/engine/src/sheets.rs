//! Sprite sheets: the game's art sits as loose PNGs by kind in its images folder
//! (`project.json` `assets.images`, `ui/gem.png`), and is packed into sheets the game loads
//! (`assets.sheets`). The loose files are the source: agents add and change them, `pack` rebuilds
//! the sheets they belong to. The game draws sheet frames, so a build ships the sheets alone.
//!
//! - Which folders make which sheet: `<images>/sheets.json` when there is one
//!   (`{ "padding": 2, "max": 2048, "sheets": [{ "name": "ui", "dirs": ["ui"], "trim": false }] }`),
//!   otherwise one sheet per top-level folder. Files outside those folders stay loose.
//! - Each sheet is a Phaser multi-atlas: `<name>.json` with one or more pages (`<name>.webp`,
//!   `<name>-2.webp`, …; `"format": "png"` in the manifest for lossless pages), so the game loads it with one key whatever its size. A frame's name is
//!   its path under the images folder without `.png` (`ui/gem`).
//! - `.mosim/content/sheets.json` says which image is in which sheet, so Mosim's runtime draws
//!   layouts and actors from the sheet, and keeps a hash of each sheet's sources so a stale sheet
//!   is found without packing.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss
)]

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use ts_rs::TS;

use crate::checks::{Issue, Severity};
use crate::error::{Error, Result};
use crate::rig::atlas::{self, Packing};
use crate::rig::geom;
use crate::rig::png::{self, Bitmap};

/// The manifest's file name, inside the images folder.
pub const MANIFEST: &str = "sheets.json";
/// The index's file name, inside the content folder.
pub const INDEX: &str = "sheets.json";
/// The sheets folder when `project.json` names none: beside the images folder.
const DEFAULT_SHEETS: &str = "SpriteSheets";
const DEFAULT_PADDING: u32 = 2;
/// Every WebGL phone takes 2048; 4096 is where older ones stop.
const DEFAULT_MAX: u32 = 2048;
/// WebP quality: close to the PNG by eye at a fraction of its bytes.
const DEFAULT_QUALITY: u32 = 90;

/// `<images>/sheets.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    #[serde(default)]
    pub padding: Option<u32>,
    /// Largest page side.
    #[serde(default)]
    pub max: Option<u32>,
    /// Page format: `webp` (default: small and fast to load) or `png` (lossless).
    #[serde(default)]
    pub format: Option<PageFormat>,
    /// WebP quality, 1–100 (default 90).
    #[serde(default)]
    pub quality: Option<u32>,
    #[serde(default)]
    pub sheets: Vec<SheetSpec>,
}

/// How sheet pages are saved.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PageFormat {
    #[default]
    Webp,
    Png,
}

impl PageFormat {
    fn ext(self) -> &'static str {
        match self {
            Self::Webp => "webp",
            Self::Png => "png",
        }
    }
}

/// One sheet: the folders (under the images folder) it packs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SheetSpec {
    pub name: String,
    pub dirs: Vec<String>,
    /// Pack opaque boxes only (the frame keeps its size). Off keeps each canvas, which 9-slices
    /// and art placed by its canvas need.
    #[serde(default)]
    pub trim: bool,
}

/// One sheet's plan: its options and source files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetPlan {
    pub name: String,
    pub trim: bool,
    /// Paths under the images folder (`ui/gem.png`), sorted.
    pub files: Vec<String>,
}

/// What `pack` would do: the sheets, and the PNGs no sheet takes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub images: PathBuf,
    pub sheets_dir: PathBuf,
    pub padding: u32,
    pub max: u32,
    pub format: PageFormat,
    pub quality: u32,
    pub sheets: Vec<SheetPlan>,
    /// PNGs in no sheet's folders (they load as files).
    pub loose: Vec<String>,
}

/// `.mosim/content/sheets.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Index {
    /// The sheets folder, relative to the project root.
    pub folder: String,
    pub sheets: BTreeMap<String, IndexSheet>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexSheet {
    /// Page files, in the sheets folder.
    pub pages: Vec<String>,
    /// Sources and options it was packed from; a different hash is a stale sheet.
    pub hash: String,
    /// Images it holds, as content refers to them (`ui/gem.png`).
    pub frames: Vec<String>,
}

/// One sheet after `pack` or in `status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SheetState {
    pub name: String,
    pub frames: usize,
    /// `[w, h]` of each page.
    pub pages: Vec<[u32; 2]>,
    /// Percent of the page area the frames cover.
    pub fill: u32,
    /// Its PNGs changed since it was packed (or it was never packed).
    pub stale: bool,
    /// Packed by this call.
    pub packed: bool,
    /// PNGs too big for a page: they stay loose files.
    pub too_big: Vec<String>,
}

/// A packed sheet as the Art tab shows it, under the kind of picture it holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct SheetView {
    pub name: String,
    /// Project-relative page files.
    pub pages: Vec<String>,
    /// Images it holds, as content refers to them (`ui/gem.png`).
    pub frames: Vec<String>,
    /// Its PNGs changed since it was packed.
    pub stale: bool,
}

/// Every packed sheet with its pages and frames (empty when the project has no images folder).
#[must_use]
pub fn views(project: &Project) -> Vec<SheetView> {
    let Ok((plan, states)) = status(project) else {
        return Vec::new();
    };
    let index = read_index(project);
    states
        .into_iter()
        .filter_map(|s| {
            let packed = index.sheets.get(&s.name)?;
            Some(SheetView {
                pages: packed
                    .pages
                    .iter()
                    .filter_map(|f| project.relative(&plan.sheets_dir.join(f)))
                    .collect(),
                frames: packed.frames.clone(),
                stale: s.stale,
                name: s.name,
            })
        })
        .collect()
}

/// The images folder (`assets.images`), if the project names one.
#[must_use]
pub fn images_dir(project: &Project) -> Option<PathBuf> {
    let dir = project.config.assets.images.as_deref()?.trim_matches('/');
    (!dir.is_empty()).then(|| project.root().join(dir))
}

/// The sheets folder: `assets.sheets`, else `SpriteSheets` beside the images folder.
#[must_use]
pub fn sheets_dir(project: &Project) -> Option<PathBuf> {
    if let Some(dir) = project.config.assets.sheets.as_deref() {
        let dir = dir.trim_matches('/');
        if !dir.is_empty() {
            return Some(project.root().join(dir));
        }
    }
    let images = images_dir(project)?;
    Some(images.parent().unwrap_or(&images).join(DEFAULT_SHEETS))
}

/// Every PNG under `dir` (skipping hidden folders and `skip`), as `/` paths relative to `base`.
fn pngs(dir: &Path, base: &Path, skip: &Path, out: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let path = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || path == skip {
            continue;
        }
        if path.is_dir() {
            pngs(&path, base, skip, out);
        } else if name.to_ascii_lowercase().ends_with(".png")
            && let Some(rel) = fsutil::relative_slash(base, &path)
        {
            out.push(rel);
        }
    }
}

/// The manifest in the images folder, if there is one.
pub fn manifest(project: &Project) -> Result<Option<Manifest>> {
    let Some(images) = images_dir(project) else {
        return Ok(None);
    };
    let path = images.join(MANIFEST);
    if !path.is_file() {
        return Ok(None);
    }
    fsutil::read_json(&path).map(Some).map_err(Error::from)
}

/// Which files go in which sheet.
pub fn plan(project: &Project) -> Result<Plan> {
    let images = images_dir(project).ok_or_else(|| {
        Error::Invalid(
            "no images folder: set `assets.images` in .mosim/project.json (public/assets/PNG)"
                .into(),
        )
    })?;
    let sheets_dir = sheets_dir(project).unwrap_or_else(|| images.join(DEFAULT_SHEETS));
    let manifest = manifest(project)?.unwrap_or_default();
    let mut all = Vec::new();
    pngs(&images, &images, &sheets_dir, &mut all);
    all.sort();
    let specs = if manifest.sheets.is_empty() {
        let mut dirs: Vec<String> = all
            .iter()
            .filter_map(|f| f.split_once('/').map(|(d, _)| d.to_owned()))
            .collect();
        dirs.dedup();
        dirs.into_iter()
            .map(|d| SheetSpec {
                name: d.clone(),
                dirs: vec![d],
                trim: false,
            })
            .collect()
    } else {
        manifest.sheets
    };
    let mut taken = vec![false; all.len()];
    let mut sheets = Vec::new();
    for spec in specs {
        if !valid_name(&spec.name) {
            return Err(Error::Invalid(format!(
                "sheet name {:?}: use lowercase letters, digits, - and _",
                spec.name
            )));
        }
        let mut files = Vec::new();
        for (i, f) in all.iter().enumerate() {
            let inside = spec.dirs.iter().any(|d| {
                let d = d.trim_matches('/');
                d.is_empty() || f.strip_prefix(d).is_some_and(|r| r.starts_with('/'))
            });
            if inside && !taken[i] {
                taken[i] = true;
                files.push(f.clone());
            }
        }
        if !files.is_empty() {
            sheets.push(SheetPlan {
                name: spec.name,
                trim: spec.trim,
                files,
            });
        }
    }
    let loose = all
        .into_iter()
        .zip(taken)
        .filter(|(_, t)| !t)
        .map(|(f, _)| f)
        .collect();
    Ok(Plan {
        images,
        sheets_dir,
        padding: manifest.padding.unwrap_or(DEFAULT_PADDING),
        max: manifest.max.unwrap_or(DEFAULT_MAX).clamp(256, 8192),
        format: manifest.format.unwrap_or_default(),
        quality: manifest.quality.unwrap_or(DEFAULT_QUALITY).clamp(1, 100),
        sheets,
        loose,
    })
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

/// A sheet's hash: its options and every source's path and bytes.
/// A sheet's hash with the stamp of the PNGs it was worked out from.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Known {
    stamp: String,
    hash: String,
}

/// Sheet hashes already worked out, by project root and sheet name. Saved under
/// `.mosim/local/cache/`, so opening a project whose PNGs did not change reads none of them.
static HASHES: LazyLock<Mutex<HashMap<PathBuf, BTreeMap<String, Known>>>> =
    LazyLock::new(Mutex::default);

fn hash_cache_file(project: &Project) -> PathBuf {
    project.local_dir().join("cache").join("sheet-hashes.json")
}

/// The sheet's hash, reusing the last one while none of its PNGs changed.
fn hash(project: &Project, plan: &Plan, sheet: &SheetPlan) -> Result<String> {
    let Some(stamp) = stamp(plan, sheet) else {
        return hash_files(plan, sheet);
    };
    let mut cache = HASHES.lock().unwrap_or_else(PoisonError::into_inner);
    let known = cache
        .entry(project.root().to_path_buf())
        .or_insert_with(|| fsutil::read_json(&hash_cache_file(project)).unwrap_or_default());
    if let Some(k) = known.get(&sheet.name)
        && k.stamp == stamp
    {
        return Ok(k.hash.clone());
    }
    let hash = hash_files(plan, sheet)?;
    known.insert(
        sheet.name.clone(),
        Known {
            stamp,
            hash: hash.clone(),
        },
    );
    if let Err(err) = fsutil::write_json(&hash_cache_file(project), &*known) {
        tracing::debug!(%err, "could not save sheet hashes");
    }
    Ok(hash)
}

/// What the hash depends on, cheaply: the settings and each PNG's name, size and change time.
/// `None` when a file can't be stat'ed (then the files are hashed as usual).
fn stamp(plan: &Plan, sheet: &SheetPlan) -> Option<String> {
    let mut s = format!(
        "{} {} {} {} {} {} {}\n",
        plan.images.display(),
        sheet.name,
        plan.padding,
        plan.max,
        sheet.trim,
        plan.format.ext(),
        plan.quality
    );
    for f in &sheet.files {
        let meta = std::fs::metadata(plan.images.join(f)).ok()?;
        let changed = meta
            .modified()
            .ok()?
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?;
        let _ = writeln!(s, "{f}\0{}\0{}", meta.len(), changed.as_nanos());
    }
    let digest = Sha256::digest(s.as_bytes());
    Some(digest.iter().fold(String::new(), |mut out, b| {
        let _ = write!(out, "{b:02x}");
        out
    }))
}

fn hash_files(plan: &Plan, sheet: &SheetPlan) -> Result<String> {
    let mut h = Sha256::new();
    h.update(format!(
        "v2 {} {} {} {} {}\n",
        plan.padding,
        plan.max,
        sheet.trim,
        plan.format.ext(),
        plan.quality
    ));
    for f in &sheet.files {
        let path = plan.images.join(f);
        let bytes = std::fs::read(&path).map_err(|e| mosim_project::Error::io(&path, e))?;
        h.update(f.as_bytes());
        h.update([0]);
        h.update((bytes.len() as u64).to_le_bytes());
        h.update(&bytes);
    }
    let digest = h.finalize();
    Ok(digest.iter().take(8).fold(String::new(), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    }))
}

/// The index as written, or empty.
#[must_use]
pub fn read_index(project: &Project) -> Index {
    fsutil::read_json(&project.content_dir().join(INDEX)).unwrap_or_default()
}

/// Each planned sheet against what was packed: frames, pages, fill and whether it is stale.
pub fn status(project: &Project) -> Result<(Plan, Vec<SheetState>)> {
    let plan = plan(project)?;
    let index = read_index(project);
    let mut out = Vec::new();
    for sheet in &plan.sheets {
        let packed = index.sheets.get(&sheet.name);
        let stale = match packed {
            Some(p) => {
                p.hash != hash(project, &plan, sheet)?
                    || p.pages.iter().any(|f| !plan.sheets_dir.join(f).is_file())
            }
            None => true,
        };
        let pages = if packed.is_some() {
            page_sizes(&plan.sheets_dir, &sheet.name)
        } else {
            Vec::new()
        };
        out.push(SheetState {
            name: sheet.name.clone(),
            frames: packed.map_or(0, |p| p.frames.len()),
            fill: fill_of(&plan.sheets_dir, &sheet.name, &pages),
            pages,
            stale,
            packed: false,
            too_big: Vec::new(),
        });
    }
    Ok((plan, out))
}

/// Sheets whose PNGs changed since they were packed, or that were never packed (empty when the
/// project has no images folder).
#[must_use]
pub fn stale(project: &Project) -> Vec<String> {
    if images_dir(project).is_none_or(|d| !d.is_dir()) {
        return Vec::new();
    }
    status(project)
        .map(|(_, s)| s.into_iter().filter(|s| s.stale).map(|s| s.name).collect())
        .unwrap_or_default()
}

/// The refs check's word on sheets: one warning per sheet out of date with its PNGs.
#[must_use]
pub fn findings(project: &Project) -> Vec<Issue> {
    stale(project)
        .into_iter()
        .map(|name| Issue {
            severity: Severity::Warning,
            code: "sheet.stale".into(),
            message: format!(
                "sprite sheet {name} is out of date with its PNGs: run `mosim art pack`"
            ),
            path: project.relative(&project.content_dir().join(INDEX)),
            r#ref: Some(format!("sheet:{name}")),
            ..Issue::default()
        })
        .collect()
}

/// Each page's size, from the sheet's JSON.
fn page_sizes(dir: &Path, name: &str) -> Vec<[u32; 2]> {
    let Ok(v) = fsutil::read_json::<Value>(&dir.join(format!("{name}.json"))) else {
        return Vec::new();
    };
    v["textures"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| {
            let side = |k: &str| t["size"][k].as_u64().and_then(|n| u32::try_from(n).ok());
            [side("w").unwrap_or(0), side("h").unwrap_or(0)]
        })
        .collect()
}

/// Percent of the pages' area the frames cover, from the sheet's JSON.
fn fill_of(dir: &Path, name: &str, pages: &[[u32; 2]]) -> u32 {
    let area: u64 = pages
        .iter()
        .map(|[w, h]| u64::from(*w) * u64::from(*h))
        .sum();
    let Ok(v) = fsutil::read_json::<Value>(&dir.join(format!("{name}.json"))) else {
        return 0;
    };
    let used: u64 = v["textures"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|t| t["frames"].as_array().into_iter().flatten())
        .map(|f| f["frame"]["w"].as_u64().unwrap_or(0) * f["frame"]["h"].as_u64().unwrap_or(0))
        .sum();
    percent(used, area)
}

fn percent(part: u64, whole: u64) -> u32 {
    part.saturating_mul(100).checked_div(whole).unwrap_or(0) as u32
}

/// Packs the sheets (or only `only`), skipping ones whose PNGs haven't changed unless `force`.
/// Writes each sheet's pages and JSON, removes pages of sheets that are gone, and updates the
/// index.
pub fn pack(project: &Project, only: Option<&str>, force: bool) -> Result<(Plan, Vec<SheetState>)> {
    let plan = plan(project)?;
    if let Some(name) = only
        && !plan.sheets.iter().any(|s| s.name == name)
    {
        return Err(Error::NotFound(format!(
            "sheet {name} (sheets: {})",
            plan.sheets
                .iter()
                .map(|s| s.name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        )));
    }
    let old = read_index(project);
    let mut index = Index {
        folder: project.relative(&plan.sheets_dir).unwrap_or_default(),
        sheets: BTreeMap::new(),
    };
    let mut out = Vec::new();
    for sheet in &plan.sheets {
        let hash = hash(project, &plan, sheet)?;
        let prev = old.sheets.get(&sheet.name);
        let fresh = prev.is_some_and(|p| {
            p.hash == hash && p.pages.iter().all(|f| plan.sheets_dir.join(f).is_file())
        });
        let skip = only.is_some_and(|n| n != sheet.name) || (fresh && !force);
        if let (true, Some(p)) = (skip, prev) {
            index.sheets.insert(sheet.name.clone(), p.clone());
            let pages = page_sizes(&plan.sheets_dir, &sheet.name);
            out.push(SheetState {
                name: sheet.name.clone(),
                frames: p.frames.len(),
                fill: fill_of(&plan.sheets_dir, &sheet.name, &pages),
                pages,
                stale: !fresh,
                packed: false,
                too_big: Vec::new(),
            });
            continue;
        }
        let (entry, state) = pack_sheet(&plan, sheet, hash)?;
        if let Some(p) = prev {
            remove_pages(&plan.sheets_dir, p, &entry.pages);
        }
        index.sheets.insert(sheet.name.clone(), entry);
        out.push(state);
    }
    // Sheets that are no longer planned (their folder emptied or renamed).
    for (name, p) in &old.sheets {
        if !index.sheets.contains_key(name) {
            remove_pages(&plan.sheets_dir, p, &[]);
            let _ = std::fs::remove_file(plan.sheets_dir.join(format!("{name}.json")));
        }
    }
    let path = project.content_dir().join(INDEX);
    if index.sheets.is_empty() {
        let _ = std::fs::remove_file(&path);
    } else if old != index {
        fsutil::write_json(&path, &index)?;
    }
    Ok((plan, out))
}

fn remove_pages(dir: &Path, old: &IndexSheet, keep: &[String]) {
    for f in &old.pages {
        if !keep.contains(f) {
            let _ = std::fs::remove_file(dir.join(f));
        }
    }
}

/// Packs one sheet onto as many pages as it needs.
#[allow(clippy::too_many_lines)]
fn pack_sheet(plan: &Plan, sheet: &SheetPlan, hash: String) -> Result<(IndexSheet, SheetState)> {
    let options = atlas::Options {
        packing: Packing::MaxRects,
        padding: plan.padding,
        edge_padding: true,
        max_width: plan.max,
        max_height: plan.max,
        min_width: 64,
        min_height: 64,
        pot: true,
        square: false,
        rotation: false,
        premultiply: false,
        trim: sheet.trim,
    };
    let room = plan.max.saturating_sub(plan.padding * 2);
    let mut images = Vec::new();
    let mut too_big = Vec::new();
    for f in &sheet.files {
        let img = png::read(&plan.images.join(f))?;
        if img.width > room || img.height > room {
            too_big.push(f.clone());
        } else {
            images.push((f.clone(), img));
        }
    }
    let mut pages = Vec::new();
    let mut rest = &images[..];
    while !rest.is_empty() {
        // The longest run that fits one page.
        if let Some(all) = atlas::pack(rest, &options) {
            pages.push(all);
            break;
        }
        let (mut lo, mut hi) = (1, rest.len() - 1);
        let mut best = atlas::pack(&rest[..1], &options)
            .ok_or_else(|| Error::Invalid(format!("{} doesn't fit a page", rest[0].0)))?;
        while lo < hi {
            let mid = (lo + hi).div_ceil(2);
            if let Some(p) = atlas::pack(&rest[..mid], &options) {
                (lo, best) = (mid, p);
            } else {
                hi = mid - 1;
            }
        }
        pages.push(best);
        rest = &rest[lo..];
    }
    std::fs::create_dir_all(&plan.sheets_dir)
        .map_err(|e| mosim_project::Error::io(&plan.sheets_dir, e))?;
    let mut textures = Vec::new();
    let mut files = Vec::new();
    let mut frames = Vec::new();
    let mut sizes = Vec::new();
    let mut used = 0u64;
    for (i, page) in pages.iter().enumerate() {
        let file = if i == 0 {
            format!("{}.{}", sheet.name, plan.format.ext())
        } else {
            format!("{}-{}.{}", sheet.name, i + 1, plan.format.ext())
        };
        // Clear pixels carry no colour, which packs smaller.
        let mut page_img = page.page.clone();
        for p in page_img.data.chunks_exact_mut(4) {
            if p[3] == 0 {
                p[..3].fill(0);
            }
        }
        write_page(&plan.sheets_dir.join(&file), &page_img, plan)?;
        let list: Vec<Value> = page
            .regions
            .iter()
            .map(|(name, r)| {
                used += u64::from(r.w) * u64::from(r.h);
                frames.push(name.clone());
                let top = i64::from(r.orig_h) - r.off_y - i64::from(r.h);
                json!({
                    "filename": frame_name(name),
                    "rotated": false,
                    "trimmed": r.w != r.orig_w || r.h != r.orig_h,
                    "frame": { "x": r.x, "y": r.y, "w": r.w, "h": r.h },
                    "spriteSourceSize": { "x": r.off_x, "y": top, "w": r.w, "h": r.h },
                    "sourceSize": { "w": r.orig_w, "h": r.orig_h },
                })
            })
            .collect();
        textures.push(json!({
            "image": file,
            "format": "RGBA8888",
            "size": { "w": page.page.width, "h": page.page.height },
            "scale": 1,
            "frames": list,
        }));
        sizes.push([page.page.width, page.page.height]);
        files.push(file);
    }
    let atlas = json!({
        "textures": textures,
        "meta": { "app": "mosim", "version": "1", "hash": hash },
    });
    fsutil::write_atomic(
        &plan.sheets_dir.join(format!("{}.json", sheet.name)),
        serde_json::to_string(&atlas)
            .map_err(|e| Error::Invalid(e.to_string()))?
            .as_bytes(),
    )?;
    frames.sort();
    let area: u64 = sizes
        .iter()
        .map(|[w, h]| u64::from(*w) * u64::from(*h))
        .sum();
    let state = SheetState {
        name: sheet.name.clone(),
        frames: frames.len(),
        pages: sizes,
        fill: percent(used, area),
        stale: false,
        packed: true,
        too_big,
    };
    Ok((
        IndexSheet {
            pages: files,
            hash,
            frames,
        },
        state,
    ))
}

fn write_page(path: &Path, img: &Bitmap, plan: &Plan) -> Result<()> {
    match plan.format {
        PageFormat::Png => png::write(path, img).map(|_| ()),
        PageFormat::Webp => {
            let bytes = webp::Encoder::from_rgba(&img.data, img.width, img.height)
                .encode(plan.quality as f32);
            fsutil::write_atomic(path, &bytes).map_err(Error::from)
        }
    }
}

/// A frame's name in the sheet: the image path without `.png` (`ui/gem.png` → `ui/gem`).
#[must_use]
pub fn frame_name(image: &str) -> &str {
    image
        .strip_suffix(".png")
        .or_else(|| image.strip_suffix(".PNG"))
        .unwrap_or(image)
}

// ------------------------------------------------------------------------------------- fitting

/// How to normalise one PNG before it is packed.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Fit {
    /// Cut the clear margin off.
    pub trim: bool,
    /// Longest side at most this.
    pub max: Option<u32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// Trim, scale the art to `fill` of a `square` canvas and centre it: a family of icons
    /// framed alike.
    pub square: Option<u32>,
    /// Share of the square the art's longest side takes (default 0.86).
    pub fill: Option<f64>,
}

impl Fit {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        !self.trim
            && self.max.is_none()
            && self.width.is_none()
            && self.height.is_none()
            && self.square.is_none()
    }
}

/// Fits a picture: trim, then shrink (never enlarge) to the size asked, or onto a square canvas.
#[must_use]
pub fn fit(img: &Bitmap, fit: &Fit) -> Bitmap {
    let mut img = if fit.trim || fit.square.is_some() {
        crop_opaque(img)
    } else {
        img.clone()
    };
    let (w, h) = (f64::from(img.width), f64::from(img.height));
    let scale = if let Some(size) = fit.square {
        f64::from(size) * fit.fill.unwrap_or(0.86).clamp(0.05, 1.0) / w.max(h)
    } else if let Some(max) = fit.max {
        f64::from(max) / w.max(h)
    } else if let Some(width) = fit.width {
        f64::from(width) / w
    } else if let Some(height) = fit.height {
        f64::from(height) / h
    } else {
        1.0
    };
    if scale < 1.0 {
        img = resize(
            &img,
            ((w * scale).round() as u32).max(1),
            ((h * scale).round() as u32).max(1),
        );
    }
    if let Some(size) = fit.square {
        let mut out = Bitmap::blank(size, size);
        let x = size.saturating_sub(img.width) / 2;
        let y = size.saturating_sub(img.height) / 2;
        paste(&mut out, &img, x, y);
        img = out;
    }
    img
}

/// Fits a PNG file in place; returns its size before and after.
pub fn fit_file(path: &Path, f: &Fit) -> Result<([u32; 2], [u32; 2])> {
    let img = png::read(path)?;
    let before = [img.width, img.height];
    if f.is_empty() {
        return Ok((before, before));
    }
    let out = fit(&img, f);
    png::write(path, &out)?;
    Ok((before, [out.width, out.height]))
}

#[allow(clippy::many_single_char_names)]
fn crop_opaque(img: &Bitmap) -> Bitmap {
    let Some([x, y, w, h]) = geom::opaque_box(img, 8) else {
        return img.clone();
    };
    let mut out = Bitmap::blank(w.max(1), h.max(1));
    for row in 0..out.height {
        let from = (((y + row) * img.width + x) * 4) as usize;
        let to = (row * out.width * 4) as usize;
        let n = (out.width * 4) as usize;
        out.data[to..to + n].copy_from_slice(&img.data[from..from + n]);
    }
    out
}

fn paste(dst: &mut Bitmap, src: &Bitmap, x: u32, y: u32) {
    for row in 0..src.height.min(dst.height.saturating_sub(y)) {
        let n = (src.width.min(dst.width.saturating_sub(x)) * 4) as usize;
        let from = (row * src.width * 4) as usize;
        let to = (((y + row) * dst.width + x) * 4) as usize;
        dst.data[to..to + n].copy_from_slice(&src.data[from..from + n]);
    }
}

/// Each output pixel's source pixels and their share, along one axis (area averaging).
fn weights(from: u32, to: u32) -> Vec<Vec<(usize, f32)>> {
    let scale = f64::from(from) / f64::from(to);
    (0..to)
        .map(|d| {
            let (a, b) = (f64::from(d) * scale, f64::from(d + 1) * scale);
            let mut out = Vec::new();
            let mut s = a.floor() as u32;
            while f64::from(s) < b && s < from {
                let share = (f64::from(s + 1).min(b) - f64::from(s).max(a)) / scale;
                if share > 0.0 {
                    out.push((s as usize, share as f32));
                }
                s += 1;
            }
            out
        })
        .collect()
}

/// Shrinks by area averaging, in premultiplied alpha so clear pixels don't darken the edges.
#[must_use]
pub fn resize(img: &Bitmap, w: u32, h: u32) -> Bitmap {
    let (sw, sh) = (img.width as usize, img.height as usize);
    let src: Vec<[f32; 4]> = img
        .data
        .chunks_exact(4)
        .map(|p| {
            let a = f32::from(p[3]) / 255.0;
            [
                f32::from(p[0]) * a,
                f32::from(p[1]) * a,
                f32::from(p[2]) * a,
                f32::from(p[3]),
            ]
        })
        .collect();
    let (xw, yw) = (weights(img.width, w), weights(img.height, h));
    let dw = w as usize;
    let mut across = vec![[0f32; 4]; dw * sh];
    for y in 0..sh {
        for (dx, ws) in xw.iter().enumerate() {
            let mut acc = [0f32; 4];
            for &(sx, k) in ws {
                for (a, p) in acc.iter_mut().zip(src[y * sw + sx]) {
                    *a += p * k;
                }
            }
            across[y * dw + dx] = acc;
        }
    }
    let mut out = Bitmap::blank(w, h);
    for (dy, ws) in yw.iter().enumerate() {
        for x in 0..dw {
            let mut acc = [0f32; 4];
            for &(sy, k) in ws {
                for (a, p) in acc.iter_mut().zip(across[sy * dw + x]) {
                    *a += p * k;
                }
            }
            let a = acc[3].clamp(0.0, 255.0);
            let i = (dy * dw + x) * 4;
            if a > 0.0 {
                let un = 255.0 / a;
                for (o, v) in out.data[i..i + 3].iter_mut().zip(acc) {
                    *o = (v * un).round().clamp(0.0, 255.0) as u8;
                }
            }
            out.data[i + 3] = a.round() as u8;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let mut project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let mut config = project.config.clone();
        config.assets.images = Some("public/assets/PNG".into());
        project.save_config(config).unwrap();
        (dir, project)
    }

    fn square(size: u32, alpha: u8) -> Bitmap {
        let mut b = Bitmap::blank(size, size);
        for p in b.data.chunks_exact_mut(4) {
            p.copy_from_slice(&[200, 100, 50, alpha]);
        }
        b
    }

    fn put(project: &Project, rel: &str, img: &Bitmap) {
        png::write(&project.root().join("public/assets/PNG").join(rel), img).unwrap();
    }

    #[test]
    fn a_full_sheet_spills_onto_more_pages_and_old_pages_go() {
        let (_dir, project) = project();
        let manifest =
            json!({ "max": 256, "format": "png", "sheets": [{ "name": "big", "dirs": ["big"] }] });
        fsutil::write_json(
            &project.root().join("public/assets/PNG/sheets.json"),
            &manifest,
        )
        .unwrap();
        for i in 0..6 {
            put(&project, &format!("big/{i}.png"), &square(120, 255));
        }
        put(&project, "big/huge.png", &square(300, 255));
        let (_, states) = pack(&project, None, false).unwrap();
        assert!(states[0].pages.len() >= 2);
        assert_eq!(states[0].too_big, ["big/huge.png"]);
        let dir = project.root().join("public/assets/SpriteSheets");
        assert!(dir.join("big-2.png").is_file());
        for i in 1..6 {
            std::fs::remove_file(
                project
                    .root()
                    .join(format!("public/assets/PNG/big/{i}.png")),
            )
            .unwrap();
        }
        pack(&project, None, false).unwrap();
        assert!(dir.join("big.png").is_file() && !dir.join("big-2.png").exists());
    }

    #[test]
    fn fit_trims_shrinks_and_squares() {
        let mut img = Bitmap::blank(100, 50);
        for y in 10..40 {
            for x in 20..80 {
                let i = ((y * 100 + x) * 4) as usize;
                img.data[i..i + 4].copy_from_slice(&[255, 0, 0, 255]);
            }
        }
        let t = fit(
            &img,
            &Fit {
                trim: true,
                ..Fit::default()
            },
        );
        assert_eq!((t.width, t.height), (60, 30));
        let m = fit(
            &img,
            &Fit {
                trim: true,
                max: Some(30),
                ..Fit::default()
            },
        );
        assert_eq!((m.width, m.height), (30, 15));
        assert_eq!(&m.data[..4], &[255, 0, 0, 255]);
        // Never enlarged.
        let same = fit(
            &img,
            &Fit {
                max: Some(500),
                ..Fit::default()
            },
        );
        assert_eq!((same.width, same.height), (100, 50));
        let sq = fit(
            &img,
            &Fit {
                square: Some(50),
                fill: Some(0.8),
                ..Fit::default()
            },
        );
        assert_eq!((sq.width, sq.height), (50, 50));
        assert_eq!(geom::opaque_box(&sq, 8), Some([5, 15, 40, 20]));
    }
}
