//! Art requests (doc 08, Art): `.mosim/art/<id>/request.md` is one art agent request (frontmatter +
//! prompt) and `results/v<n>/` beside it holds what came back for each version. Mosim lists them,
//! writes new requests that know their slot, and bumps the version for a redraw. The drawing
//! itself is an art agent session (doc 10) that the coding agent starts with `mosim art start`:
//! images in `reference/` beside the request go to the art agent as attached images, and the
//! coding agent looks at what comes back before it uses it.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::releases::edit::yaml_scalar;
use crate::util::{parse_frontmatter, today};

const IMAGE_EXTS: [&str; 5] = ["png", "jpg", "jpeg", "webp", "gif"];

/// Where an image goes and what it is for. This is what stops "a moon card behind text".
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct ArtSlot {
    /// The screen or actor it is for (`ui:shop`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub r#for: Option<String>,
    /// The node it fills (`Panel`, `Header/Icon`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node: Option<String>,
    /// What sits on top of it (text, numbers, buttons), or "nothing".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub under: Option<String>,
    /// What the art must mean.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meaning: Option<String>,
}

impl ArtSlot {
    fn is_empty(&self) -> bool {
        self == &Self::default()
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Frontmatter {
    id: Option<String>,
    title: Option<String>,
    size: Option<serde_norway::Value>,
    slot: Option<ArtSlot>,
    version: Option<u32>,
    status: Option<String>,
    folder: Option<String>,
    target: Option<String>,
    created: Option<String>,
}

/// One version's results.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ArtVersion {
    pub version: u32,
    /// Project-relative image paths.
    pub images: Vec<String>,
    /// When the version is an edit made in the Art tab (`results/v<n>/edits.json`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub edit: Option<ArtEdit>,
}

/// An edit made by the old Art tab editor: which image it started from and the steps. Read once
/// to make the picture's document (`crate::picture`), which keeps the steps from then on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ArtEdit {
    /// Project-relative image the steps start from (always an unedited picture).
    pub from: String,
    /// Project-relative image the steps made.
    pub image: String,
    /// The steps (crop, turn, flip, adjust, background, size), as the Art tab wrote them.
    #[ts(type = "import(\"./serde_json/JsonValue\").JsonValue")]
    pub ops: serde_json::Value,
    /// One line: what the steps did.
    pub note: String,
}

/// Largest edited image accepted.
const MAX_EDIT_BYTES: usize = 64 * 1024 * 1024;

/// An art request with its results.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ArtRequest {
    pub id: String,
    /// Project-relative `request.md`.
    pub path: String,
    pub title: String,
    /// The prompt (the file's body).
    pub prompt: String,
    /// `[w, h]` in pixels, when the request says.
    pub size: Option<(u32, u32)>,
    pub slot: ArtSlot,
    /// The current version (a redraw bumps it; older results stay).
    pub version: u32,
    /// `queued`, `done` or `failed`.
    pub status: String,
    /// Grouping for the grid (`ui`, `icons`, `backgrounds`).
    pub folder: String,
    /// Where the packed image goes in the game's images folder (`ui/gem.png`).
    pub target: Option<String>,
    pub created: Option<String>,
    /// Project-relative images in `reference/` (style, layout, identity or edit target; the
    /// prompt names each one's role). The art agent gets them attached.
    pub references: Vec<String>,
    /// Newest first.
    pub versions: Vec<ArtVersion>,
    /// Last change (ms), for newest-first ordering.
    pub modified: f64,
}

/// A new request from the Art tab or the dock.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct NewArtRequest {
    /// Generated from the title when empty.
    pub id: String,
    pub title: String,
    pub prompt: String,
    pub size: Option<(u32, u32)>,
    pub slot: ArtSlot,
    pub folder: Option<String>,
    pub target: Option<String>,
}

fn art_dir(project: &Project) -> PathBuf {
    project.meta_dir().join("art")
}

