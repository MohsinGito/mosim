//! The build report (doc 16, Builds): size by group with the delta from the last build, the
//! biggest files, warnings and the first real error from the log.

use std::io::Write as _;
use std::path::Path;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::checks::BuildCheck;

/// Files listed in a report, biggest download first.
pub const TOP_FILES: usize = 20;
const MAX_WARNINGS: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum AssetGroup {
    Code,
    Textures,
    Audio,
    Video,
    Models,
    Fonts,
    Data,
    Other,
}

impl AssetGroup {
    #[must_use]
    pub fn of(path: &str) -> Self {
        let ext = path
            .rsplit_once('.')
            .map(|(_, e)| e.to_ascii_lowercase())
            .unwrap_or_default();
        match ext.as_str() {
            "js" | "mjs" | "cjs" | "css" | "html" | "htm" | "wasm" | "map" => Self::Code,
            "png" | "jpg" | "jpeg" | "webp" | "avif" | "gif" | "svg" | "ktx2" | "basis" | "ktx"
            | "dds" | "hdr" | "exr" | "ico" => Self::Textures,
            "mp3" | "ogg" | "opus" | "wav" | "m4a" | "aac" | "flac" | "weba" => Self::Audio,
            "mp4" | "webm" | "mov" => Self::Video,
            "glb" | "gltf" | "fbx" | "obj" | "usdz" | "drc" => Self::Models,
            "woff" | "woff2" | "ttf" | "otf" | "fnt" => Self::Fonts,
            "json" | "xml" | "txt" | "csv" | "atlas" | "bin" | "tmx" | "tsx" | "skel" => Self::Data,
            _ => Self::Other,
        }
    }

    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Code => "Code",
            Self::Textures => "Textures",
            Self::Audio => "Audio",
            Self::Video => "Video",
            Self::Models => "Models",
            Self::Fonts => "Fonts",
            Self::Data => "Data",
            Self::Other => "Other",
        }
    }
}

/// Formats that are already compressed: gzip wins nothing, so the download is the file.
fn precompressed(path: &str) -> bool {
    let ext = path
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "avif"
            | "gif"
            | "ktx2"
            | "basis"
            | "mp3"
            | "ogg"
            | "opus"
            | "m4a"
            | "aac"
            | "weba"
            | "mp4"
            | "webm"
            | "mov"
            | "woff"
            | "woff2"
            | "zip"
            | "gz"
            | "br"
            | "drc"
    )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileSize {
    /// Relative to the build output, `/`-separated.
    pub path: String,
    pub group: AssetGroup,
    #[ts(type = "number")]
    pub bytes: u64,
    /// What a player downloads: gzip size for text, the file for compressed formats.
    #[ts(type = "number")]
    pub download: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SizeGroup {
    pub group: AssetGroup,
    pub files: u32,
    #[ts(type = "number")]
    pub bytes: u64,
    #[ts(type = "number")]
    pub download: u64,
    /// Download change since the last build of this target and profile.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub delta: Option<i64>,
}

/// A rigged character the game ships (doc 19): its baked rig, which the bundle carries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RigSize {
    /// Character id.
    pub id: String,
    /// Project-relative `characters/<id>.rig.json`.
    pub path: String,
    #[ts(type = "number")]
    pub bytes: u64,
    /// Gzipped, as players download it inside the bundle.
    #[ts(type = "number")]
    pub download: u64,
    /// Of which the packed atlas (PNG).
    #[ts(type = "number")]
    pub atlas: u64,
    pub moves: u32,
}

/// One rig over this many bytes downloaded gets a warning.
pub const RIG_BUDGET: u64 = 1536 * 1024;

/// Sizes of the baked rigs (doc 19, A5): in `<content>/characters/` for a game on
/// `@mosim/runtime`, else the game's own `<id>.rig.json` files.
#[must_use]
pub fn rig_sizes(project: &mosim_project::Project) -> Vec<RigSize> {
    let dir = project.content_dir().join("characters");
    let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(".rig.json"))
        })
        .collect();
    files.extend(mosim_engine::game_rig::game_files(project).into_values());
    files.sort();
    files.dedup();
    files
        .into_iter()
        .filter_map(|path| {
            let name = path.file_name()?.to_str()?;
            let id = name.strip_suffix(".rig.json")?.to_owned();
            let bytes = std::fs::metadata(&path).ok()?.len();
            let text = std::fs::read_to_string(&path).ok()?;
            let json: serde_json::Value = serde_json::from_str(&text).ok()?;
            let image = json
                .pointer("/atlas/image")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default();
            let b64 = image.split_once(',').map_or("", |(_, d)| d);
            let atlas = (b64.len() as u64 * 3) / 4;
            let moves = json
                .get("moves")
                .and_then(serde_json::Value::as_object)
                .map_or(0, |m| u32::try_from(m.len()).unwrap_or(u32::MAX));
            Some(RigSize {
                id,
                path: project.relative(&path)?,
                bytes,
                download: gzip_size(&path).map_or(bytes, |g| g.min(bytes)),
                atlas,
                moves,
            })
        })
        .collect()
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BuildReport {
    pub files: u32,
    /// Size on disk once installed.
    #[ts(type = "number")]
    pub install: u64,
    /// What players download (the archive, when the build is one).
    #[ts(type = "number")]
    pub download: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub delta_download: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub delta_install: Option<i64>,
    /// The build these deltas compare with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub compared_to: Option<String>,
    pub groups: Vec<SizeGroup>,
    /// The biggest files by download, at most [`TOP_FILES`].
    pub top: Vec<FileSize>,
    /// Build tool warnings, de-duplicated, one line each.
    pub warnings: Vec<String>,
    pub checks: Vec<BuildCheck>,
    /// Rigged characters in the bundle (doc 19), biggest first.
    #[serde(default)]
    pub rigs: Vec<RigSize>,
}

