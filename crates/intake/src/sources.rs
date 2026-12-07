//! Sources (doc 15, Bring): what the user brought, each with a record in `.mosim/reference/<id>/`.
//! Mosim only notes it (dropped files and folders by path, links by URL): the study agent reads
//! it, brings what the game needs into `.mosim/`, and decodes on demand (`mosim ref decode <id>`,
//! [`scan`]). A folder the agent puts in `.mosim/reference/` is listed as a source too.
//!
//! Downloaded and uploaded files are untrusted: tools get paths as arguments, run with the
//! source folder as their only input, and nothing from a source is ever executed.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use mosim_engine::util::{estimate_tokens, slug};
use mosim_engine::{Error, Result};
use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::bank;
use crate::text;

/// Names a source id can't take (folders of the intake itself).
const RESERVED: &[&str] = &["cards", "intake", "in", "digests"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum SourceKind {
    /// What the user wants to make, in their words.
    Idea,
    /// Plan docs: `.md .txt .pdf .docx`.
    Doc,
    Image,
    Video,
    /// A store page, web game, wiki, video page.
    Link,
    /// An app binary (`.apk .ipa .exe .zip`…).
    App,
    /// A dropped folder (a study, docs, an unpacked app), read where it is.
    Folder,
    Other,
}

/// What a link points at, by host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum LinkKind {
    Store,
    Video,
    Wiki,
    Web,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum StepStatus {
    Pending,
    Running,
    Ok,
    Failed,
    /// Not built yet or not possible for this source; `detail` says what to do instead.
    Skipped,
}

/// One tool step of a source's scan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SourceStep {
    pub name: String,
    pub status: StepStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub detail: Option<String>,
    /// Tools ([`crate::tools`] ids) it couldn't run without; Start offers to install them.
    #[serde(default)]
    pub needs: Vec<String>,
}

/// A finding card on Scan: what a source gave, grouped (`Docs`, `Art`, `Not read`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Finding {
    pub group: String,
    pub title: String,
    pub lines: Vec<String>,
    /// A project file that shows the find is real (an image, a digest).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sample: Option<String>,
    /// Areas it is evidence for.
    #[serde(default)]
    pub areas: Vec<String>,
}

/// One digest: a capped section of a source's text, what agents read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Digest {
    /// Project-relative path.
    pub file: String,
    pub heading: String,
    /// The section's cite anchor (`doc:<source>#<slug>`).
    pub slug: String,
    pub tokens: u32,
    pub areas: Vec<String>,
    /// Bank questions a doc section speaks to (from the route job's `routes.json`).
    #[serde(default)]
    pub questions: Vec<String>,
}

impl Digest {
    /// A section of the source's own text (`digests/NN-<slug>.md`), not a system, area or read
    /// digest made by tools.
    #[must_use]
    pub fn is_text(&self) -> bool {
        self.file.rsplit_once("/digests/").is_some_and(|(_, name)| {
            !name.contains('/') && name.starts_with(|c: char| c.is_ascii_digit())
        })
    }
}

/// `.mosim/reference/<id>/source.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Source {
    pub id: String,
    pub kind: SourceKind,
    /// Shown on its row: a file name, a page title, "Idea".
    pub name: String,
    /// The URL or file name it came from.
    pub origin: String,
    /// Where a dropped file or folder is on disk: noted, never copied by Mosim.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub link: Option<LinkKind>,
    pub added: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bytes: Option<u64>,
    /// Inputs inside the source folder (`in/pitch.pdf`), project-relative.
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub steps: Vec<SourceStep>,
    #[serde(default)]
    pub findings: Vec<Finding>,
    #[serde(default)]
    pub digests: Vec<Digest>,
    #[serde(default)]
    pub scanned: bool,
    /// Apps and web games: the engine and what it uses (`Unity 2022.3 IL2CPP + Luban tables`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub engine: Option<String>,
    /// Contact sheets and screenshots (project-relative), for Scan, Look and the vision read.
    #[serde(default)]
    pub media: Vec<String>,
    /// Another source this one made (a store page's downloaded app, its trailer).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub made: Vec<String>,
    /// A link's game on each store (doc 21, resolve), and the copies fetched so far.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub app: Option<crate::fetch::AppRef>,
}

impl Source {
    /// The cite prefix for this source (`doc:pitch-pdf`, `idea`).
    #[must_use]
    pub fn cite(&self) -> String {
        match self.kind {
            SourceKind::Idea => "idea".to_owned(),
            SourceKind::Link => format!("link:{}", self.id),
            SourceKind::Image => format!("image:{}", self.id),
            SourceKind::App | SourceKind::Other => format!("app:{}", self.id),
            SourceKind::Video => format!("video:{}", self.id),
            SourceKind::Doc => format!("doc:{}", self.id),
            SourceKind::Folder => format!("folder:{}", self.id),
        }
    }

    /// Whether a tool has read it (`mosim ref decode`): it has steps of its own.
    #[must_use]
    pub fn decoded(&self) -> bool {
        !self.steps.is_empty()
    }

    /// Digest tokens that are evidence for an area.
    #[must_use]
    pub fn evidence(&self, area: &str) -> u32 {
        self.digests
            .iter()
            .filter(|d| d.areas.iter().any(|a| a == area))
            .map(|d| d.tokens)
            .sum()
    }
}

/// `.mosim/reference/`: every source, the cards and `intake.json`.
#[must_use]
pub fn reference_dir(project: &Project) -> PathBuf {
    project.meta_dir().join("reference")
}

pub(crate) fn source_dir(project: &Project, id: &str) -> PathBuf {
    reference_dir(project).join(id)
}

#[must_use]
pub fn rel(project: &Project, path: &Path) -> String {
    project
        .relative(path)
        .unwrap_or_else(|| path.display().to_string())
}

/// Every source, oldest first.
#[must_use]
pub fn list(project: &Project) -> Vec<Source> {
    let Ok(entries) = std::fs::read_dir(reference_dir(project)) else {
        return Vec::new();
    };
    let mut out: Vec<Source> = entries
        .flatten()
        .filter_map(|e| {
            let dir = e.path();
            if let Ok(s) = fsutil::read_json(&dir.join("source.json")) {
                return Some(s);
            }
            unrecorded(project, &dir)
        })
        .collect();
    out.sort_by(|a, b| a.added.total_cmp(&b.added).then_with(|| a.id.cmp(&b.id)));
    out
}

pub fn load(project: &Project, id: &str) -> Result<Source> {
    let dir = source_dir(project, id);
    let path = dir.join("source.json");
    if !path.is_file() {
        return unrecorded(project, &dir).ok_or_else(|| Error::NotFound(format!("source {id}")));
    }
    Ok(fsutil::read_json(&path)?)
}

/// A folder in `.mosim/reference/` with no `source.json` (the agent brought it in): listed as a
/// folder source as it is.
fn unrecorded(project: &Project, dir: &Path) -> Option<Source> {
    let name = dir.file_name()?.to_str()?.to_owned();
    if !dir.is_dir() || name.starts_with('.') || RESERVED.contains(&name.as_str()) {
        return None;
    }
    let tables = crate::tables::db_path(dir).is_file();
    let mut s = new_source(
        name.clone(),
        if tables {
            SourceKind::App
        } else {
            SourceKind::Folder
        },
        &name,
        "",
    );
    s.files = vec![rel(project, dir)];
    s.scanned = true;
    s.added = std::fs::metadata(dir)
        .and_then(|m| m.created())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
    Some(s)
}