fn parse_size(v: &serde_norway::Value) -> Option<(u32, u32)> {
    match v {
        serde_norway::Value::String(s) => {
            let (w, h) = s.split_once(['x', 'X', '×'])?;
            Some((w.trim().parse().ok()?, h.trim().parse().ok()?))
        }
        serde_norway::Value::Sequence(seq) if seq.len() == 2 => Some((
            u32::try_from(seq[0].as_u64()?).ok()?,
            u32::try_from(seq[1].as_u64()?).ok()?,
        )),
        serde_norway::Value::Number(n) => {
            let n = u32::try_from(n.as_u64()?).ok()?;
            Some((n, n))
        }
        _ => None,
    }
}

fn images_in(project: &Project, dir: &Path) -> Vec<String> {
    let mut out: Vec<String> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| IMAGE_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        })
        .filter_map(|p| project.relative(&p))
        .collect();
    out.sort();
    out
}

/// `results/v<n>/` folders, plus images loose in `results/` as version 1. Newest first.
fn versions(project: &Project, dir: &Path) -> Vec<ArtVersion> {
    let results = dir.join("results");
    let mut out: Vec<ArtVersion> = Vec::new();
    for entry in std::fs::read_dir(&results).into_iter().flatten().flatten() {
        let path = entry.path();
        let Some(n) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_prefix('v'))
            .and_then(|n| n.parse::<u32>().ok())
        else {
            continue;
        };
        if path.is_dir() {
            let images = images_in(project, &path);
            if !images.is_empty() {
                let edit = fsutil::read_json::<ArtEdit>(&path.join("edits.json")).ok();
                out.push(ArtVersion {
                    version: n,
                    images,
                    edit,
                });
            }
        }
    }
    let loose = images_in(project, &results);
    if !loose.is_empty() {
        match out.iter_mut().find(|v| v.version == 1) {
            Some(v) => v.images.extend(loose),
            None => out.push(ArtVersion {
                version: 1,
                images: loose,
                edit: None,
            }),
        }
    }
    out.sort_by_key(|v| std::cmp::Reverse(v.version));
    out
}

fn modified(path: &Path) -> f64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

/// Reads one request folder.
fn read(project: &Project, id: &str, dir: &Path) -> Result<ArtRequest> {
    let file = dir.join("request.md");
    let text = fsutil::read_to_string(&file)?;
    let (fm, body) = parse_frontmatter::<Frontmatter>(&text)
        .map_err(|e| Error::Invalid(format!("{}: {e}", file.display())))?;
    let body = body.trim();
    let versions = versions(project, dir);
    let version = fm
        .version
        .unwrap_or(1)
        .max(versions.first().map_or(1, |v| v.version));
    let has_current = versions.iter().any(|v| v.version == version);
    let status = match fm.status.as_deref() {
        Some("failed") => "failed",
        _ if has_current => "done",
        _ => "queued",
    };
    let title = fm
        .title
        .clone()
        .or_else(|| {
            body.lines()
                .find(|l| !l.trim().is_empty())
                .map(|l| l.trim_start_matches('#').trim().to_owned())
        })
        .unwrap_or_else(|| id.to_owned());
    let folder = fm.folder.clone().unwrap_or_else(|| {
        id.rsplit_once('/')
            .map_or_else(|| "other".to_owned(), |(f, _)| f.to_owned())
    });
    let results_mod = modified(&dir.join("results"));
    Ok(ArtRequest {
        id: fm.id.clone().unwrap_or_else(|| id.to_owned()),
        path: project.relative(&file).unwrap_or_default(),
        title,
        prompt: body.to_owned(),
        size: fm.size.as_ref().and_then(parse_size),
        slot: fm.slot.unwrap_or_default(),
        version,
        status: status.to_owned(),
        folder,
        target: fm.target,
        created: fm.created,
        references: images_in(project, &dir.join("reference")),
        versions,
        modified: modified(&file).max(results_mod),
    })
}

/// Every request, newest first. Folders without a readable `request.md` are skipped.
#[must_use]
pub fn list(project: &Project) -> Vec<ArtRequest> {
    let root = art_dir(project);
    let mut out = Vec::new();
    let mut stack = vec![root.clone()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if !path.is_dir() || path.file_name().is_some_and(|n| n == "results") {
                continue;
            }
            if path.join("request.md").is_file() {
                let id = fsutil::relative_slash(&root, &path).unwrap_or_default();
                match read(project, &id, &path) {
                    Ok(r) => out.push(r),
                    Err(err) => tracing::warn!(%err, "skipping art request"),
                }
            } else {
                stack.push(path);
            }
        }
    }
    out.sort_by(|a, b| b.modified.total_cmp(&a.modified).then(a.id.cmp(&b.id)));
    out
}