/// Every file under `dir` with its sizes (blocking; gzips text files to estimate downloads).
#[must_use]
pub fn measure(dir: &Path) -> Vec<FileSize> {
    let mut out = Vec::new();
    walk(dir, &mut out);
    out.sort_by(|a, b| {
        b.download
            .cmp(&a.download)
            .then_with(|| a.path.cmp(&b.path))
    });
    out
}

fn walk(root: &Path, out: &mut Vec<FileSize>) {
    for path in mosim_project::fsutil::files_under(root, |_| false) {
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        let Some(rel) = mosim_project::fsutil::relative_slash(root, &path) else {
            continue;
        };
        let bytes = meta.len();
        let download = if precompressed(&rel) {
            bytes
        } else {
            gzip_size(&path).map_or(bytes, |g| g.min(bytes))
        };
        out.push(FileSize {
            group: AssetGroup::of(&rel),
            path: rel,
            bytes,
            download,
        });
    }
}

fn gzip_size(path: &Path) -> Option<u64> {
    let data = std::fs::read(path).ok()?;
    let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    enc.write_all(&data).ok()?;
    let compressed = enc.finish().ok()?;
    u64::try_from(compressed.len()).ok()
}

fn signed(a: u64, b: u64) -> i64 {
    i64::try_from(a).unwrap_or(i64::MAX) - i64::try_from(b).unwrap_or(i64::MAX)
}

/// Builds the report from measured files. `archive` is the artifact's size when it is one file
/// (a zip): that's what players download. `previous` is the last good build to compare with.
#[must_use]
pub fn build(
    files: &[FileSize],
    archive: Option<u64>,
    previous: Option<(&str, &BuildReport)>,
    log: &[String],
) -> BuildReport {
    let mut groups: Vec<SizeGroup> = Vec::new();
    for f in files {
        match groups.iter_mut().find(|g| g.group == f.group) {
            Some(g) => {
                g.files += 1;
                g.bytes += f.bytes;
                g.download += f.download;
            }
            None => groups.push(SizeGroup {
                group: f.group,
                files: 1,
                bytes: f.bytes,
                download: f.download,
                delta: None,
            }),
        }
    }
    groups.sort_by_key(|g| std::cmp::Reverse(g.download));
    let install: u64 = files.iter().map(|f| f.bytes).sum();
    let download = archive.unwrap_or_else(|| files.iter().map(|f| f.download).sum());
    let mut report = BuildReport {
        files: u32::try_from(files.len()).unwrap_or(u32::MAX),
        install,
        download,
        groups,
        top: files.iter().take(TOP_FILES).cloned().collect(),
        warnings: warnings(log),
        ..BuildReport::default()
    };
    if let Some((id, prev)) = previous {
        report.compared_to = Some(id.to_owned());
        report.delta_download = Some(signed(report.download, prev.download));
        report.delta_install = Some(signed(report.install, prev.install));
        for g in &mut report.groups {
            let before = prev
                .groups
                .iter()
                .find(|p| p.group == g.group)
                .map_or(0, |p| p.download);
            g.delta = Some(signed(g.download, before));
        }
    }
    report
}

/// Build tool warnings, one line each, without repeats.
#[must_use]
pub fn warnings(log: &[String]) -> Vec<String> {
    let re = regex::Regex::new(r"(?i)^\s*(\(!\)|warning\b|warn\b|⚠|\[warn)").expect("valid regex");
    let mut out: Vec<String> = Vec::new();
    for line in log {
        let line = line.trim();
        if re.is_match(line) && !out.iter().any(|w| w == line) {
            out.push(line.chars().take(300).collect());
            if out.len() >= MAX_WARNINGS {
                break;
            }
        }
    }
    out
}

/// The first real error in a log and up to four lines after it, or `None`.
#[must_use]
pub fn first_error(log: &[String]) -> Option<String> {
    let re = regex::Regex::new(
        r"(?i)(^|[\s\[(])(error|err!)(\b|:)|^\* What went wrong|✘|could not resolve|cannot find module|command not found|is not recognized as",
    )
    .expect("valid regex");
    let none = regex::Regex::new(r"(?i)\b(0|no) errors?\b").expect("valid regex");
    let at = log
        .iter()
        .position(|l| re.is_match(l) && !none.is_match(l))?;
    Some(
        log[at..]
            .iter()
            .take(5)
            .map(|l| l.trim_end())
            .filter(|l| !l.is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gradle_failures_start_at_what_went_wrong() {
        let log: Vec<String> = [
            "> Task :app:preBuild",
            "FAILURE: Build failed with an exception.",
            "",
            "* What went wrong:",
            "A problem occurred evaluating project ':app'.",
            "> Plugin with id 'com.android.aplication' not found.",
            "",
            "* Try:",
        ]
        .map(String::from)
        .to_vec();
        let e = first_error(&log).unwrap();
        assert!(e.starts_with("* What went wrong:"), "{e}");
        assert!(e.contains("Plugin with id 'com.android.aplication' not found."));
    }
}
