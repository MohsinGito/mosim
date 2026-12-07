//! AI tools on a picture (plan `studio-content`, Phase 4): remove background, select subject,
//! fill a selection, extend the canvas, upscale, restyle, variations and make from words.
//!
//! A tool runs as a **job** of the picture: its input (the layer's picture or the whole canvas,
//! and a mask of what to change) is written to `<stem>.pic/ai/<job>/`, then the art agent
//! (Codex, the user's own) or a paid `generate` provider makes `out.png` (`out-<n>.png` for
//! several) there, and [`finish`] turns what came back into new layers (or, for the subject, a
//! mask), as one undo step. Nothing is ever painted over: the layer it worked on is hidden, not
//! changed, and every AI layer says what made it and what it cost, so it can be replaced,
//! edited or made again.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::store::{self, PicState};
use super::{
    Blend, LayerMask, LayerSource, LayerTransform, PicDoc, PicLayer, PicOp, TILE, bad, tile_at,
};
use crate::error::{Error, Result};
use crate::rig::png::{self, Bitmap};

/// The art agent (Codex) does the job; any other `by` is a `generate` provider's id.
pub const ART_AGENT: &str = "art-agent";
/// Jobs kept per picture (the oldest finished ones go).
const KEEP_JOBS: usize = 40;
/// Most results one job makes.
pub const MAX_COUNT: u32 = 4;
/// Most pixels added on one side by Extend.
const MAX_PAD: u32 = 4096;

/// An AI tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum AiTool {
    /// The layer's subject on a see-through background (a new layer; the old one is hidden).
    RemoveBackground,
    /// Hides all but the layer's subject, through its mask.
    Subject,
    /// Redraws what's selected (a new layer showing only there).
    Fill,
    /// Grows the canvas and draws what's beyond its edges (a new layer under the rest).
    Extend,
    /// The layer at a higher resolution (a new layer; the old one is hidden).
    Upscale,
    /// The layer, or the whole picture, in another look.
    Restyle,
    /// Other takes on the layer or the picture (new layers, the first shown).
    Variations,
    /// A new picture from words.
    Make,
}

impl AiTool {
    pub const ALL: [Self; 8] = [
        Self::RemoveBackground,
        Self::Subject,
        Self::Fill,
        Self::Extend,
        Self::Upscale,
        Self::Restyle,
        Self::Variations,
        Self::Make,
    ];

    #[must_use]
    pub fn id(self) -> &'static str {
        match self {
            Self::RemoveBackground => "remove-background",
            Self::Subject => "subject",
            Self::Fill => "fill",
            Self::Extend => "extend",
            Self::Upscale => "upscale",
            Self::Restyle => "restyle",
            Self::Variations => "variations",
            Self::Make => "make",
        }
    }

    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::RemoveBackground => "Remove background",
            Self::Subject => "Select subject",
            Self::Fill => "Fill selection",
            Self::Extend => "Extend canvas",
            Self::Upscale => "Upscale",
            Self::Restyle => "Restyle",
            Self::Variations => "Variations",
            Self::Make => "Make from words",
        }
    }

    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|t| t.id() == s)
    }

    /// Works on one layer only.
    fn layer_only(self) -> bool {
        matches!(self, Self::RemoveBackground | Self::Subject | Self::Upscale)
    }

    /// Works on one layer when one is given, else on the whole canvas.
    fn layer_or_canvas(self) -> bool {
        matches!(self, Self::Restyle | Self::Variations)
    }

    /// Needs words saying what to make.
    fn needs_prompt(self) -> bool {
        matches!(self, Self::Restyle | Self::Make)
    }

    /// What the maker is asked, before the user's own words.
    fn ask(self) -> &'static str {
        match self {
            Self::RemoveBackground => {
                "Remove the background: keep only the main subject, unchanged, on a fully transparent background. Keep its size and place in the frame."
            }
            Self::Subject => {
                "Keep only the main subject, unchanged, on a fully transparent background. Keep its size and place in the frame exactly: this becomes a mask."
            }
            Self::Fill => {
                "Redraw only the area the mask marks (white in the mask), so it blends with the rest of the picture. Leave everything else exactly as it is."
            }
            Self::Extend => {
                "The picture sits in a larger frame with transparent edges. Fill the transparent edges so the scene carries on naturally past the old borders; keep the original part exactly as it is. No transparency left."
            }
            Self::Upscale => {
                "Make this picture at a higher resolution: the same picture with sharper, finer detail. Change nothing else: same subject, framing, colours and transparency."
            }
            Self::Restyle => {
                "Redraw this picture in the look described below. Keep its subject, pose, framing and transparency."
            }
            Self::Variations => {
                "Make another take on this picture: the same subject, purpose and look, with fresh choices in the details."
            }
            Self::Make => "Make a picture of what is described below.",
        }
    }
}