/// The request a file under `.mosim/art/` belongs to (`rest` is the path after it): its nearest
/// folder holding a `request.md`, since requests can sit in sub-folders (`studio/shot-1`).
#[must_use]
pub fn id_of(project: &Project, rest: &str) -> Option<String> {
    let root = art_dir(project);
    let parts: Vec<&str> = rest.split('/').collect();
    (1..parts.len()).rev().find_map(|n| {
        let id = parts[..n].join("/");
        let dir = fsutil::join_inside(&root, &id).ok()?;
        dir.join("request.md").is_file().then_some(id)
    })
}

/// One request by id.
pub fn get(project: &Project, id: &str) -> Result<ArtRequest> {
    let dir = fsutil::join_inside(&art_dir(project), id)?;
    if !dir.join("request.md").is_file() {
        return Err(Error::NotFound(format!("art request {id}")));
    }
    read(project, id, &dir)
}

fn id_from(title: &str) -> String {
    let mut id = String::new();
    for c in title.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            id.push(c);
        } else if !id.ends_with('-') && !id.is_empty() {
            id.push('-');
        }
    }
    let id = id.trim_end_matches('-');
    let id: String = id.chars().take(40).collect();
    id.trim_end_matches('-').to_owned()
}

fn render(
    req: &NewArtRequest,
    id: &str,
    version: u32,
    status: &str,
    created: &str,
    body: &str,
) -> String {
    let mut out = String::from("---\n");
    let _ = writeln!(out, "id: {}", yaml_scalar(id));
    if !req.title.is_empty() {
        let _ = writeln!(out, "title: {}", yaml_scalar(&req.title));
    }
    if let Some((w, h)) = req.size {
        let _ = writeln!(out, "size: {w}x{h}");
    }
    if let Some(folder) = req.folder.as_deref().filter(|f| !f.is_empty()) {
        let _ = writeln!(out, "folder: {}", yaml_scalar(folder));
    }
    if let Some(target) = req.target.as_deref().filter(|t| !t.is_empty()) {
        let _ = writeln!(out, "target: {}", yaml_scalar(target));
    }
    if !req.slot.is_empty() {
        out.push_str("slot:\n");
        for (key, value) in [
            ("for", &req.slot.r#for),
            ("node", &req.slot.node),
            ("under", &req.slot.under),
            ("meaning", &req.slot.meaning),
        ] {
            if let Some(v) = value.as_deref().filter(|v| !v.is_empty()) {
                let _ = writeln!(out, "  {key}: {}", yaml_scalar(v));
            }
        }
    }
    let _ = writeln!(out, "version: {version}");
    let _ = writeln!(out, "status: {status}");
    let _ = writeln!(out, "created: {created}");
    out.push_str("---\n\n");
    out.push_str(body.trim());
    out.push('\n');
    out
}

/// Writes a new request (status `queued`, version 1). Fails if the id is taken.
pub fn create(project: &Project, req: &NewArtRequest) -> Result<ArtRequest> {
    if req.prompt.trim().is_empty() {
        return Err(Error::Invalid("an art request needs a prompt".to_owned()));
    }
    let id = if req.id.trim().is_empty() {
        let from = if req.title.is_empty() {
            &req.prompt
        } else {
            &req.title
        };
        id_from(from)
    } else {
        req.id.trim().to_owned()
    };
    if id.is_empty() || !id.split('/').all(mosim_project::content::is_valid_id) {
        return Err(Error::Invalid(format!("{id:?} is not a valid art id")));
    }
    let dir = fsutil::join_inside(&art_dir(project), &id)?;
    if dir.join("request.md").exists() {
        return Err(Error::Invalid(format!("art request {id} already exists")));
    }
    let text = render(req, &id, 1, "queued", &today(), &req.prompt);
    fsutil::write_atomic(&dir.join("request.md"), text.as_bytes())?;
    read(project, &id, &dir)
}

/// Deletes a request with its references and every result. A copy already used in the game's
/// images folder stays.
pub fn delete(project: &Project, id: &str) -> Result<()> {
    let root = art_dir(project);
    let dir = fsutil::join_inside(&root, id)?;
    if !dir.join("request.md").is_file() {
        return Err(Error::NotFound(format!("art request {id}")));
    }
    std::fs::remove_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    // Drop folders the request leaves empty (`icons/` after its last icon).
    let mut parent = dir.parent();
    while let Some(p) = parent.filter(|p| *p != root && p.starts_with(&root)) {
        if std::fs::remove_dir(p).is_err() {
            break;
        }
        parent = p.parent();
    }
    Ok(())
}

/// A redraw: bumps the version, records what changes, and queues it. Old results stay.
pub fn revise(project: &Project, id: &str, change: &str) -> Result<ArtRequest> {
    let change = change.trim();
    if change.is_empty() {
        return Err(Error::Invalid("say what should change".to_owned()));
    }
    let current = get(project, id)?;
    let dir = fsutil::join_inside(&art_dir(project), id)?;
    let next = current.version + 1;
    let req = NewArtRequest {
        id: current.id.clone(),
        title: current.title.clone(),
        prompt: String::new(),
        size: current.size,
        slot: current.slot.clone(),
        folder: Some(current.folder.clone()).filter(|f| f != "other"),
        target: current.target.clone(),
    };
    let body = format!(
        "{}\n\n## v{next} · {}\n\n{change}",
        current.prompt.trim(),
        today()
    );
    let created = current.created.clone().unwrap_or_else(today);
    let text = render(&req, &current.id, next, "queued", &created, &body);
    fsutil::write_atomic(&dir.join("request.md"), text.as_bytes())?;
    read(project, id, &dir)
}

/// The request, when a PNG edit may be saved on it now.
fn editable(project: &Project, id: &str, png: &[u8]) -> Result<ArtRequest> {
    if png.len() > MAX_EDIT_BYTES || !png.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) {
        return Err(Error::Invalid(
            "an edited image must be a PNG under 64 MB".to_owned(),
        ));
    }
    let current = get(project, id)?;
    if current.status == "queued" {
        return Err(Error::Invalid(format!(
            "art request {id} isn't drawn yet: edit it when the art agent is done"
        )));
    }
    Ok(current)
}