pub fn save(project: &Project, source: &Source) -> Result<()> {
    let dir = source_dir(project, &source.id);
    fsutil::write_json(&dir.join("source.json"), source)?;
    ensure_gitignore(project);
    Ok(())
}

/// Inputs can be gigabytes; they stay out of git. Digests, text and cards are small and kept.
fn ensure_gitignore(project: &Project) {
    let path = reference_dir(project).join(".gitignore");
    if !path.is_file() {
        let _ = fsutil::write_atomic(
            &path,
            b"# Inputs (apps, videos, uploads), decoder output and indexes stay local.\n*/in/\n*/raw/\n*/index/\n*/media/frames/\n",
        );
    }
}

/// Removes a source and everything it made.
pub fn forget(project: &Project, id: &str) -> Result<()> {
    if id.is_empty() || id.contains(['/', '\\', '.']) {
        return Err(Error::Invalid(format!("bad source id {id:?}")));
    }
    let dir = source_dir(project, id);
    if !dir.is_dir() {
        return Err(Error::NotFound(format!("source {id}")));
    }
    std::fs::remove_dir_all(&dir).map_err(|e| Error::Invalid(format!("{}: {e}", dir.display())))
}

fn unique_id(project: &Project, base: &str) -> String {
    let mut base = slug(base);
    base.truncate(40);
    let base = base.trim_end_matches('-').to_owned();
    let base = if base.is_empty() || RESERVED.contains(&base.as_str()) {
        format!("source-{base}").trim_end_matches('-').to_owned()
    } else {
        base
    };
    let mut id = base.clone();
    let mut n = 2;
    while source_dir(project, &id).exists() {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

fn new_source(id: String, kind: SourceKind, name: &str, origin: &str) -> Source {
    Source {
        id,
        kind,
        name: name.to_owned(),
        origin: origin.to_owned(),
        path: None,
        link: None,
        added: mosim_engine::sessions::now(),
        bytes: None,
        files: Vec::new(),
        steps: Vec::new(),
        findings: Vec::new(),
        digests: Vec::new(),
        scanned: false,
        engine: None,
        media: Vec::new(),
        made: Vec::new(),
        app: None,
    }
}

// ---------------------------------------------------------------------------------------------
// Bring

/// Sorts free text into links (one per line or word that is a URL) and the idea (the rest).
#[must_use]
pub fn split_input(text: &str) -> (Vec<String>, String) {
    let mut urls = Vec::new();
    let mut idea = Vec::new();
    for line in text.lines() {
        let mut kept = Vec::new();
        for word in line.split_whitespace() {
            let w = word.trim_matches(|c: char| matches!(c, '<' | '>' | '(' | ')' | ',' | '"'));
            if (w.starts_with("http://") || w.starts_with("https://")) && w.len() > 10 {
                urls.push(w.to_owned());
            } else {
                kept.push(word);
            }
        }
        idea.push(kept.join(" "));
    }
    (urls, idea.join("\n").trim().to_owned())
}

/// Local files and folders named in typed text (`/Users/me/study`, `~/docs/gdd.pdf`) that exist,
/// so a path written into the idea comes in as a source too. The words stay in the idea.
#[must_use]
pub fn local_paths(text: &str) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    for word in text.split_whitespace() {
        let w = word
            .trim_matches(|c: char| matches!(c, '<' | '>' | '(' | ')' | ',' | '"' | '\'' | '`'));
        let w = w.strip_suffix('.').unwrap_or(w);
        let path = match w.strip_prefix("~/") {
            Some(rest) => match dirs::home_dir() {
                Some(home) => home.join(rest),
                None => continue,
            },
            None if w.starts_with('/') && w.len() > 1 => PathBuf::from(w),
            None => continue,
        };
        if path.exists() && !out.contains(&path) {
            out.push(path);
        }
    }
    out
}

/// Saves the idea (one per project; adding again replaces its words).
pub fn add_idea(project: &Project, text: &str) -> Result<Source> {
    let text = text.trim();
    if text.is_empty() {
        return Err(Error::Invalid("say what you want to make".to_owned()));
    }
    let mut source = list(project)
        .into_iter()
        .find(|s| s.kind == SourceKind::Idea)
        .unwrap_or_else(|| new_source("idea".to_owned(), SourceKind::Idea, "Idea", "you"));
    let file = source_dir(project, &source.id).join("in/idea.md");
    fsutil::write_atomic(&file, format!("{text}\n").as_bytes())?;
    source.files = vec![rel(project, &file)];
    source.bytes = Some(text.len() as u64);
    source.scanned = false;
    // An idea needs no tools: read it right away.
    scan_idea(project, &mut source)?;
    save(project, &source)?;
    Ok(source)
}

/// What a link's host says it is.
#[must_use]
pub fn link_kind(url: &str) -> LinkKind {
    let host = host_of(url);
    let path = url.to_ascii_lowercase();
    if [
        "play.google.com",
        "apps.apple.com",
        "store.steampowered.com",
        "itch.io",
    ]
    .iter()
    .any(|h| host == *h || host.ends_with(&format!(".{h}")))
    {
        LinkKind::Store
    } else if ["youtube.com", "youtu.be", "twitch.tv", "vimeo.com"]
        .iter()
        .any(|h| host == *h || host.ends_with(&format!(".{h}")))
        || [".mp4", ".webm", ".mov", ".m4v"]
            .iter()
            .any(|e| path.split(['?', '#']).next().unwrap_or("").ends_with(e))
    {
        LinkKind::Video
    } else if host.contains("fandom.com") || host.contains("wiki") || path.contains("/wiki/") {
        LinkKind::Wiki
    } else {
        LinkKind::Web
    }
}

pub(crate) fn host_of(url: &str) -> String {
    url.split("://")
        .nth(1)
        .unwrap_or(url)
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default()
        .split('@')
        .next_back()
        .unwrap_or_default()
        .split(':')
        .next()
        .unwrap_or_default()
        .trim_start_matches("www.")
        .to_ascii_lowercase()
}

/// Notes a link; the agent opens it, or decodes it ([`scan`]) when it needs the app or video.
pub fn add_url(project: &Project, url: &str) -> Result<Source> {
    let url = url.trim();
    if !(url.starts_with("https://") || url.starts_with("http://"))
        || url.contains(char::is_whitespace)
    {
        return Err(Error::Invalid(format!("{url:?} is not a web link")));
    }
    if let Some(existing) = list(project).into_iter().find(|s| s.origin == url) {
        return Ok(existing);
    }
    let host = host_of(url);
    let base = match url.split("id=").nth(1) {
        // Store ids read better than the host (`com.zjcs.android.us`).
        Some(id) if host == "play.google.com" => id.split('&').next().unwrap_or(id).to_owned(),
        _ => {
            let tail = url
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .filter(|t| !t.contains(&host) && t.len() > 2)
                .unwrap_or_default();
            format!("{host} {tail}")
        }
    };
    let mut source = new_source(unique_id(project, &base), SourceKind::Link, &host, url);
    source.link = Some(link_kind(url));
    source.scanned = true;
    save(project, &source)?;
    Ok(source)
}

/// What a file is, by extension and its first bytes (never by name alone for apps).
#[must_use]
pub fn file_kind(name: &str, head: &[u8]) -> SourceKind {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    let zip = head.starts_with(b"PK\x03\x04");
    match ext.as_str() {
        "md" | "markdown" | "txt" | "pdf" | "docx" => SourceKind::Doc,
        "png" | "jpg" | "jpeg" | "webp" | "gif" => SourceKind::Image,
        "mp4" | "mov" | "webm" | "mkv" | "m4v" => SourceKind::Video,
        "apk" | "xapk" | "apks" | "aab" | "ipa" | "exe" | "zip" | "app" | "pck" | "pak" => {
            SourceKind::App
        }
        _ if zip => SourceKind::App,
        _ if head.starts_with(b"%PDF") => SourceKind::Doc,
        _ if head.starts_with(b"\x89PNG") || head.starts_with(b"\xff\xd8\xff") => SourceKind::Image,
        _ => SourceKind::Other,
    }
}

/// Makes a source for an upload and returns where its bytes go (`in/<name>`).
pub fn create_upload(project: &Project, name: &str) -> Result<(Source, PathBuf)> {
    let name = Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|n| !n.is_empty() && !n.starts_with('.'))
        .ok_or_else(|| Error::Invalid(format!("bad file name {name:?}")))?
        .to_owned();
    let stem = name.rsplit_once('.').map_or(name.as_str(), |(s, _)| s);
    let ext = name.rsplit_once('.').map(|(_, e)| e).unwrap_or_default();
    let id = unique_id(project, &format!("{stem} {ext}"));
    let dest = source_dir(project, &id).join("in").join(&name);
    std::fs::create_dir_all(dest.parent().unwrap_or(project.root()))
        .map_err(|e| Error::Invalid(format!("{}: {e}", dest.display())))?;
    let source = new_source(id, SourceKind::Other, &name, &name);
    Ok((source, dest))
}

