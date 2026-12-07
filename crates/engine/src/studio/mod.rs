//! Studio (doc 08): videos, ads and store screenshots made from the game. One project per folder
//! in `.mosim/studio/<id>/` with an optional `studio.json` (name, kind, notes) and its media.
//! Screenshots are captured here from the game's stage modes on the project's devices (0
//! tokens); video, ads and Seedance are agent work (doc 10).

use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::util::slug;

pub mod analysis;
pub mod derive;
pub mod destinations;
pub mod edit;
pub mod export;
pub mod formats;
pub mod playable;

const IMAGE_EXTS: [&str; 5] = ["png", "jpg", "jpeg", "webp", "gif"];
const VIDEO_EXTS: [&str; 4] = ["mp4", "webm", "mov", "m4v"];
const AUDIO_EXTS: [&str; 6] = ["mp3", "wav", "ogg", "m4a", "aac", "flac"];

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct StudioMeta {
    pub name: Option<String>,
    /// What it is: a format id (`playable-ad`, `image-ad`… see `formats`), `design`,
    /// `screenshots`, `captures` or `imports`.
    pub kind: Option<String>,
    pub notes: Option<String>,
    /// What to capture: refs (`ui:shop@full`, `scene:frost-1`) or URLs on the dev server.
    pub shots: Vec<String>,
    /// Devices to capture on (ids); empty means the project's devices.
    pub devices: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StudioMedia {
    /// Project-relative path.
    pub path: String,
    /// `image`, `video` or `audio`.
    pub kind: String,
    pub bytes: u64,
    pub modified: f64,
    /// Picture size in pixels, when read from the file.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    /// Length in ms, read from the file's headers (MP4, `WebM`, sound files that say it).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<f64>,
    /// Frames per second, from an MP4's samples or a `WebM`'s frame length.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_audio: Option<bool>,
    /// Marked moments saved with a recording (`<clip>.marks.json`).
    #[serde(default)]
    pub marks: u32,
    /// A design's format, sizes and versions (from its document).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub design: Option<DesignFacts>,
    /// A picture changed in the picture editor (it has a layered document beside it).
    #[serde(default)]
    pub edited: bool,
}

/// What a design makes: its format and how many sizes and versions (every size of every version
/// is one file when exported).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DesignFacts {
    pub format: Option<String>,
    pub sizes: u32,
    pub versions: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StudioProject {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub meta: StudioMeta,
    /// Newest first.
    pub media: Vec<StudioMedia>,
}

pub(crate) fn studio_dir(project: &Project) -> PathBuf {
    project.meta_dir().join("studio")
}

/// What a file is, from its extension.
pub(crate) fn kind_of(path: &Path) -> Option<&'static str> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if IMAGE_EXTS.contains(&ext.as_str()) {
        Some("image")
    } else if VIDEO_EXTS.contains(&ext.as_str()) {
        Some("video")
    } else if AUDIO_EXTS.contains(&ext.as_str()) {
        Some("audio")
    } else {
        None
    }
}

/// What was read from a file's headers, kept while it doesn't change (by size and time).
#[derive(Clone, Default)]
struct Measured {
    width: Option<u32>,
    height: Option<u32>,
    duration_ms: Option<f64>,
    fps: Option<f64>,
    has_audio: Option<bool>,
}

type MeasureCache = std::sync::Mutex<std::collections::HashMap<PathBuf, (u64, f64, Measured)>>;

fn measure_cache() -> &'static MeasureCache {
    static CACHE: std::sync::OnceLock<MeasureCache> = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// Reads a picture's size or an MP4's length, size, frame rate and sound (headers only).