/// Saves a picture over an image of a version (Save, not Save as): the same version, the picture
/// replaced (as `<stem>.png`; another format's file is removed). An old `edits.json` that made
/// the image is dropped: the picture's document (`<stem>.pic.json`) keeps its steps now.
/// Answers the image's path as saved.
pub fn save_over(project: &Project, id: &str, image: &str, png: &[u8]) -> Result<String> {
    let current = editable(project, id, png)?;
    let Some(version) = current
        .versions
        .iter()
        .find(|v| v.images.iter().any(|i| i == image))
    else {
        return Err(Error::NotFound(format!(
            "{image} in art request {id}'s results"
        )));
    };
    let old = project.resolve(image)?;
    let target = old.with_extension("png");
    let rel = project.relative(&target).unwrap_or_default();
    if target != old && version.images.contains(&rel) {
        return Err(Error::Invalid(format!(
            "{rel} already exists: save as a new version"
        )));
    }
    fsutil::write_atomic(&target, png)?;
    if target != old {
        std::fs::remove_file(&old).map_err(|e| mosim_project::Error::io(&old, e))?;
    }
    if version.edit.as_ref().is_some_and(|e| e.image == image) {
        let edits = target.with_file_name("edits.json");
        std::fs::remove_file(&edits).map_err(|e| mosim_project::Error::io(&edits, e))?;
    }
    Ok(rel)
}