/// What made an AI layer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AiMade {
    pub tool: AiTool,
    #[serde(default)]
    pub prompt: String,
    /// `art-agent`, or the provider's id.
    pub by: String,
    /// What it cost in US dollars; none = not measured (the art agent's own model).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub usd: Option<f64>,
    /// Mosim priced it from the provider's count (see `genRates`).
    #[serde(default)]
    pub estimated: bool,
    /// The job that made it (its input is kept, so it can be made again).
    pub job: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum AiJobStatus {
    #[default]
    Running,
    Done,
    Failed,
}

/// One AI tool run on a picture.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AiJob {
    pub id: String,
    pub tool: AiTool,
    #[serde(default)]
    pub prompt: String,
    pub by: String,
    /// The layer it works on (none = the whole canvas).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub layer: Option<String>,
    /// Extend: pixels added left, top, right, bottom.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pad: Option<[u32; 4]>,
    /// How many to make.
    pub count: u32,
    pub status: AiJobStatus,
    /// The canvas size when it started.
    pub width: u32,
    pub height: u32,
    /// The layers it added.
    #[serde(default)]
    pub made: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub usd: Option<f64>,
    #[serde(default)]
    pub estimated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    /// The art agent's session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub session: Option<String>,
    /// Unix ms.
    #[ts(type = "number")]
    pub started: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub ended: Option<u64>,
}

/// What a tool is asked to do.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AiAsk {
    pub tool: Option<AiTool>,
    pub prompt: String,
    pub by: String,
    pub layer: Option<String>,
    pub pad: Option<[u32; 4]>,
    pub count: Option<u32>,
    /// The whole canvas as drawn (PNG); none = the picture as last saved.
    pub canvas: Option<Vec<u8>>,
    /// What to change, canvas-sized (PNG, opaque = change).
    pub mask: Option<Vec<u8>>,
    /// What to change as a box (x, y, w, h), when there's no mask.
    pub area: Option<[u32; 4]>,
}

/// Where a job's files are.
#[derive(Debug, Clone, PartialEq)]
pub struct AiFiles {
    /// The job's folder.
    pub dir: PathBuf,
    /// The picture it starts from (none for Make).
    pub input: Option<PathBuf>,
    /// What to change (opaque = change).
    pub mask: Option<PathBuf>,
}

fn jobs_dir(file: &Path) -> PathBuf {
    store::blob_dir(file).join("ai")
}

fn jobs_file(file: &Path) -> PathBuf {
    jobs_dir(file).join("jobs.json")
}

fn read_jobs(file: &Path) -> Vec<AiJob> {
    fsutil::read_json(&jobs_file(file)).unwrap_or_default()
}

fn write_jobs(file: &Path, jobs: &[AiJob]) -> Result<()> {
    Ok(fsutil::write_json(&jobs_file(file), &jobs)?)
}

/// The picture's jobs, oldest first.
#[must_use]
pub fn jobs_of(file: &Path) -> Vec<AiJob> {
    read_jobs(file)
}

/// A picture's jobs, oldest first.
pub fn jobs(project: &Project, image: &str) -> Result<Vec<AiJob>> {
    let (_, file) = store::target(project, image)?;
    Ok(read_jobs(&file))
}

/// The job, by id.
pub fn job(project: &Project, image: &str, id: &str) -> Result<AiJob> {
    jobs(project, image)?
        .into_iter()
        .find(|j| j.id == id)
        .ok_or_else(|| Error::NotFound(format!("AI job {id}")))
}

fn new_id(jobs: &[AiJob]) -> String {
    let mut n = jobs.len() + 1;
    loop {
        let id = format!("j{n}");
        if !jobs.iter().any(|j| j.id == id) {
            return id;
        }
        n += 1;
    }
}

/// A picture file of the document by its `src` (a kept blob or a project file).
fn source_file(project: &Project, file: &Path, src: &str) -> Result<PathBuf> {
    match src.strip_prefix("blob:") {
        Some(h) => Ok(store::blob_dir(file).join(format!("{h}.blob"))),
        None => Ok(project.resolve(src)?),
    }
}