fn measure(path: &Path, kind: &str, bytes: u64, modified: f64) -> Measured {
    if let Some((b, m, out)) = measure_cache()
        .lock()
        .expect("studio cache")
        .get(path)
        .cloned()
        && b == bytes
        && (m - modified).abs() < f64::EPSILON
    {
        return out;
    }
    let mut out = Measured::default();
    if kind == "image" {
        if let Ok(size) = imagesize::size(path) {
            out.width = u32::try_from(size.width).ok();
            out.height = u32::try_from(size.height).ok();
        }
    } else if kind == "video"
        && let Ok(file) = std::fs::File::open(path)
        && let Ok(p) = mosim_media::probe(std::io::BufReader::new(file))
    {
        out.width = (p.width > 0).then_some(p.width);
        out.height = (p.height > 0).then_some(p.height);
        #[allow(clippy::cast_precision_loss)]
        {
            out.duration_ms = (p.duration_us > 0).then_some(p.duration_us as f64 / 1000.0);
        }
        out.fps = (p.fps > 0.0).then_some((p.fps * 100.0).round() / 100.0);
        out.has_audio = Some(p.has_audio);
    } else if kind == "video"
        && let Ok(file) = std::fs::File::open(path)
        && let Ok(p) = mosim_media::webm::probe(std::io::BufReader::new(file))
    {
        out.width = (p.width > 0).then_some(p.width);
        out.height = (p.height > 0).then_some(p.height);
        #[allow(clippy::cast_precision_loss)]
        {
            out.duration_ms = (p.duration_us > 0).then_some(p.duration_us as f64 / 1000.0);
        }
        out.fps = (p.fps > 0.0).then_some((p.fps * 100.0).round() / 100.0);
        out.has_audio = Some(p.has_audio);
    } else if kind == "audio"
        && let Ok(info) = mosim_media::audio::info(path)
    {
        #[allow(clippy::cast_precision_loss)]
        {
            out.duration_ms = info.duration_us().map(|us| us as f64 / 1000.0);
        }
        out.has_audio = Some(true);
    }
    measure_cache()
        .lock()
        .expect("studio cache")
        .insert(path.to_owned(), (bytes, modified, out.clone()));
    out
}

/// How many marked moments a recording has.
fn marks_of(path: &Path) -> u32 {
    let file = path.with_extension("marks.json");
    fsutil::read_json::<serde_json::Value>(&file)
        .ok()
        .and_then(|v| v.get("marks").and_then(|m| m.as_array()).map(Vec::len))
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0)
}

fn media_in(project: &Project, dir: &Path, out: &mut Vec<StudioMedia>) {
    // A playable's code and packed files aren't Studio media.
    let playable = playable::is_playable(dir);
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            let name = entry.file_name();
            if !(playable && (name == playable::SRC || name == playable::OUT))
                && name != "node_modules"
            {
                media_in(project, &path, out);
            }
            continue;
        }
        let Some(kind) = kind_of(&path) else {
            continue;
        };
        let meta = entry.metadata().ok();
        let bytes = meta.as_ref().map_or(0, std::fs::Metadata::len);
        let modified = meta
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
        let m = measure(&path, kind, bytes, modified);
        out.push(StudioMedia {
            path: project.relative(&path).unwrap_or_default(),
            kind: kind.to_owned(),
            bytes,
            modified,
            width: m.width,
            height: m.height,
            duration_ms: m.duration_ms,
            fps: m.fps,
            has_audio: m.has_audio,
            marks: if kind == "video" { marks_of(&path) } else { 0 },
            design: if kind == "image" {
                crate::picture::design_facts(&path)
            } else {
                None
            },
            edited: kind == "image" && crate::picture::has_doc(&path),
        });
    }
}

/// Studio's exported files: pictures exported from designs live here, and videos exported from
/// edits (each edit keeps its own in `edits/<id>/exports/`) are listed here too.
pub const EXPORTS: &str = "exports";

/// Every video exported from an edit.
fn video_exports(project: &Project, out: &mut Vec<StudioMedia>) {
    for e in std::fs::read_dir(edit::edits_dir(project))
        .into_iter()
        .flatten()
        .flatten()
    {
        let dir = e.path().join(EXPORTS);
        if dir.is_dir() {
            media_in(project, &dir, out);
        }
    }
}

/// An exported video's file inside an edit's exports (`edits/<id>/exports/<file>`).
fn is_video_export(project: &Project, file: &Path) -> bool {
    file.strip_prefix(edit::edits_dir(project))
        .ok()
        .map(|rest| rest.components().collect::<Vec<_>>())
        .is_some_and(|c| c.len() == 3 && c[1].as_os_str() == EXPORTS)
}