/// Saves a picture made from `from` as the next version: the picture (PNG, named `name` or after
/// the source) beside copies of the source version's other images. The source version stays as
/// it was. Answers the new picture's path.
pub fn save_version(
    project: &Project,
    id: &str,
    from: &str,
    png: &[u8],
    note: &str,
    name: Option<&str>,
) -> Result<String> {
    let current = editable(project, id, png)?;
    let named = name
        .map(|n| {
            let n = n.trim();
            let n = n.strip_suffix(".png").unwrap_or(n);
            let ok = n.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
                && n.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
            if ok {
                Ok(n.to_owned())
            } else {
                Err(Error::Invalid(format!(
                    "{n:?} is not a file name: use letters, digits, - _ ."
                )))
            }
        })
        .transpose()?;
    let Some(source) = current
        .versions
        .iter()
        .find(|v| v.images.iter().any(|i| i == from))
    else {
        return Err(Error::NotFound(format!(
            "{from} in art request {id}'s results"
        )));
    };
    let dir = fsutil::join_inside(&art_dir(project), id)?;
    let next = current.version.max(source.version) + 1;
    let out = dir.join("results").join(format!("v{next}"));
    let stem = named.clone().unwrap_or_else(|| {
        Path::new(from)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("image")
            .to_owned()
    });
    let name = format!("{stem}.png");
    for image in &source.images {
        if image == from {
            continue;
        }
        let src = project.root().join(image);
        let Some(file) = src.file_name() else {
            continue;
        };
        if file.to_str() == Some(name.as_str()) {
            if named.is_some() {
                return Err(Error::Invalid(format!(
                    "v{} already has an image named {name}",
                    source.version
                )));
            }
            continue;
        }
        let bytes = std::fs::read(&src).map_err(|e| mosim_project::Error::io(&src, e))?;
        fsutil::write_atomic(&out.join(file), &bytes)?;
    }
    fsutil::write_atomic(&out.join(&name), png)?;
    let note = note.trim();
    let req = NewArtRequest {
        id: current.id.clone(),
        title: current.title.clone(),
        prompt: String::new(),
        size: current.size,
        slot: current.slot.clone(),
        folder: Some(current.folder.clone()).filter(|f| f != "other"),
        target: current.target.clone(),
    };
    let body = format!(
        "{}\n\n## v{next} · {} (edited in Mosim)\n\nFrom v{} {}: {}",
        current.prompt.trim(),
        today(),
        source.version,
        Path::new(from)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(from),
        if note.is_empty() { "edited" } else { note }
    );
    let created = current.created.clone().unwrap_or_else(today);
    let text = render(&req, &current.id, next, "done", &created, &body);
    fsutil::write_atomic(&dir.join("request.md"), text.as_bytes())?;
    Ok(project.relative(&out.join(&name)).unwrap_or_default())
}