/// The picture a layer shows, as a file.
fn layer_file(project: &Project, file: &Path, l: &PicLayer) -> Result<PathBuf> {
    let path = match &l.source {
        LayerSource::Picture { src, .. } => source_file(project, file, src)?,
        LayerSource::Game { shot } => crate::thumbs::dir(project).join(format!("{shot}.png")),
        _ => {
            return Err(bad(format!(
                "{} isn't a picture: AI tools work on picture and game layers",
                l.name
            )));
        }
    };
    if !path.is_file() {
        return Err(Error::NotFound(format!("{}'s picture", l.name)));
    }
    Ok(path)
}

fn kind_of(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

/// A clear canvas `w`×`h` with `pic` drawn at `x`, `y`.
#[allow(clippy::many_single_char_names)]
fn placed(pic: &Bitmap, w: u32, h: u32, x: u32, y: u32) -> Bitmap {
    let mut out = Bitmap::blank(w, h);
    for row in 0..pic.height {
        let ty = row + y;
        if ty >= h {
            break;
        }
        let n = pic.width.min(w.saturating_sub(x)) as usize * 4;
        let from = row as usize * pic.width as usize * 4;
        let to = (ty as usize * w as usize + x as usize) * 4;
        out.data[to..to + n].copy_from_slice(&pic.data[from..from + n]);
    }
    out
}

/// A mask (opaque white = change) that is a box.
#[allow(clippy::many_single_char_names)]
fn box_mask(w: u32, h: u32, [x, y, bw, bh]: [u32; 4]) -> Bitmap {
    let mut out = Bitmap::blank(w, h);
    for row in y..(y + bh).min(h) {
        for col in x..(x + bw).min(w) {
            let i = (row as usize * w as usize + col as usize) * 4;
            out.data[i..i + 4].copy_from_slice(&[255, 255, 255, 255]);
        }
    }
    out
}

/// `b` scaled to `w`×`h` (bilinear, straight alpha).
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss
)]
fn resized(b: &Bitmap, w: u32, h: u32) -> Bitmap {
    if b.width == w && b.height == h {
        return b.clone();
    }
    let mut out = Bitmap::blank(w, h);
    let sx = b.width as f32 / w as f32;
    let sy = b.height as f32 / h as f32;
    let at = |x: u32, y: u32, c: usize| {
        f32::from(b.data[(y as usize * b.width as usize + x as usize) * 4 + c])
    };
    for y in 0..h {
        let fy = ((y as f32 + 0.5) * sy - 0.5).clamp(0.0, (b.height - 1) as f32);
        let (y0, ty) = (fy.floor() as u32, fy.fract());
        let y1 = (y0 + 1).min(b.height - 1);
        for x in 0..w {
            let fx = ((x as f32 + 0.5) * sx - 0.5).clamp(0.0, (b.width - 1) as f32);
            let (x0, tx) = (fx.floor() as u32, fx.fract());
            let x1 = (x0 + 1).min(b.width - 1);
            let o = (y as usize * w as usize + x as usize) * 4;
            for c in 0..4 {
                let top = at(x0, y0, c) * (1.0 - tx) + at(x1, y0, c) * tx;
                let bottom = at(x0, y1, c) * (1.0 - tx) + at(x1, y1, c) * tx;
                out.data[o + c] = (top * (1.0 - ty) + bottom * ty).round() as u8;
            }
        }
    }
    out
}