pub(crate) fn read(project: &Project, id: &str) -> StudioProject {
    let dir = studio_dir(project).join(id);
    let meta: StudioMeta = fsutil::read_json(&dir.join("studio.json")).unwrap_or_default();
    let mut media = Vec::new();
    media_in(project, &dir, &mut media);
    if id == EXPORTS {
        video_exports(project, &mut media);
    }
    media.sort_by(|a, b| b.modified.total_cmp(&a.modified).then(a.path.cmp(&b.path)));
    StudioProject {
        id: id.to_owned(),
        name: meta.name.clone().unwrap_or_else(|| id.to_owned()),
        kind: meta.kind.clone().unwrap_or_else(|| {
            if media.iter().any(|m| m.kind == "video") {
                "video".to_owned()
            } else {
                "screenshots".to_owned()
            }
        }),
        meta,
        media,
    }
}

/// Every studio project, by id.
#[must_use]
pub fn list(project: &Project) -> Vec<StudioProject> {
    let mut ids: Vec<String> = std::fs::read_dir(studio_dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .filter(|n| !n.starts_with('.') && n != edit::EDITS)
        .collect();
    // Exported videos show in Studio's exports even before any picture was exported.
    if !ids.iter().any(|i| i == EXPORTS) {
        let mut videos = Vec::new();
        video_exports(project, &mut videos);
        if !videos.is_empty() {
            ids.push(EXPORTS.to_owned());
        }
    }
    ids.sort();
    ids.iter().map(|id| read(project, id)).collect()
}

/// Creates or updates a studio project's `studio.json`.
pub fn save(project: &Project, id: &str, meta: &StudioMeta) -> Result<StudioProject> {
    if !mosim_project::content::is_valid_id(id) {
        return Err(Error::Invalid(format!("{id:?} is not a valid studio id")));
    }
    let dir = studio_dir(project).join(id);
    fsutil::write_json(&dir.join("studio.json"), meta)?;
    Ok(read(project, id))
}

/// Deletes media files of a studio project (`paths` are project-relative, inside its folder).
/// Anything else named is left alone. Returns the project as it is now.
pub fn delete_media(project: &Project, id: &str, paths: &[String]) -> Result<StudioProject> {
    let dir = studio_dir(project).join(id);
    if !mosim_project::content::is_valid_id(id) || !(dir.is_dir() || id == EXPORTS) {
        return Err(Error::NotFound(format!("studio project {id}")));
    }
    let current = read(project, id);
    for path in paths {
        if !current.media.iter().any(|m| &m.path == path) {
            continue;
        }
        let file = project.root().join(path);
        let video = id == EXPORTS && is_video_export(project, &file);
        if file.starts_with(&dir) || video {
            std::fs::remove_file(&file)
                .map_err(|e| Error::Invalid(format!("couldn't delete {path}: {e}")))?;
            for side in SIDECARS {
                let _ = std::fs::remove_file(file.with_extension(side));
            }
            if video {
                export::forget_record(&file);
            }
            crate::picture::forget(&file);
        }
    }
    Ok(read(project, id))
}

/// How the game is recorded (Studio's recording settings), per project in
/// `.mosim/studio/settings.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
#[ts(export)]
pub struct RecordSettings {
    /// `game` (the game's own size), `720p`, `1080p`, `1440p` or `4k`.
    pub size: String,
    /// 30, 60 or 120.
    pub fps: u32,
    /// `light`, `good`, `best` or `editing`.
    pub quality: String,
    /// The shape new edits start in: `16:9`, `9:16`, `1:1` or `both`.
    pub shape: String,
    /// Hide the game's buttons and score while recording.
    pub hide_game_ui: bool,
    /// Hide Mosim's debug drawing while recording.
    pub hide_debug: bool,
    /// Draw taps and clicks into the video.
    pub show_taps: bool,
    /// Slow the game down when needed so every frame is captured.
    pub never_drop: bool,
    pub game_sound: bool,
    /// Music and effects on their own tracks, when the game routes them apart.
    pub split_sound: bool,
    /// Seconds of countdown before recording starts: 0, 3 or 5.
    pub countdown: u32,
    /// Seconds always kept for "Save last…": 0 (off), 30 or 120.
    pub replay_seconds: u32,
    /// Start a new clip when the game changes scene.
    pub clip_per_scene: bool,
    /// Mark big moments from the game's own events.
    pub auto_marks: bool,
}

impl Default for RecordSettings {
    fn default() -> Self {
        Self {
            size: "game".into(),
            fps: 60,
            quality: "good".into(),
            shape: "16:9".into(),
            hide_game_ui: false,
            hide_debug: true,
            show_taps: false,
            never_drop: false,
            game_sound: true,
            split_sound: false,
            countdown: 0,
            replay_seconds: 0,
            clip_per_scene: false,
            auto_marks: true,
        }
    }
}

impl RecordSettings {
    /// Known values only: anything else goes back to the default.
    #[must_use]
    pub fn clean(mut self) -> Self {
        let d = Self::default();
        if !["game", "720p", "1080p", "1440p", "4k"].contains(&self.size.as_str()) {
            self.size = d.size;
        }
        if ![30, 60, 120].contains(&self.fps) {
            self.fps = d.fps;
        }
        if !["light", "good", "best", "editing"].contains(&self.quality.as_str()) {
            self.quality = d.quality;
        }
        if !["16:9", "9:16", "1:1", "both"].contains(&self.shape.as_str()) {
            self.shape = d.shape;
        }
        if ![0, 3, 5].contains(&self.countdown) {
            self.countdown = d.countdown;
        }
        if ![0, 30, 120].contains(&self.replay_seconds) {
            self.replay_seconds = d.replay_seconds;
        }
        self
    }
}

/// The project's recording settings (defaults when none are saved).
#[must_use]
pub fn record_settings(project: &Project) -> RecordSettings {
    fsutil::read_json::<RecordSettings>(&studio_dir(project).join("settings.json"))
        .map(RecordSettings::clean)
        .unwrap_or_default()
}

/// Saves the project's recording settings; returns them as stored.
pub fn set_record_settings(project: &Project, settings: RecordSettings) -> Result<RecordSettings> {
    let settings = settings.clean();
    fsutil::write_json(&studio_dir(project).join("settings.json"), &settings)?;
    Ok(settings)
}

/// Files and folders beside a media file that go with it: a recording's marks and focus, a
/// picture's layered document and its blobs.
const SIDECARS: [&str; 4] = ["marks.json", "focus.bin", "pic.json", "pic"];

/// The studio project files brought in from outside go to.
pub const IMPORTS: &str = "imports";

/// A file in Studio, by project-relative path: its absolute path, refused when it isn't a
/// picture, video or sound inside `.mosim/studio/`.
pub(crate) fn studio_file(project: &Project, path: &str) -> Result<PathBuf> {
    let file = project.root().join(path);
    let inside = !path.split('/').any(|p| p == ".." || p.is_empty())
        && file.starts_with(studio_dir(project));
    if !inside || kind_of(&file).is_none() {
        return Err(Error::Invalid(format!("{path} isn't a Studio file")));
    }
    if !file.is_file() {
        return Err(Error::NotFound(path.to_owned()));
    }
    Ok(file)
}

/// A free file name in `dir`: `<base>.<ext>`, else `<base>-2.<ext>`, `-3`…
fn free_name(dir: &Path, base: &str, ext: &str) -> PathBuf {
    let mut path = dir.join(format!("{base}.{ext}"));
    let mut n = 2;
    while path.exists() || path.with_extension(format!("{ext}.part")).exists() {
        path = dir.join(format!("{base}-{n}.{ext}"));
        n += 1;
    }
    path
}

/// Renames a Studio file (and its sidecars) in its folder. Returns its new path.
pub fn rename_media(project: &Project, path: &str, name: &str) -> Result<String> {
    let file = studio_file(project, path)?;
    let base = slug(name);
    if base.is_empty() {
        return Err(Error::Invalid(
            "give it a name with letters or numbers".into(),
        ));
    }
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let dir = file.parent().map(Path::to_path_buf).unwrap_or_default();
    if file.file_stem().and_then(|s| s.to_str()) == Some(base.as_str()) {
        return Ok(path.to_owned());
    }
    let to = free_name(&dir, &base, &ext);
    std::fs::rename(&file, &to).map_err(|e| Error::Invalid(format!("couldn't rename: {e}")))?;
    for side in SIDECARS {
        let from = file.with_extension(side);
        if from.exists() {
            let _ = std::fs::rename(&from, to.with_extension(side));
        }
    }
    Ok(project.relative(&to).unwrap_or_default())
}

/// Saves an edited picture (PNG bytes): over the file (as `<name>.png`; another format's original
/// is replaced) or, with `name`, as a new picture beside it. Returns the saved path.
pub fn save_picture(
    project: &Project,
    path: &str,
    png: &[u8],
    name: Option<&str>,
) -> Result<String> {
    let file = studio_file(project, path)?;
    if kind_of(&file) != Some("image") {
        return Err(Error::Invalid(format!("{path} isn't a picture")));
    }
    if !png.starts_with(b"\x89PNG") {
        return Err(Error::Invalid("the edited picture isn't a PNG".into()));
    }
    let dir = file.parent().map(Path::to_path_buf).unwrap_or_default();
    let to = match name.map(slug).filter(|n| !n.is_empty()) {
        Some(base) => free_name(&dir, &base, "png"),
        None => file.with_extension("png"),
    };
    fsutil::write_atomic(&to, png)?;
    if name.is_none() && to != file {
        let _ = std::fs::remove_file(&file);
    }
    Ok(project.relative(&to).unwrap_or_default())
}

/// Where an imported file goes: `.mosim/studio/imports/<name>.<ext>` (a free name), made with its
/// `studio.json` the first time. Refuses what Studio can't show.
pub fn import_path(project: &Project, file_name: &str) -> Result<PathBuf> {
    let p = Path::new(file_name);
    // Color tables (`.cube`) come in for the editor's LUT effect; they aren't listed as media.
    let cube = p
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("cube"));
    if kind_of(p).is_none() && !cube {
        return Err(Error::Invalid(format!(
            "{file_name}: Studio takes pictures, videos, sounds and color tables (.cube)"
        )));
    }
    let dir = studio_dir(project).join(IMPORTS);
    let meta = dir.join("studio.json");
    if !meta.is_file() {
        fsutil::write_json(
            &meta,
            &StudioMeta {
                name: Some("Imported".to_owned()),
                kind: Some(IMPORTS.to_owned()),
                ..StudioMeta::default()
            },
        )?;
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let base = match slug(p.file_stem().and_then(|s| s.to_str()).unwrap_or_default()) {
        s if s.is_empty() => "import".to_owned(),
        s => s,
    };
    Ok(free_name(&dir, &base, &ext))
}

/// Where every encoded sample of a video or sound file sits (the editor's decoder reads those
/// byte ranges). Times are µs from the file's start.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MediaIndexView {
    #[ts(type = "number")]
    pub duration: i64,
    pub tracks: Vec<IndexTrackView>,
    /// Set when the samples come from a file in the media cache (`<key>/<name>`, served at
    /// `/studio-cache/<key>/<name>`) instead of the Studio file: a sound the browser can't read
    /// straight, decoded once to 16-bit samples, or a video's proxy or reversed copy.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IndexTrackView {
    /// `video` or `audio`.
    pub kind: String,
    /// `WebCodecs` codec string; an unknown one is the file's own name for it (`hvc1`, …).
    pub codec: String,
    /// The decoder's `description` bytes.
    pub description: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub sample_rate: u32,
    pub channels: u16,
    /// Per sample, in decode order.
    #[ts(type = "number[]")]
    pub offset: Vec<u64>,
    pub size: Vec<u32>,
    #[ts(type = "number[]")]
    pub pts: Vec<i64>,
    #[ts(type = "number[]")]
    pub dts: Vec<i64>,
    #[ts(type = "number[]")]
    pub dur: Vec<i64>,
    /// Indexes of key samples, ascending.
    pub keys: Vec<u32>,
}