/// Copies reference images into the request's `reference/` folder (same names overwrite).
pub fn add_references(
    project: &Project,
    id: &str,
    files: Vec<(String, Vec<u8>)>,
) -> Result<ArtRequest> {
    let dir = fsutil::join_inside(&art_dir(project), id)?;
    if !dir.join("request.md").is_file() {
        return Err(Error::NotFound(format!("art request {id}")));
    }
    let mut checked = Vec::with_capacity(files.len());
    for (name, bytes) in files {
        let ext = Path::new(&name)
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();
        let stem = Path::new(&name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        if !IMAGE_EXTS.contains(&ext.as_str()) || stem.starts_with('.') || stem.is_empty() {
            return Err(Error::Invalid(format!(
                "{name:?} is not an image reference"
            )));
        }
        checked.push((stem.to_owned(), bytes));
    }
    for (file, bytes) in checked {
        fsutil::write_atomic(&dir.join("reference").join(file), &bytes)?;
    }
    read(project, id, &dir)
}

/// What a drawing session is asked: the task line and the attachments (the request, then its
/// references, which a harness that can attach images sends as images).
#[must_use]
pub fn draw_task(req: &ArtRequest) -> (String, Vec<String>) {
    let mut task = format!(
        "Draw art request `{id}` v{v}: {title}. Read `{path}`. Save the images to `.mosim/art/{id}/results/v{v}/` (PNG, transparent background unless it says otherwise; the file names it lists). \
         That folder is what Mosim's Art tab shows: the user and the agent that wrote the request review it there, so put nothing anywhere else. \
         Use your image generation; don't draw with SVG or scripts, and don't resize or fix images with code. Make every file it lists before you finish, unless it says to stop after some first. If you can't make one, say which and why.",
        id = req.id,
        v = req.version,
        title = req.title,
        path = req.path
    );
    if !req.references.is_empty() {
        let _ = write!(
            task,
            " Its references are in `.mosim/art/{}/reference/` (also attached as images); the request says what each is for.",
            req.id
        );
    }
    let mut attachments = vec![req.path.clone()];
    attachments.extend(req.references.iter().cloned());
    (task, attachments)
}

/// A change asked in the Art tab's dock: the next version for the art agent to make from one image.
#[derive(Debug, Clone, PartialEq)]
pub struct ArtChange {
    /// The request at its new version (`queued`).
    pub request: ArtRequest,
    /// What the art agent is told: the image, the change, and where to save.
    pub task: String,
    /// The image to change first (the art agent gets it attached), then the request and its references.
    pub attachments: Vec<String>,
}

/// Opens the next version of a request for a change the art agent makes to `image` (one of its results;
/// the newest version's first image when unset): the change goes into `request.md` like a
/// redraw, and the task says where the changed picture goes. Old versions stay.
pub fn change(project: &Project, id: &str, image: Option<&str>, change: &str) -> Result<ArtChange> {
    let change = change.trim();
    if change.is_empty() {
        return Err(Error::Invalid("say what should change".to_owned()));
    }
    let current = get(project, id)?;
    let source = match image {
        Some(image) => current
            .versions
            .iter()
            .find(|v| v.images.iter().any(|i| i == image))
            .ok_or_else(|| Error::NotFound(format!("{image} in art request {id}'s results")))?,
        None => current.versions.first().ok_or_else(|| {
            Error::Invalid(format!(
                "art request {id} has nothing drawn yet: ask for it to be drawn first"
            ))
        })?,
    };
    let image = image
        .or_else(|| source.images.first().map(String::as_str))
        .unwrap_or_default()
        .to_owned();
    let next = current.version.max(source.version) + 1;
    let file = Path::new(&image)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("image.png")
        .to_owned();
    let stem = Path::new(&file)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("image");
    let req = NewArtRequest {
        id: current.id.clone(),
        title: current.title.clone(),
        prompt: String::new(),
        size: current.size,
        slot: current.slot.clone(),
        folder: Some(current.folder.clone()).filter(|f| f != "other"),
        target: current.target.clone(),
    };
    let body = format!(
        "{}\n\n## v{next} · {} (changed by the art agent)\n\nFrom v{} {file}: {change}",
        current.prompt.trim(),
        today(),
        source.version,
    );
    let created = current.created.clone().unwrap_or_else(today);
    let text = render(&req, &current.id, next, "queued", &created, &body);
    let dir = fsutil::join_inside(&art_dir(project), id)?;
    fsutil::write_atomic(&dir.join("request.md"), text.as_bytes())?;
    let request = read(project, id, &dir)?;
    let task = format!(
        "Change `{image}` (art request `{id}`, v{from}): {change}\n\n\
         Start from that image (it is attached; look at it again if you can't see it) and change only what is asked: \
         keep its subject, framing, size, style and background as they are. `{path}` says what it is for. \
         Save the changed picture as `.mosim/art/{id}/results/v{next}/{stem}.png` (PNG, same size; real transparency where the original has it). \
         That folder is what Mosim's Art tab shows, so put nothing anywhere else. \
         Use your image generation with the image as the base; don't draw with SVG or scripts. \
         Say in a line what you changed, or what you couldn't and why.",
        from = source.version,
        path = request.path,
    );
    let mut attachments = vec![image, request.path.clone()];
    attachments.extend(request.references.iter().cloned());
    Ok(ArtChange {
        request,
        task,
        attachments,
    })
}

/// A PNG with an alpha channel (RGBA, grey + alpha, or a `tRNS` chunk).
#[must_use]
pub fn png_has_alpha(bytes: &[u8]) -> bool {
    matches!(bytes.get(25), Some(4 | 6)) || bytes.windows(4).any(|w| w == b"tRNS")
}

/// One image `use_results` copied.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Used {
    /// Project-relative result it came from.
    pub from: String,
    /// Project-relative copy.
    pub to: String,
    /// A PNG that came back without alpha (`key` removes its flat background).
    pub opaque: bool,
}

