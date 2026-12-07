//! Where a picture's document and pixels live, its undo history, and saving the picture.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;

use super::{Artboard, LayerSource, PIC_VERSION, PicDoc, PicOp, apply_all, bad, describe};
use crate::art;
use crate::error::{Error, Result};

/// Undo steps kept per picture.
const UNDO_LIMIT: usize = 200;
/// Largest blob (a painted tile, a kept picture) or export accepted.
const MAX_BLOB: usize = 64 * 1024 * 1024;
/// Exports go to this Studio folder.
const EXPORTS: &str = "exports";

/// A picture as the editor gets it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PicState {
    /// The project-relative picture the document makes.
    pub image: String,
    pub doc: PicDoc,
    /// Goes up with every change.
    #[ts(type = "number")]
    pub rev: u64,
    /// What each step back undoes, oldest first.
    pub steps: Vec<String>,
    /// What each step forward redoes, next first.
    pub redo: Vec<String>,
    /// The project-relative folder blobs are in (`<hash>.blob`).
    pub blobs: String,
    /// Why it can't be changed now, when it can't.
    pub blocked: Option<String>,
    /// Its AI jobs, oldest first (running ones show as "Making…").
    pub jobs: Vec<super::AiJob>,
}

struct Step {
    doc: PicDoc,
    label: String,
}

#[derive(Default)]
struct History {
    rev: u64,
    undo: Vec<Step>,
    redo: Vec<Step>,
    /// Unused blobs were cleared since Mosim started.
    swept: bool,
}

/// Undo histories by document file, kept while Mosim runs. The lock also keeps one picture's
/// changes in order.
fn histories() -> &'static Mutex<HashMap<PathBuf, History>> {
    static H: OnceLock<Mutex<HashMap<PathBuf, History>>> = OnceLock::new();
    H.get_or_init(Default::default)
}

/// What made the picture, which decides how it's saved.
pub(super) enum Target {
    /// A version's picture of an art request.
    Art { id: String, blocked: bool },
    /// A picture in Studio, saved in place.
    Studio,
    /// A piece's picture in a rigged character's scene (or the master it's cut from), edited in
    /// Characters › Pieces; saved as the piece's next picture (`scene/pieces/<piece>-e<n>.png`).
    Piece { id: String },
    /// A game picture shown in another tool (UI kit › Slices): looked at, never changed here.
    View,
}

fn stem(file: &Path) -> String {
    file.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("picture")
        .to_owned()
}

/// `<stem>.pic.json` beside the picture.
fn doc_file(file: &Path) -> PathBuf {
    file.with_file_name(format!("{}.pic.json", stem(file)))
}

/// The picture has a layered document beside it: it was changed in the picture editor.
#[must_use]
pub fn has_doc(file: &Path) -> bool {
    doc_file(file).is_file()
}

/// A design's format, sizes and versions, read from the document beside a picture (none when the
/// picture has no document or is a plain one-size picture).
#[must_use]
pub fn design_facts(file: &Path) -> Option<crate::studio::DesignFacts> {
    let doc: PicDoc = fsutil::read_json(&doc_file(file)).ok()?;
    let versions = doc
        .layers
        .iter()
        .map(|l| l.variants.len() + 1)
        .product::<usize>()
        * doc.langs.len().max(1);
    let sizes = doc.boards.len() + 1;
    (doc.format.is_some() || sizes > 1 || versions > 1).then(|| crate::studio::DesignFacts {
        format: doc.format.clone(),
        sizes: u32::try_from(sizes).unwrap_or(u32::MAX),
        versions: u32::try_from(versions).unwrap_or(u32::MAX),
    })
}

/// `<stem>.pic/` beside the picture.
pub(super) fn blob_dir(file: &Path) -> PathBuf {
    file.with_file_name(format!("{}.pic", stem(file)))
}