/// Finishes an upload (or a copied local file): sorts it and saves its record.
pub fn finish_upload(project: &Project, mut source: Source, dest: &Path) -> Result<Source> {
    let mut head = [0u8; 16];
    let n = std::fs::File::open(dest)
        .and_then(|mut f| std::io::Read::read(&mut f, &mut head))
        .unwrap_or(0);
    source.kind = file_kind(&source.name, &head[..n]);
    source.bytes = std::fs::metadata(dest).ok().map(|m| m.len());
    source.files = vec![rel(project, dest)];
    source.steps = Vec::new();
    // Nothing to wait for: it is read when the agent asks (`mosim ref decode`).
    source.scanned = true;
    save(project, &source)?;
    Ok(source)
}

/// Copies a local file in as a source (files a decode makes, like a store page's app).
pub fn add_path(project: &Project, path: &Path) -> Result<Source> {
    if !path.is_file() {
        return Err(Error::NotFound(path.display().to_string()));
    }
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_owned();
    let (source, dest) = create_upload(project, &name)?;
    std::fs::copy(path, &dest).map_err(|e| Error::Invalid(format!("{}: {e}", path.display())))?;
    finish_upload(project, source, &dest)
}

/// Moves a fetched app file in as a new app source (`<base>` names it: `critters android`).
/// Moved, not copied: fetches can be gigabytes.
pub fn add_fetched(
    project: &Project,
    file: &Path,
    base: &str,
    name: &str,
    origin: &str,
) -> Result<Source> {
    let file_name = file
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("app")
        .to_owned();
    let id = unique_id(project, base);
    let dest = source_dir(project, &id).join("in").join(&file_name);
    std::fs::create_dir_all(dest.parent().unwrap_or(project.root()))
        .map_err(|e| Error::Invalid(format!("{}: {e}", dest.display())))?;
    if std::fs::rename(file, &dest).is_err() {
        std::fs::copy(file, &dest)
            .map_err(|e| Error::Invalid(format!("{}: {e}", file.display())))?;
        let _ = std::fs::remove_file(file);
    }
    let source = new_source(id, SourceKind::App, name, origin);
    finish_upload(project, source, &dest)
}

/// Moves a fetched web build (a folder) in as a new app source, read like an unpacked app.
pub fn add_fetched_dir(
    project: &Project,
    dir: &Path,
    base: &str,
    name: &str,
    origin: &str,
) -> Result<Source> {
    let id = unique_id(project, base);
    let dest = source_dir(project, &id).join("in").join("site");
    std::fs::create_dir_all(dest.parent().unwrap_or(project.root()))
        .map_err(|e| Error::Invalid(format!("{}: {e}", dest.display())))?;
    // Both are under `.mosim/reference/`, so a rename always works.
    std::fs::rename(dir, &dest).map_err(|e| Error::Invalid(format!("{}: {e}", dir.display())))?;
    let mut source = new_source(id, SourceKind::App, name, origin);
    source.bytes = Some(
        crate::stamp::walk(&dest)
            .iter()
            .filter_map(|p| std::fs::metadata(p).ok())
            .map(|m| m.len())
            .sum(),
    );
    source.files = vec![rel(project, &dest)];
    // Nothing to wait for: it is read when the agent asks (`mosim ref decode`).
    source.scanned = true;
    save(project, &source)?;
    Ok(source)
}

/// Docs that make a folder with app files a study to read, not a build to tear down.
const FOLDER_DOCS_MIN: usize = 10;

/// Notes a dropped file or folder where it is: nothing is copied or read. The study agent
/// brings in what the game needs. The same path again is the same source.
pub fn add_dropped(project: &Project, path: &Path) -> Result<Source> {
    let path = std::path::absolute(path)
        .map_err(|e| Error::Invalid(format!("{}: {e}", path.display())))?;
    if !path.exists() {
        return Err(Error::NotFound(path.display().to_string()));
    }
    if path.is_dir() && !has_visible(&path) && !has_visible(&path.join(".mosim")) {
        return Err(Error::Invalid(format!("{} has no files", path.display())));
    }
    let shown = path.display().to_string();
    if let Some(existing) = list(project)
        .into_iter()
        .find(|s| s.path.as_deref() == Some(shown.as_str()) || s.origin == shown)
    {
        return Ok(existing);
    }
    let name = if path.is_dir() {
        folder_label(&path)
    } else {
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_owned()
    };
    let (id, kind) = if path.is_dir() {
        (unique_id(project, &name), SourceKind::Folder)
    } else {
        let mut head = [0u8; 16];
        let n = std::fs::File::open(&path)
            .and_then(|mut f| std::io::Read::read(&mut f, &mut head))
            .unwrap_or(0);
        let stem = name.rsplit_once('.').map_or(name.as_str(), |(s, _)| s);
        let ext = name.rsplit_once('.').map(|(_, e)| e).unwrap_or_default();
        (
            unique_id(project, &format!("{stem} {ext}")),
            file_kind(&name, &head[..n]),
        )
    };
    let mut source = new_source(id, kind, &name, &shown);
    if path.is_file() {
        source.bytes = std::fs::metadata(&path).ok().map(|m| m.len());
    }
    source.path = Some(shown);
    source.scanned = true;
    save(project, &source)?;
    Ok(source)
}

/// Where a source's input is on disk: the path it was noted at, else its files in
/// `.mosim/reference/<id>/`.
#[must_use]
pub fn input_path(project: &Project, source: &Source) -> Option<PathBuf> {
    if let Some(path) = &source.path {
        return Some(PathBuf::from(path));
    }
    project.resolve(source.files.first()?).ok()
}

/// Whether a folder has anything at its top that isn't hidden or `node_modules`.
fn has_visible(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_ok_and(|entries| {
        entries.flatten().any(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            !name.starts_with('.') && name != "node_modules"
        })
    })
}