/// Copies the current version's images into `to` (a project-relative folder), keeping their
/// names; results are never moved or changed. `only` limits it to these file names.
pub fn use_results(project: &Project, id: &str, to: &str, only: &[String]) -> Result<Vec<Used>> {
    let req = get(project, id)?;
    let images: Vec<String> = req
        .versions
        .iter()
        .find(|v| v.version == req.version)
        .map(|v| v.images.clone())
        .unwrap_or_default();
    if images.is_empty() {
        return Err(Error::Invalid(format!(
            "{id} v{} has no images yet (mosim art wait {id})",
            req.version
        )));
    }
    let folder = fsutil::join_inside(project.root(), to)?;
    let mut out = Vec::new();
    for image in images {
        let src = project.root().join(&image);
        let Some(name) = src.file_name().and_then(|n| n.to_str()).map(str::to_owned) else {
            continue;
        };
        if !only.is_empty() && !only.iter().any(|o| o == &name) {
            continue;
        }
        let bytes = std::fs::read(&src).map_err(|e| mosim_project::Error::io(&src, e))?;
        let opaque = name.to_ascii_lowercase().ends_with(".png") && !png_has_alpha(&bytes);
        let dest = folder.join(&name);
        fsutil::write_atomic(&dest, &bytes)?;
        out.push(Used {
            from: image,
            to: project.relative(&dest).unwrap_or_default(),
            opaque,
        });
    }
    if out.is_empty() {
        return Err(Error::Invalid(format!(
            "{id} has none of {}",
            only.join(", ")
        )));
    }
    Ok(out)
}

/// Sets a request's status (`queued`, `failed`) as its drawing session moves.
pub fn set_status(project: &Project, id: &str, status: &str) -> Result<ArtRequest> {
    let dir = fsutil::join_inside(&art_dir(project), id)?;
    set_field(&dir.join("request.md"), "status", status)?;
    read(project, id, &dir)
}

/// Replaces (or adds) one top-level `key: value` line in a request's frontmatter.
fn set_field(file: &Path, key: &str, value: &str) -> Result<()> {
    let text = fsutil::read_to_string(file)?;
    let line = format!("{key}: {value}");
    let prefix = format!("{key}:");
    let (fm, body) = crate::util::split_frontmatter(&text);
    let updated = match fm {
        Some(fm) => {
            let mut lines: Vec<String> = fm
                .lines()
                .filter(|l| !l.starts_with(&prefix))
                .map(str::to_owned)
                .collect();
            lines.push(line);
            format!(
                "---\n{}\n---\n{}",
                lines.join("\n").trim(),
                body.trim_start_matches('\n')
            )
        }
        None => format!("---\n{line}\n---\n{text}"),
    };
    fsutil::write_atomic(file, updated.as_bytes()).map_err(Into::into)
}