pub(super) fn target(project: &Project, image: &str) -> Result<(Target, PathBuf)> {
    if let Some(rest) = image.strip_prefix(".mosim/art/") {
        let id = art::id_of(project, rest)
            .ok_or_else(|| Error::NotFound(format!("art request for {image}")))?;
        let id = id.as_str();
        let req = art::get(project, id)?;
        if !req
            .versions
            .iter()
            .any(|v| v.images.iter().any(|i| i == image))
        {
            return Err(Error::NotFound(format!(
                "{image} in art request {id}'s versions"
            )));
        }
        let file = project.resolve(image)?;
        return Ok((
            Target::Art {
                id: id.to_owned(),
                blocked: req.status == "queued",
            },
            file,
        ));
    }
    if let Some(rest) = image.strip_prefix(".mosim/characters/") {
        let id = rest.split('/').next().unwrap_or_default();
        let file = project.resolve(image)?;
        if !crate::scene::path(project, id)
            .with_file_name("body.json")
            .is_file()
        {
            return Err(Error::NotFound(format!("rigged character {id}")));
        }
        if !is_png(&file) || !file.is_file() {
            return Err(bad(format!("{image} isn't a piece's PNG picture")));
        }
        return Ok((Target::Piece { id: id.to_owned() }, file));
    }
    if !image.starts_with(".mosim/") {
        let file = project.resolve(image)?;
        if crate::studio::kind_of(&file) != Some("image") || !file.is_file() {
            return Err(bad(format!("{image} isn't a picture")));
        }
        return Ok((Target::View, file));
    }
    let file = crate::studio::studio_file(project, image)?;
    if crate::studio::kind_of(&file) != Some("image") {
        return Err(bad(format!("{image} isn't a picture")));
    }
    Ok((Target::Studio, file))
}

fn is_png(file: &Path) -> bool {
    file.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("png"))
}

pub(super) fn blocked(t: &Target) -> Option<String> {
    match t {
        Target::Art { blocked: true, .. } => Some("a redraw is queued".to_owned()),
        Target::View => Some("it's a game file, shown here only".to_owned()),
        _ => None,
    }
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn size_of(file: &Path) -> Result<(u32, u32)> {
    let s = imagesize::size(file).map_err(|e| bad(format!("can't read the picture: {e}")))?;
    let w = u32::try_from(s.width).unwrap_or(0).min(super::MAX_SIDE);
    let h = u32::try_from(s.height).unwrap_or(0).min(super::MAX_SIDE);
    if w == 0 || h == 0 {
        return Err(bad("the picture has no size"));
    }
    Ok((w, h))
}

/// The document as stored, or the one it starts as: the picture alone.
pub(super) fn load(image: &str, file: &Path) -> Result<PicDoc> {
    let at = doc_file(file);
    if at.is_file() {
        return Ok(fsutil::read_json(&at)?);
    }
    let (w, h) = size_of(file)?;
    Ok(PicDoc::of_picture(image, file_name(image), w, h))
}

fn state(
    project: &Project,
    image: &str,
    file: &Path,
    doc: PicDoc,
    h: &History,
    t: &Target,
) -> PicState {
    PicState {
        image: image.to_owned(),
        doc,
        rev: h.rev,
        steps: h.undo.iter().map(|s| s.label.clone()).collect(),
        redo: h.redo.iter().rev().map(|s| s.label.clone()).collect(),
        blobs: project.relative(&blob_dir(file)).unwrap_or_default(),
        blocked: blocked(t),
        jobs: super::ai::jobs_of(file),
    }
    .seen(project)
}

/// The last change number of every picture opened or changed since Mosim started, by
/// project root and picture, so an open editor knows when someone else (an agent, an AI job)
/// changed its picture.
fn seen_revs() -> &'static Mutex<HashMap<PathBuf, std::collections::BTreeMap<String, u64>>> {
    static R: OnceLock<Mutex<HashMap<PathBuf, std::collections::BTreeMap<String, u64>>>> =
        OnceLock::new();
    R.get_or_init(Default::default)
}