/// Starts a job: checks the ask, writes its input and mask, and records it as running.
#[allow(clippy::too_many_lines, clippy::many_single_char_names)]
pub fn start(project: &Project, image: &str, ask: &AiAsk) -> Result<(AiJob, AiFiles)> {
    let tool = ask.tool.ok_or_else(|| bad("say which AI tool"))?;
    let (t, file) = store::target(project, image)?;
    if let Some(why) = store::blocked(&t) {
        return Err(bad(format!("{image} can't be changed now: {why}")));
    }
    let prompt = ask.prompt.trim().to_owned();
    if tool.needs_prompt() && prompt.is_empty() {
        return Err(bad(format!("{}: say what to make", tool.name())));
    }
    if prompt.chars().count() > 4000 {
        return Err(bad("the words are too long (4000 letters at most)"));
    }
    let by = Some(ask.by.trim())
        .filter(|b| !b.is_empty())
        .unwrap_or(ART_AGENT)
        .to_owned();
    super::check_id(&by, "maker")?;
    let count = ask.count.unwrap_or(1).clamp(1, MAX_COUNT);
    let doc = store::load(image, &file)?;
    let layer = match (&ask.layer, tool) {
        (Some(id), t) if t.layer_only() || t.layer_or_canvas() => Some(
            doc.layers
                .iter()
                .find(|l| &l.id == id)
                .ok_or_else(|| Error::NotFound(format!("layer {id}")))?,
        ),
        (None, t) if t.layer_only() => {
            return Err(bad(format!("{}: pick a picture layer", tool.name())));
        }
        _ => None,
    };
    let pad = if tool == AiTool::Extend {
        let p = ask
            .pad
            .ok_or_else(|| bad("Extend: say how far on each side"))?;
        if p.iter().all(|v| *v == 0) || p.iter().any(|v| *v > MAX_PAD) {
            return Err(bad(format!("Extend: 1 to {MAX_PAD} pixels on a side")));
        }
        if doc.width + p[0] + p[2] > super::MAX_SIDE || doc.height + p[1] + p[3] > super::MAX_SIDE {
            return Err(bad(format!(
                "Extend: the canvas can't pass {} pixels",
                super::MAX_SIDE
            )));
        }
        Some(p)
    } else {
        None
    };
    let mut all = read_jobs(&file);
    let id = new_id(&all);
    let dir = jobs_dir(&file).join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    let canvas_bytes = || -> Result<Vec<u8>> {
        match &ask.canvas {
            Some(b) => Ok(b.clone()),
            None => std::fs::read(&file).map_err(|e| mosim_project::Error::io(&file, e).into()),
        }
    };
    let mut input = None;
    let mut mask = None;
    match (tool, layer) {
        (AiTool::Make, _) => {}
        (_, Some(l)) => {
            let from = layer_file(project, &file, l)?;
            let bytes = std::fs::read(&from).map_err(|e| mosim_project::Error::io(&from, e))?;
            let ext = kind_of(&bytes)
                .ok_or_else(|| bad(format!("{}: not a PNG, JPEG or WebP", l.name)))?;
            let at = dir.join(format!("input.{ext}"));
            fsutil::write_atomic(&at, &bytes)?;
            input = Some(at);
        }
        (AiTool::Extend, None) => {
            let p = pad.unwrap_or_default();
            let pic = png::decode(&canvas_bytes()?)?;
            let (w, h) = (pic.width + p[0] + p[2], pic.height + p[1] + p[3]);
            let at = dir.join("input.png");
            fsutil::write_atomic(&at, &png::encode(&placed(&pic, w, h, p[0], p[1]))?)?;
            input = Some(at);
            let mut m = box_mask(w, h, [0, 0, w, h]);
            for row in p[1]..p[1] + pic.height {
                for col in p[0]..p[0] + pic.width {
                    let i = (row as usize * w as usize + col as usize) * 4;
                    m.data[i..i + 4].copy_from_slice(&[0, 0, 0, 0]);
                }
            }
            let mat = dir.join("mask.png");
            fsutil::write_atomic(&mat, &png::encode(&m)?)?;
            mask = Some(mat);
        }
        (_, None) => {
            let bytes = canvas_bytes()?;
            if kind_of(&bytes).is_none() {
                return Err(bad("the canvas isn't a PNG, JPEG or WebP"));
            }
            let at = dir.join(format!("input.{}", kind_of(&bytes).unwrap_or("png")));
            fsutil::write_atomic(&at, &bytes)?;
            input = Some(at);
            if tool == AiTool::Fill {
                let m = match (&ask.mask, ask.area) {
                    (Some(m), _) => {
                        let b = png::decode(m)?;
                        resized(&b, doc.width, doc.height)
                    }
                    (None, Some(area)) => box_mask(doc.width, doc.height, area),
                    (None, None) => return Err(bad("Fill: select what to fill first")),
                };
                if !m.data.chunks_exact(4).any(|p| p[3] > 127) {
                    return Err(bad("Fill: the selection is empty"));
                }
                let mat = dir.join("mask.png");
                fsutil::write_atomic(&mat, &png::encode(&m)?)?;
                mask = Some(mat);
            }
        }
    }
    let job = AiJob {
        id,
        tool,
        prompt,
        by,
        layer: layer.map(|l| l.id.clone()),
        pad,
        count,
        status: AiJobStatus::Running,
        width: doc.width,
        height: doc.height,
        made: Vec::new(),
        usd: None,
        estimated: false,
        error: None,
        session: None,
        started: crate::util::now_ms(),
        ended: None,
    };
    all.push(job.clone());
    trim_jobs(&mut all);
    write_jobs(&file, &all)?;
    store::bump(project, image, &file);
    Ok((job, AiFiles { dir, input, mask }))
}