/// Deletes one image of a request: a result (`results/v<n>/…`) or a reference. A version left
/// with no images goes with its edit record; when that was the current version, the newest one
/// left becomes current.
pub fn delete_image(project: &Project, id: &str, image: &str) -> Result<ArtRequest> {
    let dir = fsutil::join_inside(&art_dir(project), id)?;
    let req = get(project, id)?;
    let in_version = req
        .versions
        .iter()
        .find(|v| v.images.iter().any(|i| i == image));
    if in_version.is_none() && !req.references.iter().any(|i| i == image) {
        return Err(Error::NotFound(format!("{image} in art request {id}")));
    }
    let path = fsutil::join_inside(project.root(), image)?;
    std::fs::remove_file(&path).map_err(|e| mosim_project::Error::io(&path, e))?;
    if let Some(v) = in_version {
        let folder = dir.join("results").join(format!("v{}", v.version));
        if v.edit.as_ref().is_some_and(|e| e.image == image) {
            let _ = std::fs::remove_file(folder.join("edits.json"));
        }
        crate::picture::forget(&path);
        if v.images.len() == 1 && folder.is_dir() {
            std::fs::remove_dir_all(&folder).map_err(|e| mosim_project::Error::io(&folder, e))?;
        }
        if v.images.len() == 1 && v.version == req.version {
            let newest = versions(project, &dir).first().map_or(1, |n| n.version);
            set_field(&dir.join("request.md"), "version", &newest.to_string())?;
        }
    }
    read(project, id, &dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        (dir, project)
    }

    #[test]
    fn a_change_opens_the_next_version_for_the_art_agent() {
        let (_dir, project) = project();
        let req = create(
            &project,
            &NewArtRequest {
                title: "Gem".into(),
                prompt: "A gem.".into(),
                ..NewArtRequest::default()
            },
        )
        .unwrap();
        assert!(change(&project, &req.id, None, "bluer").is_err());
        let v1 = project.meta_dir().join("art/gem/results/v1");
        std::fs::create_dir_all(&v1).unwrap();
        std::fs::write(v1.join("gem.jpg"), b"jpg").unwrap();
        assert!(change(&project, &req.id, None, " ").is_err());
        assert!(change(&project, &req.id, Some(".mosim/art/gem/x.png"), "bluer").is_err());
        let out = change(&project, &req.id, None, "bluer").unwrap();
        assert_eq!(
            (out.request.version, out.request.status.as_str()),
            (2, "queued")
        );
        assert!(out.request.prompt.contains("From v1 gem.jpg: bluer"));
        assert!(out.task.contains(".mosim/art/gem/results/v2/gem.png"));
        assert_eq!(
            out.attachments,
            vec![
                ".mosim/art/gem/results/v1/gem.jpg".to_owned(),
                ".mosim/art/gem/request.md".to_owned()
            ]
        );
    }

    #[test]
    fn an_edit_is_the_next_version_and_keeps_the_rest() {
        let (_dir, project) = project();
        let req = create(
            &project,
            &NewArtRequest {
                title: "Board".into(),
                prompt: "A board.".into(),
                ..NewArtRequest::default()
            },
        )
        .unwrap();
        let v1 = project.meta_dir().join("art/board/results/v1");
        std::fs::create_dir_all(&v1).unwrap();
        std::fs::write(v1.join("a.jpg"), b"jpg").unwrap();
        std::fs::write(v1.join("b.png"), b"png").unwrap();
        let png = [137u8, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3];
        let from = ".mosim/art/board/results/v1/a.jpg";
        assert!(save_version(&project, &req.id, from, b"nope", "x", None).is_err());
        let made = save_version(&project, &req.id, from, &png, "flipped", None).unwrap();
        assert_eq!(made, ".mosim/art/board/results/v2/a.png");
        let out = get(&project, &req.id).unwrap();
        assert_eq!(out.version, 2);
        assert_eq!(out.status, "done");
        assert_eq!(
            out.versions[0].images,
            vec![
                ".mosim/art/board/results/v2/a.png".to_owned(),
                ".mosim/art/board/results/v2/b.png".to_owned()
            ]
        );
        assert!(out.prompt.contains("## v2"));
        assert!(out.prompt.contains("flipped"));
        assert!(save_version(&project, &req.id, ".mosim/art/board/x.png", &png, "", None).is_err());

        // Save over an original: a PNG in place of the JPEG; an old edit's steps are dropped.
        std::fs::write(
            v1.join("edits.json"),
            r#"{"from":"x","image":".mosim/art/board/results/v1/a.jpg","ops":{},"note":""}"#,
        )
        .unwrap();
        let over = save_over(&project, &req.id, from, &png).unwrap();
        assert_eq!(over, ".mosim/art/board/results/v1/a.png");
        assert!(!v1.join("a.jpg").exists());
        assert!(!v1.join("edits.json").exists());
        let b = ".mosim/art/board/results/v1/b.png";
        assert!(save_over(&project, &req.id, b, &png).is_ok());

        // Save as, named.
        let made = save_version(&project, &req.id, b, &png, "", Some("cart-2.png")).unwrap();
        assert_eq!(made, ".mosim/art/board/results/v3/cart-2.png");
        assert!(save_version(&project, &req.id, b, &png, "", Some("../x")).is_err());
        assert!(save_version(&project, &req.id, b, &png, "", Some("a.png")).is_err());
    }
}