impl PicState {
    fn seen(self, project: &Project) -> Self {
        seen_revs()
            .lock()
            .expect("picture revs")
            .entry(project.root().to_path_buf())
            .or_default()
            .insert(self.image.clone(), self.rev);
        self
    }
}

/// Every picture's change number (see [`PicState::rev`]) since Mosim started.
#[must_use]
pub fn revs(project: &Project) -> std::collections::BTreeMap<String, u64> {
    seen_revs()
        .lock()
        .expect("picture revs")
        .get(project.root())
        .cloned()
        .unwrap_or_default()
}

/// Marks a change outside the document (an AI job started or ended): the change number goes up.
pub(super) fn bump(project: &Project, image: &str, file: &Path) {
    let rev = {
        let mut all = histories().lock().expect("picture history");
        let h = all.entry(doc_file(file)).or_default();
        h.rev += 1;
        h.rev
    };
    seen_revs()
        .lock()
        .expect("picture revs")
        .entry(project.root().to_path_buf())
        .or_default()
        .insert(image.to_owned(), rev);
}

/// Every file the document points at is there.
fn check_files(project: &Project, file: &Path, doc: &PicDoc) -> Result<()> {
    let dir = blob_dir(file);
    for h in doc.blobs() {
        if !dir.join(format!("{h}.blob")).is_file() {
            return Err(Error::NotFound(format!("blob {h}")));
        }
    }
    let paths = doc
        .layers
        .iter()
        .filter_map(|l| match &l.source {
            LayerSource::Picture { src, .. } => Some(src.as_str()),
            _ => None,
        })
        .chain(doc.patch_srcs());
    for src in paths {
        if !src.starts_with("blob:") && !project.resolve(src)?.is_file() {
            return Err(Error::NotFound(src.to_owned()));
        }
    }
    Ok(())
}