/// Folders outside the project that sources point at (a dropped folder, a dropped file's
/// folder), for agents to read in place.
#[must_use]
pub fn read_dirs(project: &Project) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    for s in list(project) {
        let Some(path) = s.path.as_deref().map(Path::new) else {
            continue;
        };
        let dir = if path.is_dir() {
            Some(path)
        } else {
            path.parent()
        };
        if let Some(dir) = dir.filter(|d| d.is_dir() && !d.starts_with(project.root())) {
            if !out.iter().any(|o| dir.starts_with(o)) {
                out.retain(|o| !o.starts_with(dir));
                out.push(dir.to_path_buf());
            }
        }
    }
    out
}

/// Whether a folder file is one a teardown keeps raw (under `raw/` or `in/`).
fn is_raw(rel: &Path) -> bool {
    rel.components()
        .any(|c| matches!(c.as_os_str().to_str(), Some("raw" | "in")))
}

/// What a dropped file or folder holds on disk (`mosim ref status`).
#[derive(Debug, Clone, Default, Serialize)]
pub struct DiskSize {
    pub files: usize,
    pub bytes: u64,
    /// `.md`/`.txt` files outside `raw/` and `in/`.
    pub docs: usize,
    /// About how many tokens those docs are.
    pub doc_tokens: u32,
}

/// A dropped file or folder's size where it is; `None` for sources that aren't on disk.
#[must_use]
pub fn disk_size(project: &Project, source: &Source) -> Option<DiskSize> {
    let path = &input_path(project, source)?;
    let files = if path.is_dir() {
        folder_files(path)
    } else if path.is_file() {
        vec![path.clone()]
    } else {
        return None;
    };
    let mut size = DiskSize {
        files: files.len(),
        ..DiskSize::default()
    };
    let mut doc_bytes = 0;
    for f in &files {
        let len = std::fs::metadata(f).map_or(0, |m| m.len());
        size.bytes += len;
        if is_plain_text(f) && !f.strip_prefix(path).is_ok_and(is_raw) {
            size.docs += 1;
            doc_bytes += len;
        }
    }
    size.doc_tokens = u32::try_from(doc_bytes / 4).unwrap_or(u32::MAX);
    Some(size)
}

/// Whether a file is text an agent reads as is (`.md`, `.txt`).
#[must_use]
pub fn is_plain_text(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "md" | "markdown" | "txt"))
}

/// What a folder is called as a source: its name, or for a hidden one (`.mosim`) its parent's.
fn folder_label(dir: &Path) -> String {
    let name = |p: &Path| p.file_name().and_then(|n| n.to_str()).map(str::to_owned);
    match name(dir) {
        Some(n) if !n.starts_with('.') => n,
        n => {
            let parent = dir.parent().and_then(name).unwrap_or_default();
            let own = n.unwrap_or_default();
            [parent.as_str(), own.trim_start_matches('.')]
                .iter()
                .filter(|s| !s.is_empty())
                .copied()
                .collect::<Vec<_>>()
                .join(" ")
        }
    }
    .chars()
    .filter(|c| !matches!(c, '/' | '\\'))
    .collect::<String>()
    .trim()
    .to_owned()
}

/// A folder's `.md`/`.txt` files as one text (each under a `# <path>` heading), leaving out
/// what a teardown keeps raw (`raw/`, `in/`), and how many went in.
fn folder_docs_text(dir: &Path, files: &[PathBuf]) -> (String, usize) {
    let mut docs: Vec<(&Path, &PathBuf)> = files
        .iter()
        .filter_map(|f| Some((f.strip_prefix(dir).ok()?, f)))
        .filter(|(rel, _)| !is_raw(rel) && is_plain_text(rel))
        .collect();
    docs.sort_by_key(|(rel, _)| (rel.components().count(), rel.to_path_buf()));
    let mut text = String::new();
    let mut count = 0;
    for (rel, file) in docs {
        let Ok(body) = std::fs::read_to_string(file) else {
            continue;
        };
        if body.trim().is_empty() {
            continue;
        }
        let _ = writeln!(text, "# {}\n", rel.to_string_lossy().replace('\\', "/"));
        for line in body.lines() {
            // The file's own headings sit one level under its path.
            if line.starts_with('#') {
                text.push('#');
            }
            text.push_str(line);
            text.push('\n');
        }
        text.push('\n');
        count += 1;
    }
    (text, count)
}

/// A folder's files, without hidden ones (`.git`, `.DS_Store`) or `node_modules`.
fn folder_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = crate::stamp::walk(dir)
        .into_iter()
        .filter(|f| {
            f.strip_prefix(dir).is_ok_and(|rel| {
                rel.components().all(|c| {
                    let c = c.as_os_str().to_string_lossy();
                    !c.starts_with('.') && c != "node_modules"
                })
            })
        })
        .collect();
    files.sort();
    files
}

// ---------------------------------------------------------------------------------------------
// Scan

pub(crate) fn step(name: &str, status: StepStatus, detail: impl Into<String>) -> SourceStep {
    let detail = detail.into();
    SourceStep {
        name: name.to_owned(),
        status,
        detail: (!detail.is_empty()).then_some(detail),
        needs: Vec::new(),
    }
}

/// A step that couldn't run because a tool isn't installed.
pub(crate) fn needs_tool(name: &str, tool: &str, detail: impl Into<String>) -> SourceStep {
    SourceStep {
        needs: vec![tool.to_owned()],
        ..step(name, StepStatus::Skipped, detail)
    }
}

/// Marks a source's steps as running (shown before the tools finish).
pub fn mark_running(project: &Project, id: &str) -> Result<Source> {
    let mut source = load(project, id)?;
    for s in &mut source.steps {
        if s.status == StepStatus::Pending {
            s.status = StepStatus::Running;
        }
    }
    save(project, &source)?;
    Ok(source)
}

/// How a decode goes; the agent chooses (`mosim ref decode --wiki-pages`).
#[derive(Debug, Clone, Copy)]
pub struct Decode {
    /// Same-site wiki pages to follow from a wiki link (its output says how many it left).
    pub wiki_pages: usize,
}

impl Default for Decode {
    fn default() -> Self {
        Self { wiki_pages: 30 }
    }
}

/// [`decode`] with the defaults.
pub fn scan(project: &Project, id: &str) -> Result<Source> {
    decode(project, id, Decode::default())
}

/// Decodes a source on demand (`mosim ref decode`): its 0-token steps write digests, tables,
/// media and findings into `.mosim/reference/<id>/`. Dropped files and folders are read in place.
pub fn decode(project: &Project, id: &str, opts: Decode) -> Result<Source> {
    let mut source = load(project, id)?;
    let previous = std::mem::take(&mut source.findings);
    match source.kind {
        SourceKind::Folder => scan_folder(project, &mut source)?,
        SourceKind::Idea => scan_idea(project, &mut source)?,
        SourceKind::Doc => scan_doc(project, &mut source)?,
        SourceKind::Image => scan_image(project, &mut source),
        SourceKind::Link => scan_link(project, &mut source, opts)?,
        SourceKind::App | SourceKind::Other => {
            let input = first_file(project, &source)?;
            if input.is_file() {
                crate::teardown::scan_app(project, &mut source, &input);
            } else if input.is_dir() {
                // A dropped folder: already unpacked.
                let files = crate::stamp::walk(&input).len();
                let detail = format!(
                    "a folder: {files} files · {}, read as is",
                    human_bytes(source.bytes.unwrap_or_default())
                );
                let steps = vec![step("unpack", StepStatus::Ok, detail)];
                crate::teardown::scan_files(project, &mut source, &input, steps);
            } else {
                not_read(&mut source);
            }
        }
        SourceKind::Video => {
            let input = first_file(project, &source)?;
            if input.is_file() {
                crate::teardown::scan_video(project, &mut source, &input, Vec::new(), false);
            } else if !source.media.is_empty() {
                // Frames were made and the video deleted: nothing to redo.
                source.findings = previous;
            } else {
                not_read(&mut source);
            }
        }
    }
    source.scanned = true;
    save(project, &source)?;
    Ok(source)
}