type IndexCache = std::sync::Mutex<Vec<(PathBuf, u64, f64, std::sync::Arc<MediaIndexView>)>>;

/// The sample index of a Studio video or sound (MP4, MOV, M4A), kept for the last few files
/// while they don't change.
pub fn media_index(project: &Project, path: &str) -> Result<std::sync::Arc<MediaIndexView>> {
    static CACHE: std::sync::OnceLock<IndexCache> = std::sync::OnceLock::new();
    let file = studio_file(project, path)?;
    let meta = std::fs::metadata(&file).map_err(|e| Error::Invalid(format!("{path}: {e}")))?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0.0, |d| d.as_secs_f64());
    let cache = CACHE.get_or_init(Default::default);
    if let Some(hit) = cache
        .lock()
        .expect("index cache")
        .iter()
        .find(|(p, b, m, _)| p == &file && *b == meta.len() && (m - modified).abs() < f64::EPSILON)
    {
        return Ok(hit.3.clone());
    }
    let reader = std::io::BufReader::new(
        std::fs::File::open(&file).map_err(|e| Error::Invalid(format!("{path}: {e}")))?,
    );
    let ix = match mosim_media::index(reader) {
        Ok(ix) => ix,
        Err(_) if kind_of(&file) == Some("audio") => {
            let view = std::sync::Arc::new(pcm_index(&file)?);
            let mut c = cache.lock().expect("index cache");
            c.retain(|(p, ..)| p != &file);
            c.push((file, meta.len(), modified, view.clone()));
            return Ok(view);
        }
        Err(_) => {
            return Err(Error::Invalid(format!(
                "{path}: only MP4 and MOV videos can be edited for now"
            )));
        }
    };
    let view = std::sync::Arc::new(index_view(ix));
    let mut c = cache.lock().expect("index cache");
    c.retain(|(p, ..)| p != &file);
    c.push((file, meta.len(), modified, view.clone()));
    if c.len() > 16 {
        c.remove(0);
    }
    Ok(view)
}