/// Clears blobs nothing points at (the document and its undo steps).
fn sweep(file: &Path, doc: &PicDoc, h: &History) {
    let mut keep: HashSet<&str> = doc.blobs().into_iter().collect();
    for s in h.undo.iter().chain(&h.redo) {
        keep.extend(s.doc.blobs());
    }
    for e in std::fs::read_dir(blob_dir(file))
        .into_iter()
        .flatten()
        .flatten()
    {
        let name = e.file_name();
        let Some(hash) = name.to_str().and_then(|n| n.strip_suffix(".blob")) else {
            continue;
        };
        if !keep.contains(hash) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// A picture's document and undo state. Nothing is written until it changes.
pub fn open(project: &Project, image: &str) -> Result<PicState> {
    let (t, file) = target(project, image)?;
    let doc = load(image, &file)?;
    let mut all = histories().lock().expect("picture history");
    let h = all.entry(doc_file(&file)).or_default();
    if !h.swept && doc_file(&file).is_file() {
        sweep(&file, &doc, h);
        h.swept = true;
    }
    Ok(state(project, image, &file, doc, h, &t))
}

/// Applies ops as one undo step (`label` names it; default from the first op), saves the
/// document and answers the new state.
pub fn apply_ops(
    project: &Project,
    image: &str,
    ops: &[PicOp],
    label: Option<&str>,
) -> Result<PicState> {
    let (t, file) = target(project, image)?;
    if let Some(why) = blocked(&t) {
        return Err(bad(format!("{image} can't be changed now: {why}")));
    }
    let mut all = histories().lock().expect("picture history");
    let before = load(image, &file)?;
    let mut after = apply_all(&before, ops)?;
    check_files(project, &file, &after)?;
    let h = all.entry(doc_file(&file)).or_default();
    if after != before {
        after.unsaved = true;
        fsutil::write_json(&doc_file(&file), &after)?;
        let label = label
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map_or_else(|| describe(&before, ops), str::to_owned);
        h.undo.push(Step { doc: before, label });
        if h.undo.len() > UNDO_LIMIT {
            h.undo.remove(0);
        }
        h.redo.clear();
        h.rev += 1;
    }
    Ok(state(project, image, &file, after, h, &t))
}

/// Steps back (`redo = false`) or forward `steps` times.
pub fn undo(project: &Project, image: &str, redo: bool, steps: u32) -> Result<PicState> {
    let (t, file) = target(project, image)?;
    let mut all = histories().lock().expect("picture history");
    let mut now = load(image, &file)?;
    let h = all.entry(doc_file(&file)).or_default();
    let mut moved = false;
    for _ in 0..steps.max(1) {
        let next = if redo { h.redo.pop() } else { h.undo.pop() };
        let Some(step) = next else { break };
        let back = Step {
            doc: now,
            label: step.label.clone(),
        };
        if redo {
            h.undo.push(back);
        } else {
            h.redo.push(back);
        }
        now = step.doc;
        moved = true;
    }
    if moved {
        fsutil::write_json(&doc_file(&file), &now)?;
        h.rev += 1;
    }
    Ok(state(project, image, &file, now, h, &t))
}

fn hash_of(bytes: &[u8]) -> String {
    let d = Sha256::digest(bytes);
    d.iter().take(12).fold(String::new(), |mut s, b| {
        use std::fmt::Write as _;
        let _ = write!(s, "{b:02x}");
        s
    })
}

pub(super) fn put(dir: &Path, bytes: &[u8]) -> Result<String> {
    let hash = hash_of(bytes);
    let at = dir.join(format!("{hash}.blob"));
    if !at.is_file() {
        fsutil::write_atomic(&at, bytes)?;
    }
    Ok(hash)
}

/// Stores PNGs (painted tiles, masks, pictures) with the picture's document; answers their
/// names (hashes), in order, for [`PicOp::SetTiles`] and `blob:` pictures.
pub fn put_blobs(project: &Project, image: &str, pngs: &[Vec<u8>]) -> Result<Vec<String>> {
    let (t, file) = target(project, image)?;
    if let Some(why) = blocked(&t) {
        return Err(bad(format!("{image} can't be changed now: {why}")));
    }
    let dir = blob_dir(&file);
    pngs.iter()
        .map(|png| {
            if png.len() > MAX_BLOB || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Err(bad("a blob must be a PNG under 64 MB"));
            }
            put(&dir, png)
        })
        .collect()
}

/// Copies every picture a layer points at by path into the blobs (so changing that file never
/// changes this picture). Answers the paths changed, to fix the undo steps the same way.
fn keep_originals(
    project: &Project,
    file: &Path,
    doc: &mut PicDoc,
) -> Result<HashMap<String, String>> {
    let dir = blob_dir(file);
    let mut moved: HashMap<String, String> = HashMap::new();
    for src in picture_srcs(doc) {
        if src.starts_with("blob:") {
            continue;
        }
        let blob = if let Some(b) = moved.get(src.as_str()) {
            String::clone(b)
        } else {
            let path = project.resolve(src)?;
            let bytes = std::fs::read(&path).map_err(|e| mosim_project::Error::io(&path, e))?;
            let b = format!("blob:{}", put(&dir, &bytes)?);
            moved.insert(src.clone(), b.clone());
            b
        };
        *src = blob;
    }
    Ok(moved)
}

/// Every picture a layer points at, its versions and sizes too (game renders stay live).
fn picture_srcs(doc: &mut PicDoc) -> Vec<&mut String> {
    let mut out = Vec::new();
    let (layers, patches) = {
        let PicDoc { layers, boards, .. } = doc;
        let mut patches: Vec<&mut serde_json::Value> = Vec::new();
        for b in boards.iter_mut() {
            patches.extend(b.patches.values_mut());
        }
        (layers, patches)
    };
    for l in layers.iter_mut() {
        if let LayerSource::Picture { src, .. } = &mut l.source {
            out.push(src);
        }
        for v in &mut l.variants {
            if let Some(serde_json::Value::String(s)) = v.patch.pointer_mut("/source/src") {
                out.push(s);
            }
        }
    }
    for p in patches {
        if let Some(serde_json::Value::String(s)) = p.pointer_mut("/source/src") {
            out.push(s);
        }
    }
    out
}

fn repoint(doc: &mut PicDoc, moved: &HashMap<String, String>) {
    for src in picture_srcs(doc) {
        if let Some(b) = moved.get(src.as_str()) {
            src.clone_from(b);
        }
    }
}

/// Saves the picture the editor drew from the document (`png`): over it, or with `name` as a
/// new picture (an art request's next version, a Studio picture beside it, a piece's next
/// picture named by the piece). The document goes with it; a Save as leaves the old picture as
/// it was saved. Answers the saved picture's state.
pub fn save(
    project: &Project,
    image: &str,
    png: &[u8],
    name: Option<&str>,
    note: &str,
) -> Result<PicState> {
    let (t, file) = target(project, image)?;
    if let Some(why) = blocked(&t) {
        return Err(bad(format!("{image} can't be saved now: {why}")));
    }
    let name = name.map(str::trim).filter(|n| !n.is_empty());
    if matches!(t, Target::Piece { .. }) && name.is_none() {
        return Err(bad(
            "a piece's picture is saved as its next picture: name the piece",
        ));
    }
    let mut all = histories().lock().expect("picture history");
    let mut doc = load(image, &file)?;
    let moved = keep_originals(project, &file, &mut doc)?;
    let made = match (&t, name) {
        (Target::Art { id, .. }, None) => art::save_over(project, id, image, png)?,
        (Target::Art { id, .. }, Some(n)) => {
            art::save_version(project, id, image, png, note, Some(n))?
        }
        (Target::Studio, n) => crate::studio::save_picture(project, image, png, n)?,
        (Target::Piece { id }, Some(piece)) => {
            let rel = crate::scene::save_piece_image(project, id, piece, png)?;
            format!(".mosim/characters/{id}/{rel}")
        }
        (Target::Piece { .. } | Target::View, _) => {
            return Err(bad(format!("{image} can't be saved here")));
        }
    };
    let to = project.resolve(&made)?;
    let (t2, _) = target(project, &made)?;
    doc.unsaved = false;
    let old_doc = doc_file(&file);
    let new_doc = doc_file(&to);
    if new_doc == old_doc {
        fsutil::write_json(&new_doc, &doc)?;
        let h = all.entry(new_doc).or_default();
        // The picture shows this document now: every other step differs from it.
        for s in h.undo.iter_mut().chain(h.redo.iter_mut()) {
            repoint(&mut s.doc, &moved);
            s.doc.unsaved = true;
        }
        return Ok(state(project, &made, &to, doc, h, &t2));
    }
    // A new picture: its own document and blobs; the old one goes back to how it was saved.
    let (from, into) = (blob_dir(&file), blob_dir(&to));
    for hash in doc.blobs() {
        let src = from.join(format!("{hash}.blob"));
        let bytes = std::fs::read(&src).map_err(|e| mosim_project::Error::io(&src, e))?;
        fsutil::write_atomic(&into.join(format!("{hash}.blob")), &bytes)?;
    }
    fsutil::write_json(&new_doc, &doc)?;
    let back = all.remove(&old_doc).and_then(|h| {
        h.undo
            .into_iter()
            .rev()
            .find(|s| !s.doc.unsaved)
            .map(|s| s.doc)
    });
    match back {
        Some(mut d) => {
            repoint(&mut d, &moved);
            fsutil::write_json(&old_doc, &d)?;
        }
        None => {
            // No saved state known: an unsaved document goes, the picture is as it was saved.
            if fsutil::read_json::<PicDoc>(&old_doc).is_ok_and(|d| d.unsaved) {
                let _ = std::fs::remove_file(&old_doc);
            }
        }
    }
    let h = all.entry(new_doc).or_default();
    *h = History::default();
    Ok(state(project, &made, &to, doc, h, &t2))
}

fn export_kind(name: &str, bytes: &[u8]) -> bool {
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "webp" => bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

/// Writes exported files of a picture (PNG, JPEG or WebP, already drawn) into Studio's
/// `exports/` folder, replacing ones with the same name. Answers their paths.
pub fn export(project: &Project, image: &str, files: &[(String, Vec<u8>)]) -> Result<Vec<String>> {
    target(project, image)?;
    let dir = crate::studio::studio_dir(project).join(EXPORTS);
    if !dir.join("studio.json").is_file() {
        crate::studio::save(
            project,
            EXPORTS,
            &crate::studio::StudioMeta {
                name: Some("Exports".to_owned()),
                kind: Some("screenshots".to_owned()),
                ..crate::studio::StudioMeta::default()
            },
        )?;
    }
    let mut out = Vec::with_capacity(files.len());
    for (name, bytes) in files {
        let ok = !name.is_empty()
            && name.len() <= 120
            && !name.starts_with('.')
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '@'));
        if !ok || bytes.len() > MAX_BLOB || !export_kind(name, bytes) {
            return Err(bad(format!(
                "{name:?}: an export is a PNG, JPEG or WebP named with letters, digits, - _ . @"
            )));
        }
        let at = dir.join(name);
        fsutil::write_atomic(&at, bytes)?;
        out.push(project.relative(&at).unwrap_or_default());
    }
    // Which picture made each export, so deleting its work takes its exports too.
    let mut made = made_by(&dir);
    for (name, _) in files {
        made.insert(name.clone(), image.to_owned());
    }
    fsutil::write_json(&dir.join(MADE_BY), &made)?;
    Ok(out)
}