fn first_file(project: &Project, source: &Source) -> Result<PathBuf> {
    if let Some(path) = &source.path {
        return Ok(PathBuf::from(path));
    }
    let file = source
        .files
        .first()
        .ok_or_else(|| Error::Invalid(format!("{} has no file", source.id)))?;
    Ok(project.resolve(file)?)
}

/// A dropped folder, read where it is: with app files (an unpacked app, a web build) it is torn
/// down like one; else its docs become one text, split by heading.
fn scan_folder(project: &Project, source: &mut Source) -> Result<()> {
    let dir = first_file(project, source)?;
    if !dir.is_dir() {
        not_read_finding(source, "The folder is gone");
        source.steps = vec![step(
            "read",
            StepStatus::Failed,
            format!("{} is gone", dir.display()),
        )];
        return Ok(());
    }
    let files = folder_files(&dir);
    let (text, count) = folder_docs_text(&dir, &files);
    // A folder with docs (a study, a plan) is read as docs, whatever data sits beside them;
    // only a build (app files, hardly any docs) is torn down like an unpacked app.
    let app = count < FOLDER_DOCS_MIN
        && files.iter().any(|f| {
            !matches!(
                file_kind(
                    f.file_name().and_then(|n| n.to_str()).unwrap_or_default(),
                    &[]
                ),
                SourceKind::Doc | SourceKind::Image | SourceKind::Video
            )
        });
    if app {
        let detail = format!("a folder: {}, read in place", plural(files.len(), "file"));
        let steps = vec![step("unpack", StepStatus::Ok, detail)];
        crate::teardown::scan_files(project, source, &dir, steps);
        return Ok(());
    }
    if count == 0 {
        source.steps = vec![step(
            "read docs",
            StepStatus::Skipped,
            "no .md or .txt files",
        )];
        not_read_finding(source, "No docs in it");
        return Ok(());
    }
    let label = source.name.clone();
    write_text(project, source, &text, &label)?;
    let words = text.split_whitespace().count();
    let areas = covered(source);
    source.steps = vec![
        step(
            "read docs",
            StepStatus::Ok,
            format!("{} · {words} words", plural(count, "doc")),
        ),
        step(
            "split by heading",
            StepStatus::Ok,
            plural(source.digests.len(), "section"),
        ),
    ];
    source.findings = vec![Finding {
        group: "Docs".to_owned(),
        title: label,
        lines: vec![
            format!(
                "{} · {words} words · {}",
                plural(count, "doc"),
                plural(source.digests.len(), "section")
            ),
            coverage_line(&areas),
        ],
        sample: source.digests.first().map(|d| d.file.clone()),
        areas,
    }];
    Ok(())
}

fn scan_idea(project: &Project, source: &mut Source) -> Result<()> {
    let text = std::fs::read_to_string(first_file(project, source)?).unwrap_or_default();
    write_text(project, source, &text, "Idea")?;
    let words = text.split_whitespace().count();
    let areas = covered(source);
    source.steps = vec![step("save", StepStatus::Ok, format!("{words} words"))];
    source.findings = vec![Finding {
        group: "Idea".to_owned(),
        title: "Your idea".to_owned(),
        lines: vec![clip(text.trim(), 140), coverage_line(&areas)],
        sample: source.digests.first().map(|d| d.file.clone()),
        areas,
    }];
    source.scanned = true;
    Ok(())
}

fn scan_doc(project: &Project, source: &mut Source) -> Result<()> {
    let path = first_file(project, source)?;
    let ext = source
        .name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    if ext == "pdf" && crate::tools::locate("pdftotext").is_none() {
        source.steps = vec![
            needs_tool(
                "extract text",
                "pdftotext",
                "Reading PDFs needs pdftotext. Install it from Start, or upload the doc as .md or .txt.",
            ),
            step("split by heading", StepStatus::Skipped, ""),
        ];
        not_read_finding(source, "Waiting for pdftotext");
        return Ok(());
    }
    let extracted = match ext.as_str() {
        "pdf" => pdf_text(&path),
        "docx" => docx_text(&path),
        _ => std::fs::read(&path)
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .map_err(|e| e.to_string()),
    };
    let text = match extracted {
        Ok(text) if !text.trim().is_empty() => text,
        Ok(_) => {
            source.steps = vec![
                step(
                    "extract text",
                    StepStatus::Failed,
                    "no text in it (a scan? export it with text)",
                ),
                step("split by heading", StepStatus::Skipped, ""),
            ];
            not_read_finding(source, "No text found");
            return Ok(());
        }
        Err(why) => {
            source.steps = vec![
                step("extract text", StepStatus::Failed, why),
                step("split by heading", StepStatus::Skipped, ""),
            ];
            not_read_finding(source, "Text could not be read");
            return Ok(());
        }
    };
    let stem = source
        .name
        .rsplit_once('.')
        .map_or(source.name.as_str(), |(s, _)| s)
        .to_owned();
    write_text(project, source, &text, &stem)?;
    let words = text.split_whitespace().count();
    let areas = covered(source);
    source.steps = vec![
        step("extract text", StepStatus::Ok, format!("{words} words")),
        step(
            "split by heading",
            StepStatus::Ok,
            format!("{} sections", source.digests.len()),
        ),
    ];
    let missing: Vec<&str> = bank::AREAS
        .iter()
        .filter(|a| !areas.iter().any(|x| x == a.id))
        .map(|a| a.name)
        .collect();
    let mut lines = vec![format!(
        "{words} words · {}",
        plural(source.digests.len(), "section")
    )];
    lines.push(coverage_line(&areas));
    if !missing.is_empty() && !areas.is_empty() {
        lines.push(format!("nothing on {}", missing.join(", ").to_lowercase()));
    }
    source.findings = vec![Finding {
        group: "Docs".to_owned(),
        title: source.name.clone(),
        lines,
        sample: source.digests.first().map(|d| d.file.clone()),
        areas,
    }];
    Ok(())
}

fn scan_image(project: &Project, source: &mut Source) {
    let Ok(path) = first_file(project, source) else {
        not_read(source);
        return;
    };
    match imagesize::size(&path) {
        Ok(size) => {
            let orient = if size.height > size.width {
                "portrait"
            } else {
                "landscape"
            };
            source.steps = vec![step(
                "measure",
                StepStatus::Ok,
                format!("{}×{} {orient}", size.width, size.height),
            )];
            source.findings = vec![Finding {
                group: "Art".to_owned(),
                title: source.name.clone(),
                lines: vec![format!("{}×{} · {orient}", size.width, size.height)],
                sample: source.files.first().cloned(),
                areas: vec!["look".to_owned(), "ui".to_owned()],
            }];
        }
        Err(err) => {
            source.steps = vec![step("measure", StepStatus::Failed, err.to_string())];
            not_read_finding(source, "Not an image Mosim can read");
        }
    }
}