/// The editor's view of a sample index.
fn index_view(ix: mosim_media::MediaIndex) -> MediaIndexView {
    MediaIndexView {
        duration: ix.duration_us,
        tracks: ix
            .tracks
            .into_iter()
            .map(|t| IndexTrackView {
                kind: match t.kind {
                    Some(mosim_media::IndexKind::Audio) => "audio",
                    _ => "video",
                }
                .to_owned(),
                codec: t.codec,
                description: t.description,
                width: t.width,
                height: t.height,
                sample_rate: t.sample_rate,
                channels: t.channels,
                offset: t.offset,
                size: t.size,
                pts: t.pts,
                dts: t.dts,
                dur: t.dur,
                keys: t.keys,
            })
            .collect(),
        cached: None,
    }
}

/// Frames per sample in a decoded sound's index (100 ms at 48 kHz).
const PCM_BLOCK: u64 = 4800;

/// An index over a sound decoded into the cache as 16-bit samples (`pcm-s16` for `WebCodecs`).
fn pcm_index(file: &Path) -> Result<MediaIndexView> {
    let s = analysis::pcm_sound(file)?;
    let bytes_per_frame = u64::from(s.channels) * 2;
    let rate = u64::from(s.rate.max(1));
    let us = |frames: u64| i64::try_from(frames * 1_000_000 / rate).unwrap_or(i64::MAX);
    let blocks = s.frames.div_ceil(PCM_BLOCK);
    let mut t = IndexTrackView {
        kind: "audio".to_owned(),
        codec: "pcm-s16".to_owned(),
        description: Vec::new(),
        width: 0,
        height: 0,
        sample_rate: s.rate,
        channels: s.channels,
        offset: Vec::new(),
        size: Vec::new(),
        pts: Vec::new(),
        dts: Vec::new(),
        dur: Vec::new(),
        keys: Vec::new(),
    };
    for b in 0..blocks {
        let first = b * PCM_BLOCK;
        let n = PCM_BLOCK.min(s.frames - first);
        t.offset.push(first * bytes_per_frame);
        t.size
            .push(u32::try_from(n * bytes_per_frame).unwrap_or(u32::MAX));
        t.pts.push(us(first));
        t.dts.push(us(first));
        t.dur.push(us(first + n) - us(first));
        t.keys.push(u32::try_from(b).unwrap_or(u32::MAX));
    }
    Ok(MediaIndexView {
        duration: us(s.frames),
        tracks: vec![t],
        cached: Some(format!("{}/sound.pcm", s.key)),
    })
}