/// Studio's exports record which picture made each (`<file name>` → picture).
const MADE_BY: &str = "made-by.json";

fn made_by(exports: &Path) -> std::collections::BTreeMap<String, String> {
    fsutil::read_json(&exports.join(MADE_BY)).unwrap_or_default()
}

/// Deletes a design's work (`.mosim/studio/<work>/`): every picture in it, their layered
/// documents, pixels and history, and the files they exported to Studio's exports. Exports made
/// before Mosim recorded their picture go when their name starts with one of the work's
/// pictures' names and no other picture in Studio has that name.
pub fn delete_work(project: &Project, work: &str) -> Result<()> {
    let studio = crate::studio::studio_dir(project);
    let dir = studio.join(work);
    if !mosim_project::content::is_valid_id(work)
        || crate::studio::read(project, work).kind != "design"
        || !dir.join("studio.json").is_file()
    {
        return Err(Error::NotFound(format!("design work {work}")));
    }
    let inside = format!("{}/", project.relative(&dir).unwrap_or_default());
    let pictures: Vec<PathBuf> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| crate::studio::kind_of(p) == Some("image"))
        .collect();
    let mine: HashSet<String> = pictures.iter().map(|p| stem(p)).collect();
    // Picture names other works use too: their old, unrecorded exports can't be told apart.
    let shared: HashSet<String> = crate::studio::list(project)
        .iter()
        .filter(|w| w.id != work && w.id != EXPORTS)
        .flat_map(|w| w.media.iter().map(|m| stem(Path::new(&m.path))))
        .filter(|s| mine.contains(s))
        .collect();
    let exports = studio.join(EXPORTS);
    let mut made = made_by(&exports);
    let names: Vec<String> = std::fs::read_dir(&exports)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .filter(|n| n != MADE_BY && n != "studio.json")
        .collect();
    for name in names {
        let ours = match made.get(&name) {
            Some(by) => by.starts_with(&inside),
            None => mine.iter().filter(|s| !shared.contains(*s)).any(|s| {
                name.strip_prefix(s.as_str())
                    .is_some_and(|rest| rest.starts_with(['-', '.', '@']))
            }),
        };
        if ours {
            let _ = std::fs::remove_file(exports.join(&name));
            made.remove(&name);
        }
    }
    if exports.join(MADE_BY).is_file() {
        fsutil::write_json(&exports.join(MADE_BY), &made)?;
    }
    for p in &pictures {
        forget(p);
    }
    std::fs::remove_dir_all(&dir)
        .map_err(|e| Error::Invalid(format!("couldn't delete {work}: {e}")))
}