#[allow(clippy::too_many_lines)]
fn scan_link(project: &Project, source: &mut Source, opts: Decode) -> Result<()> {
    let url = source.origin.clone();
    let kind = source.link.unwrap_or(LinkKind::Web);
    let dir = source_dir(project, &source.id).join("in");
    let mut steps = Vec::new();
    let mut lines = Vec::new();
    let mut text = String::new();
    let mut title = None;
    let mut html = String::new();
    source.media.clear();

    if kind == LinkKind::Video {
        // Video pages: oEmbed gives the title for free; yt-dlp the video, made into frames.
        if host_of(&url).contains("youtu") {
            let oembed = format!(
                "https://www.youtube.com/oembed?format=json&url={}",
                percent_encode(&url)
            );
            match curl(&oembed, &dir.join("oembed.json"), true) {
                Ok(body) => {
                    let v: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
                    title = v["title"].as_str().map(str::to_owned);
                    if let Some(author) = v["author_name"].as_str() {
                        lines.push(format!("by {author}"));
                    }
                    steps.push(step("fetch page", StepStatus::Ok, "title and channel"));
                }
                Err(why) => steps.push(step("fetch page", StepStatus::Failed, why)),
            }
        }
        if let Some(t) = &title {
            source.name = clip(t, 80);
        }
        let is_file = [".mp4", ".webm", ".mov", ".m4v"].iter().any(|e| {
            url.to_ascii_lowercase()
                .split('?')
                .next()
                .unwrap_or("")
                .ends_with(e)
        });
        let video = if is_file {
            let to = dir.join(format!(
                "video.{}",
                url.split('?')
                    .next()
                    .unwrap_or("")
                    .rsplit('.')
                    .next()
                    .unwrap_or("mp4")
            ));
            curl(&url, &to, false).map(|_| to)
        } else {
            crate::media::yt_dlp(&url, &dir)
        };
        match video {
            Ok(path) => {
                steps.push(step(
                    "download video",
                    StepStatus::Ok,
                    std::fs::metadata(&path)
                        .map(|m| human_bytes(m.len()))
                        .unwrap_or_default(),
                ));
                let t = title.clone().unwrap_or_else(|| source.name.clone());
                if title.is_some() {
                    write_text(project, source, &format!("# {t}\n{t}\n"), &t)?;
                }
                let kept_text = std::mem::take(&mut source.digests);
                crate::teardown::scan_video(project, source, &path, steps, false);
                let mut digests = kept_text;
                digests.append(&mut source.digests);
                source.digests = digests;
                if let Some(f) = source.findings.first_mut() {
                    f.lines.extend(lines);
                }
                return Ok(());
            }
            Err(why) if !is_file && crate::tools::locate("yt-dlp").is_none() => {
                steps.push(needs_tool("download video", "yt-dlp", why));
            }
            Err(why) => {
                steps.push(step("download video", StepStatus::Skipped, why));
            }
        }
    } else {
        match curl(&url, &dir.join("page.html"), true) {
            Ok(body) => {
                html = String::from_utf8_lossy(&body).into_owned();
                title = text::html_meta(&html, "og:title").or_else(|| text::html_title(&html));
                let description = text::html_meta(&html, "og:description")
                    .or_else(|| text::html_meta(&html, "description"));
                let body_text = text::html_to_text(&html);
                if let Some(d) = &description {
                    let _ = writeln!(text, "# About\n{d}\n");
                }
                text.push_str(&body_text);
                let words = text.split_whitespace().count();
                steps.push(step(
                    "fetch page",
                    StepStatus::Ok,
                    format!("{} · {words} words", human_bytes(body.len() as u64)),
                ));
            }
            Err(why) => steps.push(step("fetch page", StepStatus::Failed, why)),
        }
        if kind == LinkKind::Wiki && !html.is_empty() {
            let (pages, more, left) = crawl_wiki(&url, &html, &dir, opts.wiki_pages);
            let rest = if left > 0 {
                format!(
                    "; {left} more linked (--wiki-pages {} reads them)",
                    pages + left
                )
            } else {
                String::new()
            };
            steps.push(step(
                "follow links",
                StepStatus::Ok,
                format!("{pages} more pages (same site, depth 2){rest}"),
            ));
            text.push_str(&more);
        }
    }
    if let Some(t) = &title {
        source.name = clip(t, 80);
    }
    if !text.trim().is_empty() {
        let name = source.name.clone();
        write_text(project, source, &text, &name)?;
    } else if let Some(t) = &title {
        // A title alone (a video) is still evidence the agents can cite.
        write_text(project, source, &format!("# {t}\n{t}\n"), t)?;
    } else {
        source.digests.clear();
    }
    let areas = covered(source);
    if source.digests.is_empty() {
        lines.insert(0, "nothing read".to_owned());
    } else {
        lines.insert(0, coverage_line(&areas));
    }
    if kind == LinkKind::Wiki {
        lines.push("wiki numbers are medium confidence".to_owned());
    }
    let page_finding = Finding {
        group: match kind {
            LinkKind::Store => "Store page",
            LinkKind::Video => "Video",
            LinkKind::Wiki => "Wiki",
            LinkKind::Web => "Web page",
        }
        .to_owned(),
        title: source.name.clone(),
        lines,
        sample: source.digests.first().map(|d| d.file.clone()),
        areas,
    };
    source.findings = Vec::new();

    match kind {
        LinkKind::Store if !html.is_empty() => {
            let trailers = crate::teardown::store_shots(project, source, &html, &mut steps);
            for t in trailers.iter().take(1) {
                if let Ok(v) = add_url(project, t) {
                    if !source.made.contains(&v.id) {
                        source.made.push(v.id.clone());
                    }
                    steps.push(step(
                        "trailer",
                        StepStatus::Ok,
                        format!("added as {}", v.id),
                    ));
                }
            }
            steps.push(store_download(project, source));
        }
        LinkKind::Store => steps.push(store_download(project, source)),
        // A chart or tracker page that names the app in its address (appmagic, Sensor Tower).
        LinkKind::Web | LinkKind::Wiki if crate::fetch::resolve::names_app(&url) => {
            steps.push(store_download(project, source));
        }
        LinkKind::Web if !html.is_empty() && looks_like_game(&html) => {
            let site = dir.join("site");
            let shot = source_dir(project, &source.id).join("media/page.png");
            match crate::app::web::fetch_site(&url, &html, &site, &shot) {
                Ok(f) => {
                    let mut fetched = step(
                        "fetch game files",
                        StepStatus::Ok,
                        format!("{} files ({})", f.files, f.how),
                    );
                    // Without a headless Chrome only the files the page links are seen, not
                    // what the game loads at run time.
                    fetched.needs = ["chrome", "node"]
                        .into_iter()
                        .filter(|t| crate::tools::locate(t).is_none())
                        .map(str::to_owned)
                        .collect();
                    steps.push(fetched);
                    let page_digests = std::mem::take(&mut source.digests);
                    crate::teardown::scan_files(project, source, &site, std::mem::take(&mut steps));
                    let mut digests = page_digests;
                    digests.append(&mut source.digests);
                    source.digests = digests;
                    if let Some(shot) = f.shot {
                        source.media.insert(0, rel(project, &shot));
                    }
                    source.findings.insert(0, page_finding);
                    return Ok(());
                }
                Err(why) => steps.push(step("fetch game files", StepStatus::Failed, why)),
            }
        }
        _ => {}
    }
    source.steps = steps;
    source.findings.insert(0, page_finding);
    Ok(())
}