/// The studio project screenshots and clips from Play's Game view go to.
pub const CAPTURES: &str = "captures";

/// Where a screenshot or clip from Play goes: `.mosim/studio/captures/<name>.<ext>`, made with
/// its `studio.json` the first time. `name` is cleaned to a slug; a taken name gets `-2`, `-3`….
pub fn capture_path(project: &Project, name: &str, ext: &str) -> Result<PathBuf> {
    let dir = studio_dir(project).join(CAPTURES);
    let meta = dir.join("studio.json");
    if !meta.is_file() {
        fsutil::write_json(
            &meta,
            &StudioMeta {
                name: Some("Play captures".to_owned()),
                kind: Some(CAPTURES.to_owned()),
                ..StudioMeta::default()
            },
        )?;
    }
    let base = match slug(name) {
        s if s.is_empty() => "capture".to_owned(),
        s => s,
    };
    Ok(free_name(&dir, &base, ext))
}

/// Natural order of file names (`shot-2` before `shot-10`), as Studio shows a work's tabs.
fn natural(a: &str, b: &str) -> std::cmp::Ordering {
    fn chunks(s: &str) -> Vec<(bool, String)> {
        let mut out: Vec<(bool, String)> = Vec::new();
        for c in s.chars() {
            let d = c.is_ascii_digit();
            match out.last_mut() {
                Some((was, t)) if *was == d => t.push(c),
                _ => out.push((d, c.to_string())),
            }
        }
        out
    }
    for (x, y) in chunks(a).iter().zip(chunks(b).iter()) {
        let o = match (x, y) {
            ((true, x), (true, y)) => x
                .trim_start_matches('0')
                .len()
                .cmp(&y.trim_start_matches('0').len())
                .then_with(|| x.cmp(y)),
            ((_, x), (_, y)) => x.to_lowercase().cmp(&y.to_lowercase()),
        };
        if o.is_ne() {
            return o;
        }
    }
    a.len().cmp(&b.len())
}