/// Removes a picture's document and blobs (the picture itself is being deleted).
pub fn forget(file: &Path) {
    let at = doc_file(file);
    histories().lock().expect("picture history").remove(&at);
    let _ = std::fs::remove_file(&at);
    let _ = std::fs::remove_dir_all(blob_dir(file));
}

/// A new design's document from a picture format and one of its templates (default its first),
/// at the format's first size with the other sizes as artboards; with no format an empty
/// 1920×1080 picture. Also answers the name it goes by when none is given.
fn fresh_doc(format: Option<&str>, template: Option<&str>) -> Result<(PicDoc, String)> {
    let Some(format) = format else {
        let doc = PicDoc {
            version: PIC_VERSION,
            width: 1920,
            height: 1080,
            background: None,
            smooth: true,
            layers: Vec::new(),
            unsaved: true,
            format: None,
            boards: Vec::new(),
            langs: Vec::new(),
        };
        return Ok((doc, "Picture".to_owned()));
    };
    let f = crate::studio::formats::picture(format)
        .ok_or_else(|| Error::NotFound(format!("picture format {format}")))?;
    let t = match template {
        Some(id) => f
            .templates
            .iter()
            .find(|t| t.id == id)
            .ok_or_else(|| Error::NotFound(format!("template {id} of {}", f.name)))?,
        None => f
            .templates
            .first()
            .ok_or_else(|| bad(format!("{} has no templates", f.name)))?,
    };
    let (main, rest) = f
        .sizes
        .split_first()
        .ok_or_else(|| bad(format!("{} has no sizes", f.name)))?;
    let boards = rest
        .iter()
        .map(|s| Artboard {
            id: s.id.clone(),
            name: s.name.clone(),
            width: s.width,
            height: s.height,
            patches: std::collections::BTreeMap::new(),
        })
        .collect();
    let doc = PicDoc {
        version: PIC_VERSION,
        width: main.width,
        height: main.height,
        background: t.background.clone(),
        smooth: true,
        layers: t.layers.clone(),
        unsaved: true,
        format: Some(f.id.clone()),
        boards,
        langs: Vec::new(),
    };
    Ok((doc, f.name.clone()))
}