/// Starts `id` again with the same input, ask and maker.
pub fn again(project: &Project, image: &str, id: &str) -> Result<(AiJob, AiFiles)> {
    let (_, file) = store::target(project, image)?;
    let old = job(project, image, id)?;
    let old_dir = jobs_dir(&file).join(&old.id);
    let mut all = read_jobs(&file);
    let new = new_id(&all);
    let dir = jobs_dir(&file).join(&new);
    std::fs::create_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    let mut files = AiFiles {
        dir: dir.clone(),
        input: None,
        mask: None,
    };
    for e in std::fs::read_dir(&old_dir).into_iter().flatten().flatten() {
        let name = e.file_name();
        let Some(n) = name.to_str() else { continue };
        if !(n.starts_with("input.") || n == "mask.png") {
            continue;
        }
        let to = dir.join(n);
        std::fs::copy(e.path(), &to).map_err(|err| mosim_project::Error::io(&to, err))?;
        if n == "mask.png" {
            files.mask = Some(to);
        } else {
            files.input = Some(to);
        }
    }
    if old.tool != AiTool::Make && files.input.is_none() {
        return Err(Error::NotFound(format!("the input of AI job {id}")));
    }
    let doc = store::load(image, &file)?;
    let job = AiJob {
        id: new,
        status: AiJobStatus::Running,
        width: doc.width,
        height: doc.height,
        made: Vec::new(),
        usd: None,
        estimated: false,
        error: None,
        session: None,
        started: crate::util::now_ms(),
        ended: None,
        ..old
    };
    all.push(job.clone());
    trim_jobs(&mut all);
    write_jobs(&file, &all)?;
    store::bump(project, image, &file);
    Ok((job, files))
}

/// Drops the oldest finished jobs past [`KEEP_JOBS`] (their files too), but never one whose
/// layers are still in the document (they can be made again).
fn trim_jobs(all: &mut Vec<AiJob>) {
    while all.len() > KEEP_JOBS {
        let Some(i) = all
            .iter()
            .position(|j| j.status != AiJobStatus::Running && j.made.is_empty())
        else {
            break;
        };
        all.remove(i);
    }
}

fn update(file: &Path, id: &str, f: impl FnOnce(&mut AiJob)) -> Result<AiJob> {
    let mut all = read_jobs(file);
    let j = all
        .iter_mut()
        .find(|j| j.id == id)
        .ok_or_else(|| Error::NotFound(format!("AI job {id}")))?;
    f(j);
    let out = j.clone();
    write_jobs(file, &all)?;
    Ok(out)
}

/// Remembers the art agent's session doing the job.
pub fn set_session(project: &Project, image: &str, id: &str, session: &str) -> Result<AiJob> {
    let (_, file) = store::target(project, image)?;
    update(&file, id, |j| j.session = Some(session.to_owned()))
}

/// The running job the art agent's `session` does, when one is.
#[must_use]
pub fn by_session(project: &Project, image: &str, session: &str) -> Option<AiJob> {
    let all = jobs(project, image).ok()?;
    all.iter()
        .rev()
        .find(|j| j.status == AiJobStatus::Running && j.session.as_deref() == Some(session))
        .or_else(|| {
            all.iter().rev().find(|j| {
                j.status == AiJobStatus::Running && j.by == ART_AGENT && j.session.is_none()
            })
        })
        .cloned()
}

/// A job that didn't make anything.
pub fn fail(project: &Project, image: &str, id: &str, error: &str) -> Result<AiJob> {
    let (_, file) = store::target(project, image)?;
    let out = update(&file, id, |j| {
        j.status = AiJobStatus::Failed;
        j.error = Some(error.trim().chars().take(400).collect());
        j.ended = Some(crate::util::now_ms());
    })?;
    store::bump(project, image, &file);
    Ok(out)
}