/// Whether a page is a game to fetch (a canvas, or an engine's scripts), not just a page.
pub(crate) fn looks_like_game(html: &str) -> bool {
    let l = html.to_ascii_lowercase();
    l.contains("<canvas")
        || [
            "phaser",
            "pixi",
            "c3runtime",
            "createunityinstance",
            "unityloader",
            "cocos",
            "playcanvas",
            "babylon",
            "gdjs",
        ]
        .iter()
        .any(|m| l.contains(m))
}

/// Same-site wiki pages, breadth first to depth 2 (`max` of them), as markdown sections, and how
/// many linked pages it left.
fn crawl_wiki(url: &str, html: &str, dir: &Path, max: usize) -> (usize, String, usize) {
    let href = regex::Regex::new(r#"href\s*=\s*["']([^"'#]+)["']"#).expect("regex");
    let host = host_of(url);
    let links = |base: &str, page: &str| -> Vec<String> {
        href.captures_iter(page)
            .filter_map(|c| crate::app::web::join_url(base, &c[1]))
            .filter(|u| host_of(u) == host && u.contains("/wiki/"))
            .filter(|u| {
                let tail = u.rsplit("/wiki/").next().unwrap_or("");
                !tail.contains(':') && !tail.is_empty() && !u.contains('?')
            })
            .collect()
    };
    let mut seen: std::collections::HashSet<String> = std::iter::once(url.to_owned()).collect();
    let mut frontier: Vec<(String, u8)> = links(url, html).into_iter().map(|u| (u, 1)).collect();
    let mut out = String::new();
    let mut pages = 0;
    while let Some((u, depth)) = (!frontier.is_empty()).then(|| frontier.remove(0)) {
        if pages >= max {
            let left: std::collections::HashSet<&String> = std::iter::once(&u)
                .chain(frontier.iter().map(|(f, _)| f))
                .filter(|f| !seen.contains(*f))
                .collect();
            return (pages, out, left.len());
        }
        if !seen.insert(u.clone()) {
            continue;
        }
        let Ok(body) = curl(&u, &dir.join(format!("wiki-{pages:02}.html")), true) else {
            continue;
        };
        let page = String::from_utf8_lossy(&body);
        let title = text::html_title(&page)
            .unwrap_or_else(|| u.rsplit('/').next().unwrap_or("Page").replace('_', " "));
        let _ = write!(out, "\n\n# {title}\n\n{}", text::html_to_text(&page));
        pages += 1;
        if depth < 2 {
            frontier.extend(links(&u, &page).into_iter().map(|x| (x, depth + 1)));
        }
    }
    (pages, out, 0)
}

/// The store's app (doc 21): Fetch finds the game on every store it is on and tries its ways in
/// order; each copy becomes its own app source, decoded right away (a decode asked for it).
fn store_download(project: &Project, source: &mut Source) -> SourceStep {
    let cx = crate::fetch::Ctx::system();
    let req = crate::fetch::Request {
        decode: true,
        ..crate::fetch::Request::default()
    };
    match crate::fetch::fetch_into(project, source, &req, &cx) {
        Ok(report) => report.step(),
        Err(e) => step("download app", StepStatus::Failed, e.to_string()),
    }
}

pub(crate) fn zip_dir(dir: &Path, dest: &Path) -> std::result::Result<(), String> {
    use std::io::Write as _;
    let f = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut z = zip::ZipWriter::new(f);
    let opts =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for e in std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        z.start_file(name, opts).map_err(|e| e.to_string())?;
        let mut r = std::fs::File::open(e.path()).map_err(|e| e.to_string())?;
        std::io::copy(&mut r, &mut z).map_err(|e| e.to_string())?;
    }
    z.flush().map_err(|e| e.to_string())?;
    z.finish().map_err(|e| e.to_string())?;
    Ok(())
}

/// Apps and videos (and unknown files) are kept and shown as not read, never swallowed.
fn not_read(source: &mut Source) {
    let why = match source.kind {
        SourceKind::App => "The app file is missing. Upload it again.",
        SourceKind::Video => "The video file is missing. Upload it again.",
        _ => "Mosim doesn't know this file type. Export it as .md, .txt, .pdf or an image.",
    };
    source.steps = vec![step("unpack", StepStatus::Skipped, why)];
    not_read_finding(source, why);
}

fn not_read_finding(source: &mut Source, why: &str) {
    source.findings = vec![Finding {
        group: "Not read".to_owned(),
        title: source.name.clone(),
        lines: vec![
            source
                .bytes
                .map_or_else(|| "size unknown".to_owned(), human_bytes),
            why.to_owned(),
        ],
        sample: None,
        areas: Vec::new(),
    }];
}

/// Writes `text.md` and one digest per section; replaces earlier digests.
fn write_text(project: &Project, source: &mut Source, text: &str, title: &str) -> Result<()> {
    let dir = source_dir(project, &source.id);
    fsutil::write_atomic(&dir.join("text.md"), text.as_bytes())?;
    let digests = dir.join("digests");
    if digests.is_dir() {
        let _ = std::fs::remove_dir_all(&digests);
    }
    let mut out = Vec::new();
    let mut used = std::collections::HashSet::new();
    for (i, section) in text::split_sections(text, title).into_iter().enumerate() {
        let mut anchor = slug(&section.heading);
        if anchor.is_empty() {
            anchor = format!("part-{}", i + 1);
        }
        let base = anchor.clone();
        let mut n = 2;
        while !used.insert(anchor.clone()) {
            anchor = format!("{base}-{n}");
            n += 1;
        }
        let file = digests.join(format!("{:02}-{}.md", i + 1, clip_slug(&anchor)));
        let body = format!("# {}\n\n{}\n", section.heading, section.body.trim());
        fsutil::write_atomic(&file, body.as_bytes())?;
        let mut areas = bank::areas_for(&section.heading, &section.body);
        // The idea speaks to the game as a whole even where it names no keyword.
        if source.kind == SourceKind::Idea && !areas.iter().any(|a| a == "loop") {
            areas.insert(0, "loop".to_owned());
        }
        out.push(Digest {
            file: rel(project, &file),
            heading: section.heading,
            slug: anchor,
            tokens: estimate_tokens(&body),
            areas,
            questions: Vec::new(),
        });
    }
    // A re-scan keeps what the route job mapped (sections keep their slugs).
    crate::systems::apply_sections(&dir, &mut out);
    source.digests = out;
    Ok(())
}

fn clip_slug(s: &str) -> String {
    s.chars()
        .take(40)
        .collect::<String>()
        .trim_end_matches('-')
        .to_owned()
}

/// Areas any digest is evidence for, in bank order.
fn covered(source: &Source) -> Vec<String> {
    bank::AREAS
        .iter()
        .filter(|a| source.evidence(a.id) > 0)
        .map(|a| a.id.to_owned())
        .collect()
}

fn coverage_line(areas: &[String]) -> String {
    if areas.is_empty() {
        return "no area is covered yet".to_owned();
    }
    let names: Vec<String> = areas
        .iter()
        .filter_map(|a| bank::area(a))
        .map(|a| a.name.to_lowercase())
        .collect();
    format!("covers {}", names.join(", "))
}