/// Writes a new picture's document and a clear picture file of its size as `<stem>.png` in
/// `dir` (a free stem from `base`), and opens it.
fn write_new(project: &Project, dir: &Path, base: &str, doc: &PicDoc) -> Result<PicState> {
    super::validate(doc)?;
    let mut stem = base.to_owned();
    let mut n = 2;
    while dir.join(format!("{stem}.png")).exists() || dir.join(format!("{stem}.pic.json")).exists()
    {
        stem = format!("{base}-{n}");
        n += 1;
    }
    let file = dir.join(format!("{stem}.png"));
    let blank = crate::rig::png::encode(&crate::rig::png::Bitmap::blank(doc.width, doc.height))?;
    fsutil::write_atomic(&file, &blank)?;
    fsutil::write_json(&doc_file(&file), doc)?;
    open(project, &project.relative(&file).unwrap_or_default())
}

fn slug_or(title: &str, fallback: &str) -> String {
    Some(crate::util::slug(title))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback.to_owned())
}

/// Starts a new design in Studio (plan `studio-content`, Phase 3): a Studio project named
/// `name` (default the format's name) with one picture, laid out from one of the format's
/// templates (default its first) at its first size, the other sizes as artboards. With no
/// format it's an empty 1920×1080 picture. The picture file starts clear and is drawn on the
/// first save. Answers the design's state.
pub fn create(
    project: &Project,
    format: Option<&str>,
    template: Option<&str>,
    name: Option<&str>,
) -> Result<PicState> {
    let (doc, fallback) = fresh_doc(format, template)?;
    let title = name
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .unwrap_or(&fallback)
        .to_owned();
    let base = slug_or(&title, "design");
    let studio = crate::studio::studio_dir(project);
    let mut id = base.clone();
    let mut n = 2;
    while studio.join(&id).exists() {
        id = format!("{base}-{n}");
        n += 1;
    }
    crate::studio::save(
        project,
        &id,
        &crate::studio::StudioMeta {
            name: Some(title),
            kind: Some("design".to_owned()),
            ..crate::studio::StudioMeta::default()
        },
    )?;
    write_new(project, &studio.join(&id), &base, &doc)
}