/// What a job made, in its folder: `out.png`, then `out-1.png`, `out-2.png`…
#[must_use]
pub fn outputs(dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<(u32, PathBuf)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_owned();
            let stem = name.strip_suffix(".png")?;
            let n = if stem == "out" {
                0
            } else {
                stem.strip_prefix("out-")?.parse().ok()?
            };
            Some((n, e.path()))
        })
        .collect();
    found.sort();
    found.into_iter().map(|(_, p)| p).collect()
}

/// The job's folder.
pub fn dir_of(project: &Project, image: &str, id: &str) -> Result<PathBuf> {
    let (_, file) = store::target(project, image)?;
    Ok(jobs_dir(&file).join(id))
}

/// What the maker is asked: the tool's ask, then the user's words.
#[must_use]
pub fn prompt_for(job: &AiJob) -> String {
    let mut out = job.tool.ask().to_owned();
    if !job.prompt.is_empty() {
        out.push_str("\n\n");
        out.push_str(&job.prompt);
    }
    out
}

/// What the art agent is told, and the files it gets attached (project-relative).
#[must_use]
pub fn agent_task(
    project: &Project,
    image: &str,
    job: &AiJob,
    files: &AiFiles,
) -> (String, Vec<String>) {
    let rel = |p: &Path| project.relative(p).unwrap_or_default();
    let dir = rel(&files.dir);
    let mut task = format!(
        "{name} for the picture `{image}` in Mosim's picture editor.\n\n{ask}\n\n",
        name = job.tool.name(),
        ask = prompt_for(job),
    );
    if let Some(i) = &files.input {
        let _ = write!(
            task,
            "Start from `{}` (attached; look at it again if you can't see it).",
            rel(i)
        );
    }
    if let Some(m) = &files.mask {
        let _ = write!(
            task,
            " `{}` (attached) marks what to change: opaque white is the part to change, transparent stays.",
            rel(m)
        );
    }
    let save = if job.count > 1 {
        format!(
            "Save {} pictures as `{dir}/out-1.png` to `{dir}/out-{}.png`",
            job.count, job.count
        )
    } else {
        format!("Save the picture as `{dir}/out.png`")
    };
    let _ = write!(
        task,
        "\n\n{save} (PNG; real transparency where the picture has it). Mosim puts it into the picture as a new layer the moment you finish, so put nothing anywhere else. \
         Use your image generation with the picture as the base; don't draw with SVG or scripts, and don't resize or fix pictures with code. \
         Say in a line what you made, or what you couldn't and why."
    );
    let mut attachments: Vec<String> = files.input.iter().map(|p| rel(p)).collect();
    attachments.extend(files.mask.iter().map(|p| rel(p)));
    (task, attachments)
}

/// A free layer id starting `ai`.
fn free_id(doc: &PicDoc, taken: &[String]) -> String {
    let mut n = 1;
    loop {
        let id = format!("ai{n}");
        if !doc.layers.iter().any(|l| l.id == id) && !taken.contains(&id) {
            return id;
        }
        n += 1;
    }
}

/// The mask tiles (`"<col>,<row>"` → blob hash) of a `w`×`h` layer from `alpha` (any size,
/// its alpha is the mask). Fully shown tiles are left out (no tile shows).
#[allow(clippy::many_single_char_names)]
fn mask_tiles(file: &Path, alpha: &Bitmap, w: u32, h: u32) -> Result<BTreeMap<String, String>> {
    let a = resized(alpha, w, h);
    let mut out = BTreeMap::new();
    for row in 0..h.div_ceil(TILE) {
        for col in 0..w.div_ceil(TILE) {
            let (x0, y0) = (col * TILE, row * TILE);
            let (tw, th) = (TILE.min(w - x0), TILE.min(h - y0));
            let mut tile = Bitmap::blank(tw, th);
            let mut full = true;
            for y in 0..th {
                for x in 0..tw {
                    let v = a.data[((y0 + y) as usize * w as usize + (x0 + x) as usize) * 4 + 3];
                    full &= v == 255;
                    let i = (y as usize * tw as usize + x as usize) * 4;
                    tile.data[i..i + 4].copy_from_slice(&[255, 255, 255, v]);
                }
            }
            if full {
                continue;
            }
            let key = format!("{col},{row}");
            debug_assert!(tile_at(&key, w, h).is_some());
            out.insert(
                key,
                store::put(&store::blob_dir(file), &png::encode(&tile)?)?,
            );
        }
    }
    Ok(out)
}