fn pdf_text(path: &Path) -> std::result::Result<String, String> {
    let Some(tool) = crate::tools::locate("pdftotext") else {
        return Err("PDF reading needs pdftotext. Or upload the doc as .md or .txt.".to_owned());
    };
    let out = Command::new(tool)
        .args(["-layout", "-enc", "UTF-8"])
        .arg(path)
        .arg("-")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(clip(String::from_utf8_lossy(&out.stderr).trim(), 200));
    }
    Ok(String::from_utf8_lossy(&out.stdout).replace('\u{c}', "\n"))
}

fn docx_text(path: &Path) -> std::result::Result<String, String> {
    // `unzip` on macOS and Linux, bsdtar (`tar`) on Windows and macOS. No zip code of our own.
    let attempts: [(&str, Vec<&std::ffi::OsStr>); 2] = [
        (
            "unzip",
            vec![
                "-p".as_ref(),
                path.as_os_str(),
                "word/document.xml".as_ref(),
            ],
        ),
        (
            "tar",
            vec![
                "-xOf".as_ref(),
                path.as_os_str(),
                "word/document.xml".as_ref(),
            ],
        ),
    ];
    for (tool, args) in attempts {
        let Ok(bin) = which::which(tool) else {
            continue;
        };
        let Ok(out) = Command::new(bin).args(args).stdin(Stdio::null()).output() else {
            continue;
        };
        if out.status.success() && !out.stdout.is_empty() {
            return Ok(text::docx_to_markdown(&String::from_utf8_lossy(
                &out.stdout,
            )));
        }
    }
    Err("Could not open the .docx (needs unzip or tar). Save it as .md or .pdf instead.".to_owned())
}

/// Fetches a URL into `dest` (pages, images, game data files).
pub fn fetch(url: &str, dest: &Path) -> std::result::Result<Vec<u8>, String> {
    curl(url, dest, true)
}

/// Fetches a URL into `dest` with `curl` (on every desktop OS), whatever its size, and returns
/// its bytes when `read` (big downloads like videos stay on disk; callers read them by path).
fn curl(url: &str, dest: &Path, read: bool) -> std::result::Result<Vec<u8>, String> {
    if let Some(dir) = dest.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    curl_to(url, Some(dest))?;
    if !read {
        return Ok(Vec::new());
    }
    std::fs::read(dest).map_err(|e| e.to_string())
}

/// A page's or an API's text, kept in memory (store pages, lookups: Fetch's resolve).
pub(crate) fn get_text(url: &str) -> std::result::Result<String, String> {
    curl_to(url, None).map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// `curl` into `dest`, or into memory (returned) when there is none.
fn curl_to(url: &str, dest: Option<&Path>) -> std::result::Result<Vec<u8>, String> {
    let Ok(bin) = which::which("curl") else {
        return Err("curl isn't installed".to_owned());
    };
    let mut cmd = Command::new(bin);
    cmd
        .args([
            "--silent",
            "--show-error",
            "--location",
            "--max-redirs",
            "5",
            // A host that never answers fails; a slow big download goes on.
            "--connect-timeout",
            "30",
            "--proto",
            "=http,https",
            "--fail",
            "--user-agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
            "--header",
            "Accept-Language: en",
        ]);
    if let Some(dest) = dest {
        cmd.arg("--output").arg(dest);
    }
    let out = cmd
        .arg("--")
        .arg(url)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(clip(err.trim().trim_start_matches("curl: "), 200));
    }
    Ok(out.stdout)
}

pub(crate) fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[must_use]
pub fn clip(text: &str, max: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    let cut: String = flat.chars().take(max.saturating_sub(1)).collect();
    format!("{}…", cut.trim_end())
}

pub(crate) fn plural(n: usize, word: &str) -> String {
    if n == 1 {
        format!("1 {word}")
    } else {
        format!("{n} {word}s")
    }
}

#[allow(clippy::cast_precision_loss)]
#[must_use]
pub fn human_bytes(n: u64) -> String {
    let n = n as f64;
    if n >= 1e9 {
        format!("{:.1} GB", n / 1e9)
    } else if n >= 1e6 {
        format!("{:.1} MB", n / 1e6)
    } else if n >= 1e3 {
        format!("{:.0} KB", n / 1e3)
    } else {
        format!("{n} B")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dropped_study_is_noted_and_decoded_on_demand() {
        let tmp = tempfile::tempdir().unwrap();
        let project = mosim_project::init::init(
            &tmp.path().join("game"),
            mosim_project::init::InitOptions::default(),
        )
        .unwrap();
        let dir = tmp.path().join("sword-study/.mosim");
        let mut files = vec![
            (
                "game/brief.md".to_owned(),
                "# Brief\n\nA sword and staff RPG.\n".to_owned(),
            ),
            (
                "reference/app/raw/dump.md".to_owned(),
                "# Raw\n\nnever read\n".to_owned(),
            ),
            (
                "reference/app/raw/game.bundle".to_owned(),
                "bytes".to_owned(),
            ),
            ("reference/app/tables.json".to_owned(), "{}".to_owned()),
        ];
        for n in 0..10 {
            files.push((
                format!("game/gdd/part-{n}.md"),
                format!("# Part {n}\n\nAuto battles.\n"),
            ));
        }
        for (file, body) in &files {
            let path = dir.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, body).unwrap();
        }

        // Noted where it is: nothing is copied or read.
        let s = add_dropped(&project, &tmp.path().join("sword-study/.mosim")).unwrap();
        assert_eq!(s.kind, SourceKind::Folder);
        assert_eq!(s.name, "sword-study mosim");
        assert_eq!(s.path.as_deref(), Some(dir.display().to_string().as_str()));
        assert!(s.scanned && !s.decoded() && s.files.is_empty());
        assert!(disk_size(&project, &s).is_some_and(|d| d.docs == 11));
        // The same path again is the same source.
        assert_eq!(add_dropped(&project, &dir).unwrap().id, s.id);

        // A folder the agent brought into `.mosim/reference/` is listed as it is.
        let brought = reference_dir(&project).join("sword");
        std::fs::create_dir_all(brought.join("guides")).unwrap();
        assert!(
            list(&project)
                .iter()
                .any(|x| x.id == "sword" && x.files == [".mosim/reference/sword"])
        );
        assert!(load(&project, "cards").is_err());

        // Decoded: a study with docs is read as docs, beside its data, never `raw/`.
        let s = scan(&project, &s.id).unwrap();
        assert_eq!(s.steps[0].name, "read docs");
        assert_eq!(s.steps[0].status, StepStatus::Ok);
        let text = std::fs::read_to_string(source_dir(&project, &s.id).join("text.md")).unwrap();
        assert!(text.starts_with("# game/brief.md\n\n## Brief"), "{text}");
        assert!(text.contains("# game/gdd/part-9.md") && !text.contains("never read"));

        // A path typed into the idea is found.
        let typed = format!("remake it, all in {}/sword-study.", tmp.path().display());
        assert_eq!(local_paths(&typed), [tmp.path().join("sword-study")]);
        assert_eq!(local_paths("half/way /no/such/dir"), Vec::<PathBuf>::new());

        // An empty folder is refused.
        let bare = tmp.path().join("empty");
        std::fs::create_dir_all(&bare).unwrap();
        let err = add_dropped(&project, &bare).unwrap_err().to_string();
        assert!(err.contains("has no files"), "{err}");
    }
}