/// What a picture added to a design's work starts as.
pub enum NewPage<'a> {
    /// Laid out from a picture format's template (default its first); no format = empty.
    Fresh {
        format: Option<&'a str>,
        template: Option<&'a str>,
    },
    /// A copy of another picture in Studio: its layers, sizes, versions and painted pixels (not
    /// its history or AI jobs).
    Copy { image: &'a str },
}

/// Adds another picture to a design's work (`.mosim/studio/<work>/`), like a new tab in a
/// picture editor: a set of store screenshots is one work with a picture per screen. Each has
/// its own layers, undo and exports. Named `name` (default the work's first picture's name,
/// numbered). Answers the new picture's state.
pub fn add(
    project: &Project,
    work: &str,
    page: &NewPage<'_>,
    name: Option<&str>,
) -> Result<PicState> {
    if !mosim_project::content::is_valid_id(work) || work == EXPORTS {
        return Err(bad(format!("{work:?} isn't a design's work")));
    }
    let dir = crate::studio::studio_dir(project).join(work);
    let meta = crate::studio::read(project, work);
    if !dir.join("studio.json").is_file() || meta.kind != "design" {
        return Err(Error::NotFound(format!("design work {work}")));
    }
    let (doc, from) = match page {
        NewPage::Fresh { format, template } => (fresh_doc(*format, *template)?.0, None),
        NewPage::Copy { image } => {
            let (t, file) = target(project, image)?;
            if !matches!(t, Target::Studio) || !has_doc(&file) {
                return Err(bad(format!("{image} isn't a picture made in Studio")));
            }
            let mut doc: PicDoc = fsutil::read_json(&doc_file(&file))?;
            doc.unsaved = true;
            (doc, Some(file))
        }
    };
    let title = name.map(str::trim).filter(|n| !n.is_empty());
    let base = match (title, &from) {
        (Some(t), _) => slug_or(t, "picture"),
        (None, Some(f)) => stem(f),
        (None, None) => slug_or(&meta.name, "picture"),
    };
    let state = write_new(project, &dir, &base, &doc)?;
    if let Some(from) = from {
        // The copy's pixels (blobs by content), without the original's AI jobs.
        let to = blob_dir(&project.resolve(&state.image)?);
        copy_blobs(&blob_dir(&from), &to)?;
        if from.is_file() {
            std::fs::copy(&from, project.resolve(&state.image)?).map_err(io)?;
        }
        return open(project, &state.image);
    }
    Ok(state)
}

fn copy_blobs(from: &Path, to: &Path) -> Result<()> {
    let Ok(list) = std::fs::read_dir(from) else {
        return Ok(());
    };
    std::fs::create_dir_all(to).map_err(io)?;
    for entry in list.flatten() {
        let path = entry.path();
        if path.is_file() {
            std::fs::copy(&path, to.join(entry.file_name())).map_err(io)?;
        }
    }
    Ok(())
}

#[allow(clippy::needless_pass_by_value)] // used as `map_err(io)`
fn io(e: std::io::Error) -> Error {
    Error::Invalid(format!("couldn't copy the picture: {e}"))
}