/// What a Studio work the user dragged in (`@work:<rel>`, `rel` under `.mosim/studio/`) is, in
/// one short line for the agent: its name, kind, where it is and (a picture work) its pictures in
/// tab order. `None` when nothing is there.
#[must_use]
pub fn describe_work(project: &Project, rel: &str) -> Option<String> {
    let rel = rel.trim_matches('/');
    if rel.is_empty()
        || rel
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == "..")
    {
        return None;
    }
    let at = studio_dir(project).join(rel);
    let shown = project.relative(&at).unwrap_or_default();
    if let Some(id) = rel.strip_prefix(&format!("{}/", edit::EDITS)) {
        let e = edit::list(project).into_iter().find(|e| e.id == id)?;
        let secs = e.duration / 1_000_000;
        return Some(format!(
            "the video edit \"{}\" ({shown}/, {}:{:02}, {} clip{}), open in Studio's video editor",
            e.name,
            secs / 60,
            secs % 60,
            e.clips,
            if e.clips == 1 { "" } else { "s" }
        ));
    }
    if at.is_file() {
        let what = match kind_of(&at) {
            Some("video") => "the video",
            Some("audio") => "the sound",
            _ if crate::picture::has_doc(&at) => "the layered picture (`mosim pic show` it)",
            _ => "the picture",
        };
        return Some(format!("{what} {shown}"));
    }
    if !at.is_dir() || rel.contains('/') {
        return None;
    }
    let work = read(project, rel);
    if at.join(playable::PLAYABLE).is_file() {
        return Some(format!(
            "the playable ad \"{}\" ({shown}/; `mosim playable show {rel}`)",
            work.name
        ));
    }
    let mut pages: Vec<&StudioMedia> = work
        .media
        .iter()
        .filter(|m| m.kind == "image" && (m.design.is_some() || m.edited))
        .collect();
    pages.sort_by(|a, b| natural(&a.path, &b.path));
    if pages.is_empty() {
        return Some(format!("the Studio work \"{}\" ({shown}/)", work.name));
    }
    let list: Vec<String> = pages
        .iter()
        .enumerate()
        .map(|(i, m)| format!("{}. {}", i + 1, m.path))
        .collect();
    Some(format!(
        "the picture work \"{}\" ({shown}/), its pictures as tabs in this order: {}",
        work.name,
        list.join(", ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describes_a_dragged_work_with_its_pictures_in_tab_order() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let work = studio_dir(&project).join("hero");
        std::fs::create_dir_all(&work).unwrap();
        save(
            &project,
            "hero",
            &StudioMeta {
                name: Some("Hero art".into()),
                kind: Some("design".into()),
                ..StudioMeta::default()
            },
        )
        .unwrap();
        for n in ["shot-10", "shot-2", "logo"] {
            std::fs::write(work.join(format!("{n}.png")), png()).unwrap();
            std::fs::write(work.join(format!("{n}.pic.json")), "{}").unwrap();
        }
        let line = describe_work(&project, "hero").unwrap();
        assert!(line.contains("\"Hero art\""), "{line}");
        assert!(
            line.ends_with(
                "1. .mosim/studio/hero/logo.png, 2. .mosim/studio/hero/shot-2.png, \
                 3. .mosim/studio/hero/shot-10.png"
            ),
            "{line}"
        );
        let one = describe_work(&project, "hero/logo.png").unwrap();
        assert!(one.starts_with("the layered picture"), "{one}");
        assert!(describe_work(&project, "nope").is_none());
        assert!(describe_work(&project, "../x").is_none());
    }

    /// A 2×3 PNG.
    fn png() -> Vec<u8> {
        let mut out = Vec::new();
        let mut enc = png::Encoder::new(&mut out, 2, 3);
        enc.set_color(png::ColorType::Rgba);
        enc.write_header()
            .unwrap()
            .write_image_data(&[0; 24])
            .unwrap();
        out
    }

    #[test]
    fn exported_videos_show_in_exports_and_delete_with_their_record() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        assert!(list(&project).iter().all(|p| p.id != EXPORTS));
        let out = edit::edits_dir(&project).join("e1").join(EXPORTS);
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(out.join("ad-tiktok.mp4"), b"x").unwrap();
        std::fs::write(out.join("ad-tiktok.export.json"), b"{}").unwrap();
        let all = list(&project);
        let exports = all.iter().find(|p| p.id == EXPORTS).unwrap();
        let path = ".mosim/studio/edits/e1/exports/ad-tiktok.mp4".to_owned();
        assert_eq!(exports.media.len(), 1);
        assert_eq!(exports.media[0].path, path);
        assert_eq!(exports.media[0].kind, "video");

        let left = delete_media(&project, EXPORTS, std::slice::from_ref(&path)).unwrap();
        assert_eq!(left.media.len(), 0);
        assert!(!out.join("ad-tiktok.mp4").exists());
        assert!(!out.join("ad-tiktok.export.json").exists());
        assert!(list(&project).iter().all(|p| p.id != EXPORTS));
    }

    #[test]
    fn imports_renames_measures_and_saves_pictures() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        assert!(import_path(&project, "notes.txt").is_err());
        let to = import_path(&project, "My Shot.JPG").unwrap();
        assert!(to.ends_with(".mosim/studio/imports/my-shot.jpg"));
        std::fs::write(&to, png()).unwrap();
        let clip = capture_path(&project, "Boss run", "mp4").unwrap();
        std::fs::write(&clip, b"not an mp4").unwrap();
        std::fs::write(
            clip.with_extension("marks.json"),
            r#"{"marks":[{"t":1,"label":"a"}]}"#,
        )
        .unwrap();

        let all = list(&project);
        let imported = all.iter().find(|p| p.id == IMPORTS).unwrap();
        assert_eq!(imported.name, "Imported");
        let pic = &imported.media[0];
        assert_eq!((pic.width, pic.height), (Some(2), Some(3)));
        let rec = &all.iter().find(|p| p.id == CAPTURES).unwrap().media[0];
        assert_eq!(rec.kind, "video");
        assert_eq!(rec.marks, 1);
        // Not an MP4: nothing measured, nothing made up.
        assert_eq!(rec.duration_ms, None);

        // Renaming takes the marks along; paths outside Studio are refused.
        let renamed = rename_media(&project, &rec.path, "Boss: first try").unwrap();
        assert_eq!(renamed, ".mosim/studio/captures/boss-first-try.mp4");
        assert!(
            project
                .root()
                .join(".mosim/studio/captures/boss-first-try.marks.json")
                .is_file()
        );
        assert!(rename_media(&project, "mosim.json", "x").is_err());
        assert!(rename_media(&project, ".mosim/studio/../mosim.json", "x").is_err());

        // Saving over a JPEG makes a PNG of the same name; Save as makes a new one.
        let over = save_picture(&project, &pic.path, &png(), None).unwrap();
        assert_eq!(over, ".mosim/studio/imports/my-shot.png");
        assert!(!to.exists());
        let copy = save_picture(&project, &over, &png(), Some("Store 1")).unwrap();
        assert_eq!(copy, ".mosim/studio/imports/store-1.png");
        assert!(save_picture(&project, &over, b"nope", None).is_err());

        // Deleting a clip deletes its marks too.
        delete_media(&project, CAPTURES, &[renamed]).unwrap();
        assert!(
            !project
                .root()
                .join(".mosim/studio/captures/boss-first-try.marks.json")
                .exists()
        );
    }
}