fn picture_layer(id: String, name: String, src: String, w: u32, h: u32, made: AiMade) -> PicLayer {
    PicLayer {
        id,
        name,
        source: LayerSource::Picture {
            src,
            key: None,
            ai: Some(made),
        },
        width: w,
        height: h,
        transform: LayerTransform::default(),
        hidden: false,
        locked: false,
        opacity: 1.0,
        blend: Blend::Normal,
        mask: None,
        filters: Vec::new(),
        pin: None,
        variants: Vec::new(),
    }
}

/// Turns what a job made into the picture, as one undo step: new layers (or the subject's
/// mask), each saying what made it and what it cost. `outputs` are the pictures (PNG, JPEG or
/// WebP). Answers the picture's state.
#[allow(clippy::too_many_lines)]
pub fn finish(
    project: &Project,
    image: &str,
    id: &str,
    outputs: &[Vec<u8>],
    usd: Option<f64>,
    estimated: bool,
) -> Result<PicState> {
    let (_, file) = store::target(project, image)?;
    let job = job(project, image, id)?;
    if job.status != AiJobStatus::Running {
        return Err(bad(format!("AI job {id} is already over")));
    }
    if outputs.is_empty() {
        return Err(bad(format!("{}: nothing came back", job.tool.name())));
    }
    let doc = store::load(image, &file)?;
    let made = AiMade {
        tool: job.tool,
        prompt: job.prompt.clone(),
        by: job.by.clone(),
        usd,
        estimated,
        job: job.id.clone(),
    };
    let blobs = store::blob_dir(&file);
    let mut pics = Vec::new();
    for bytes in outputs.iter().take(MAX_COUNT as usize) {
        if kind_of(bytes).is_none() {
            return Err(bad(format!(
                "{}: what came back isn't a PNG, JPEG or WebP",
                job.tool.name()
            )));
        }
        let s = imagesize::blob_size(bytes).map_err(|e| {
            bad(format!(
                "{}: can't read what came back: {e}",
                job.tool.name()
            ))
        })?;
        let (w, h) = (
            u32::try_from(s.width).unwrap_or(0),
            u32::try_from(s.height).unwrap_or(0),
        );
        if !(1..=super::MAX_SIDE).contains(&w) || !(1..=super::MAX_SIDE).contains(&h) {
            return Err(bad(format!(
                "{}: what came back has no size",
                job.tool.name()
            )));
        }
        pics.push((store::put(&blobs, bytes)?, w, h));
    }
    // The layer it worked on, when it's still there.
    let source = job
        .layer
        .as_ref()
        .and_then(|lid| doc.layers.iter().find(|l| &l.id == lid));
    if job.layer.is_some() && source.is_none() {
        return Err(bad(format!(
            "{}: the layer it worked on was deleted",
            job.tool.name()
        )));
    }
    let mut ops: Vec<PicOp> = Vec::new();
    let mut added: Vec<String> = Vec::new();
    let label = format!("AI: {}", job.tool.name());
    if job.tool == AiTool::Subject {
        let l = source.ok_or_else(|| bad("Select subject: no layer"))?;
        let bytes = &outputs[0];
        let pic = png::decode(bytes)
            .map_err(|_| bad("Select subject: what came back must be a PNG with transparency"))?;
        let tiles = mask_tiles(&file, &pic, l.width, l.height)?;
        ops.push(PicOp::Set {
            layer: l.id.clone(),
            path: "mask".to_owned(),
            value: serde_json::to_value(LayerMask { tiles, off: false })
                .map_err(|e| bad(e.to_string()))?,
        });
        let st = store::apply_ops(project, image, &ops, Some(&label))?;
        update(&file, id, |j| {
            j.status = AiJobStatus::Done;
            j.usd = usd;
            j.estimated = estimated;
            j.ended = Some(crate::util::now_ms());
        })?;
        store::bump(project, image, &file);
        return store::open(project, &st.image);
    }
    // Where the new layers go and the box they fill.
    let (cw, ch) = (f64::from(doc.width), f64::from(doc.height));
    let mut index = source.map_or(doc.layers.len(), |l| {
        doc.layers.iter().position(|x| x.id == l.id).unwrap_or(0) + 1
    });
    if job.tool == AiTool::Extend {
        let p = job.pad.unwrap_or_default();
        let (w, h) = (doc.width + p[0] + p[2], doc.height + p[1] + p[3]);
        ops.push(PicOp::Canvas {
            width: w,
            height: h,
            dx: Some(f64::from(p[0])),
            dy: Some(f64::from(p[1])),
        });
        index = 0;
    }
    let canvas_box = match job.tool {
        AiTool::Extend => {
            let p = job.pad.unwrap_or_default();
            let (w, h) = (cw + f64::from(p[0] + p[2]), ch + f64::from(p[1] + p[3]));
            (w / 2.0, h / 2.0, w, h)
        }
        _ => (cw / 2.0, ch / 2.0, cw, ch),
    };
    let fill_mask = if job.tool == AiTool::Fill {
        Some(png::read(&jobs_dir(&file).join(&job.id).join("mask.png"))?)
    } else {
        None
    };
    let many = pics.len() > 1;
    for (n, (hash, w, h)) in pics.iter().enumerate() {
        let nid = free_id(&doc, &added);
        let name = if many {
            format!("{} {}", job.tool.name(), n + 1)
        } else {
            job.tool.name().to_owned()
        };
        let mut l = picture_layer(
            nid.clone(),
            name,
            format!("blob:{hash}"),
            *w,
            *h,
            made.clone(),
        );
        let (fw, fh) = (f64::from(*w), f64::from(*h));
        match source {
            Some(s) if job.tool != AiTool::Extend => {
                // Over the layer it worked on, filling the same box.
                let t = s.transform;
                l.transform = LayerTransform {
                    scale_x: t.scale_x * f64::from(s.width) / fw,
                    scale_y: t.scale_y * f64::from(s.height) / fh,
                    ..t
                };
                l.opacity = s.opacity;
                l.blend = s.blend;
                l.pin.clone_from(&s.pin);
            }
            _ => {
                // The canvas: Make and Variations fit inside it, the rest fill it exactly.
                let (x, y, bw, bh) = canvas_box;
                let (sx, sy) = if matches!(job.tool, AiTool::Make) {
                    let k = (bw / fw).min(bh / fh);
                    (k, k)
                } else {
                    (bw / fw, bh / fh)
                };
                l.transform = LayerTransform {
                    x,
                    y,
                    scale_x: sx,
                    scale_y: sy,
                    ..LayerTransform::default()
                };
            }
        }
        if let Some(m) = &fill_mask {
            l.mask = Some(LayerMask {
                tiles: mask_tiles(&file, m, *w, *h)?,
                off: false,
            });
        }
        // Several takes: the first shows, the others wait hidden.
        l.hidden = n > 0;
        ops.push(PicOp::AddLayer {
            layer: l,
            index: Some(u32::try_from(index + n).unwrap_or(u32::MAX)),
        });
        added.push(nid);
    }
    // What it replaces is hidden, never changed.
    if let Some(s) = source
        && matches!(
            job.tool,
            AiTool::RemoveBackground | AiTool::Upscale | AiTool::Restyle | AiTool::Variations
        )
        && !s.hidden
    {
        ops.push(PicOp::Set {
            layer: s.id.clone(),
            path: "hidden".to_owned(),
            value: serde_json::Value::Bool(true),
        });
    }
    let st = store::apply_ops(project, image, &ops, Some(&label))?;
    update(&file, id, |j| {
        j.status = AiJobStatus::Done;
        j.made.clone_from(&added);
        j.usd = usd;
        j.estimated = estimated;
        j.ended = Some(crate::util::now_ms());
    })?;
    store::bump(project, image, &file);
    store::open(project, &st.image)
}

/// Finishes an art agent's job from the files it saved, or fails it when there are none.
pub fn finish_from_files(
    project: &Project,
    image: &str,
    id: &str,
    usd: Option<f64>,
) -> Result<PicState> {
    let dir = dir_of(project, image, id)?;
    let files = outputs(&dir);
    if files.is_empty() {
        fail(project, image, id, "the art agent saved nothing")?;
        return store::open(project, image);
    }
    let mut bytes = Vec::new();
    for f in &files {
        bytes.push(std::fs::read(f).map_err(|e| mosim_project::Error::io(f, e))?);
    }
    match finish(project, image, id, &bytes, usd, false) {
        Ok(s) => Ok(s),
        Err(e) => {
            fail(project, image, id, &e.to_string())?;
            Err(e)
        }
    }
}
