//! Walking a project and turning each file into [`FileFacts`].

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use mosim_project::content::{classify_content, classify_owned};

use crate::code::{self, Lang};
use crate::facts::{FileEntry, FileFacts};
use crate::markdown;
use crate::model::{Asset, AssetKind, FileClass};

/// Folders never indexed, wherever they appear.
const SKIP_DIRS: [&str; 13] = [
    ".git",
    "node_modules",
    "dist",
    "build",
    "target",
    "coverage",
    ".vite",
    ".next",
    ".turbo",
    ".cache",
    ".claude",
    ".agents",
    ".idea",
];

/// What the walker needs to know about the project.
#[derive(Debug, Clone)]
pub struct ScanConfig {
    /// Content folder relative to the root (`mosim`).
    pub content: String,
}

fn asset_kind(rel: &str) -> Option<AssetKind> {
    let ext = rel.rsplit_once('.')?.1.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "avif" => AssetKind::Image,
        "mp3" | "ogg" | "wav" | "m4a" | "aac" | "flac" | "opus" => AssetKind::Audio,
        "glb" | "gltf" | "fbx" | "obj" => AssetKind::Model,
        "ttf" | "otf" | "woff" | "woff2" => AssetKind::Font,
        _ => return None,
    })
}

fn has_ext(path: &str, ext: &str) -> bool {
    path.rsplit_once('.')
        .is_some_and(|(_, e)| e.eq_ignore_ascii_case(ext))
}

/// Decides whether and how a project-relative path is indexed.
#[must_use]
pub fn classify(rel: &str, cfg: &ScanConfig) -> Option<FileClass> {
    // Intake sources are another game's files and the user's raw docs, not this game's.
    if rel.starts_with(".mosim/local/") || rel.starts_with(".mosim/reference/") {
        return None;
    }
    // Scenarios and the shortcuts they share are the one code Mosim's folder holds (doc 29);
    // their approved shots aren't the game's assets.
    if rel.starts_with(crate::code::SCENARIOS_DIR) {
        let code = Lang::from_path(rel).is_some() && !rel.to_ascii_lowercase().ends_with(".d.ts");
        return code.then_some(FileClass::Code);
    }
    let content_prefix = format!("{}/", cfg.content);
    if let Some(inner) = rel.strip_prefix(&content_prefix) {
        // Economy tables and curves are CSV (doc 17).
        if has_ext(inner, "json") || (inner.starts_with("economy/") && has_ext(inner, "csv")) {
            return classify_content(inner).map(|_| FileClass::Content);
        }
    }
    // The game's own content files, anywhere in its source (doc 30).
    if has_ext(rel, "json") && classify_owned(rel).is_some() {
        return Some(FileClass::Content);
    }
    if crate::studio::classify(rel).is_some() {
        return Some(FileClass::Studio);
    }
    if has_ext(rel, "md") {
        return markdown::classify(rel).map(|_| FileClass::Doc);
    }
    if asset_kind(rel).is_some() {
        return Some(FileClass::Asset);
    }
    if Lang::from_path(rel).is_some()
        && !rel.starts_with(".mosim/")
        && !rel.to_ascii_lowercase().ends_with(".d.ts")
    {
        return Some(FileClass::Code);
    }
    None
}

/// The game's own content files (doc 30), by path from the root.
#[must_use]
pub fn owned_content(root: &Path, cfg: &ScanConfig) -> Vec<String> {
    let content_prefix = format!("{}/", cfg.content);
    walk_game(root, cfg)
        .into_iter()
        .filter(|e| e.class == FileClass::Content && !e.path.starts_with(&content_prefix))
        .map(|e| e.path)
        .collect()
}

/// The game's scene files (`<id>.scene.ts`, doc 29), by path from the root.
#[must_use]
pub fn scene_files(root: &Path, cfg: &ScanConfig) -> Vec<String> {
    walk_game(root, cfg)
        .into_iter()
        .filter(|e| e.class == FileClass::Code && crate::code::scene_file_id(&e.path).is_some())
        .map(|e| e.path)
        .collect()
}

/// Lists every indexable file under `root` with its size and mtime. Honors `.gitignore`, except
/// in `.mosim/`: what it keeps out of git (art requests, demo characters, rig work) is still
/// Mosim's to show.
#[must_use]
pub fn walk(root: &Path, cfg: &ScanConfig) -> Vec<FileEntry> {
    walk_with(root, cfg, true)
}

/// [`walk`] without `.mosim/`: the game's own files, which is all the content and scene lookups
/// read (Mosim's folder is never the game's own content or scenes).
#[must_use]
pub fn walk_game(root: &Path, cfg: &ScanConfig) -> Vec<FileEntry> {
    walk_with(root, cfg, false)
}

fn walk_with(root: &Path, cfg: &ScanConfig, with_mosim: bool) -> Vec<FileEntry> {
    let meta_dir = root.join(".mosim");
    let game = walker(root, true)
        .filter_entry(move |entry| entry.path() != meta_dir && keep(entry))
        .build();
    // Intake sources (another game's dump, the user's raw docs) are never indexed (see
    // `classify`); don't walk them either: one can hold hundreds of thousands of files.
    let sources = [root.join(".mosim/local"), root.join(".mosim/reference")];
    let mosim = with_mosim.then(|| {
        walker(&root.join(".mosim"), false)
            .filter_entry(move |entry| keep(entry) && !sources.iter().any(|s| entry.path() == s))
            .build()
    });
    let mut entries = Vec::new();
    for entry in game.chain(mosim.into_iter().flatten()).flatten() {
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Some(rel) = mosim_project::fsutil::relative_slash(root, entry.path()) else {
            continue;
        };
        let Some(class) = classify(&rel, cfg) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        entries.push(FileEntry {
            path: rel,
            class,
            size: meta.len(),
            mtime: mtime_nanos(&meta),
        });
    }
    entries
}

/// What the walk would list for each of `rels`, without walking: `None` per path it would not
/// list. `None` overall when a path is a folder or an ignore file, whose change can alter what
/// the walk finds elsewhere; the caller walks then.
#[must_use]
pub fn stat_paths(
    root: &Path,
    cfg: &ScanConfig,
    rels: &[String],
) -> Option<Vec<(String, Option<FileEntry>)>> {
    let mut ignores = Ignores::default();
    let mut out = Vec::with_capacity(rels.len());
    for rel in rels {
        let name = rel.rsplit('/').next().unwrap_or(rel);
        if name == ".gitignore" || name == ".ignore" || rel.starts_with(".git/") {
            return None;
        }
        let path = root.join(rel);
        let meta = std::fs::symlink_metadata(&path).ok();
        if meta.as_ref().is_some_and(std::fs::Metadata::is_dir) {
            return None;
        }
        let entry = meta
            .filter(std::fs::Metadata::is_file)
            .filter(|_| walkable(root, rel, &path, &mut ignores))
            .and_then(|meta| {
                Some(FileEntry {
                    path: rel.clone(),
                    class: classify(rel, cfg)?,
                    size: meta.len(),
                    mtime: mtime_nanos(&meta),
                })
            });
        out.push((rel.clone(), entry));
    }
    Some(out)
}

/// Whether the walk descends to this file: no skipped folder or symlink above it, and (outside
/// `.mosim/`) no ignore rule against it or a folder above it.
fn walkable(root: &Path, rel: &str, path: &Path, ignores: &mut Ignores) -> bool {
    let parts: Vec<&str> = rel.split('/').collect();
    let mut dir = root.to_path_buf();
    let in_mosim = parts.first() == Some(&".mosim");
    for part in &parts[..parts.len() - 1] {
        dir.push(part);
        if SKIP_DIRS.contains(part)
            || std::fs::symlink_metadata(&dir).is_ok_and(|m| m.file_type().is_symlink())
            || (!in_mosim && ignores.ignored(root, &dir, true))
        {
            return false;
        }
    }
    in_mosim || !ignores.ignored(root, path, false)
}

/// The `.gitignore`/`.ignore` rules of each folder, read once per batch and applied like the
/// walker does: the deepest folder's rules first, `.ignore` before `.gitignore`.
#[derive(Default)]
struct Ignores {
    by_dir: std::collections::HashMap<PathBuf, Vec<ignore::gitignore::Gitignore>>,
}

impl Ignores {
    fn rules(&mut self, root: &Path, dir: &Path) -> &[ignore::gitignore::Gitignore] {
        self.by_dir.entry(dir.to_path_buf()).or_insert_with(|| {
            let mut files = vec![dir.join(".ignore"), dir.join(".gitignore")];
            if dir == root {
                files.push(dir.join(".git/info/exclude"));
            }
            files
                .into_iter()
                .filter(|f| f.is_file())
                .filter_map(|f| {
                    let mut b = ignore::gitignore::GitignoreBuilder::new(dir);
                    b.add(&f);
                    b.build().ok()
                })
                .collect()
        })
    }

    /// Whether `path` (under `root`) is ignored by the rules of the folders above it.
    fn ignored(&mut self, root: &Path, path: &Path, is_dir: bool) -> bool {
        let mut cur = path.parent();
        while let Some(dir) = cur {
            for g in self.rules(root, dir) {
                match g.matched(path, is_dir) {
                    ignore::Match::Ignore(_) => return true,
                    ignore::Match::Whitelist(_) => return false,
                    ignore::Match::None => {}
                }
            }
            if dir == root {
                break;
            }
            cur = dir.parent();
        }
        false
    }
}

fn walker(dir: &Path, git_ignore: bool) -> ignore::WalkBuilder {
    let mut builder = ignore::WalkBuilder::new(dir);
    builder
        .hidden(false)
        .ignore(git_ignore)
        .git_ignore(git_ignore)
        .git_global(false)
        .git_exclude(git_ignore)
        .require_git(false)
        .parents(false);
    builder
}

fn keep(entry: &ignore::DirEntry) -> bool {
    let name = entry.file_name().to_str().unwrap_or_default();
    !(entry.file_type().is_some_and(|t| t.is_dir()) && SKIP_DIRS.contains(&name))
}

fn mtime_nanos(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| i64::try_from(d.as_nanos()).unwrap_or(i64::MAX))
}

/// Largest text file the analyzers read; bigger files (bundles, generated code) are listed only.
const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024;

/// Reads and analyzes one file.
#[must_use]
pub fn analyze(root: &Path, entry: &FileEntry, cfg: &ScanConfig) -> FileFacts {
    let path = root.join(&entry.path);
    if entry.class == FileClass::Asset {
        let kind = asset_kind(&entry.path).unwrap_or(AssetKind::Image);
        let (width, height) = if kind == AssetKind::Image {
            imagesize::size(&path).ok().map_or((None, None), |s| {
                (u32::try_from(s.width).ok(), u32::try_from(s.height).ok())
            })
        } else {
            (None, None)
        };
        return FileFacts {
            asset: Some(Asset {
                path: entry.path.clone(),
                kind,
                bytes: entry.size,
                width,
                height,
            }),
            ..FileFacts::default()
        };
    }
    // A move is named by its file; it can be large, so it isn't read.
    if entry.class == FileClass::Studio {
        return crate::studio::classify(&entry.path).map_or_else(FileFacts::default, |file| {
            crate::studio::analyze(&file, &path)
        });
    }
    if entry.size > MAX_TEXT_BYTES {
        return FileFacts::default();
    }
    let Ok(text) = std::fs::read_to_string(&path) else {
        return FileFacts::default();
    };
    match entry.class {
        FileClass::Content => {
            let in_folder = entry
                .path
                .strip_prefix(&cfg.content)
                .and_then(|p| p.strip_prefix('/'));
            match in_folder {
                Some(inner) => classify_content(inner).map_or_else(FileFacts::default, |file| {
                    crate::content::analyze(&file, &text)
                }),
                None => classify_owned(&entry.path).map_or_else(FileFacts::default, |file| {
                    crate::content::analyze_owned(&file, &text)
                }),
            }
        }
        FileClass::Code => Lang::from_path(&entry.path).map_or_else(FileFacts::default, |lang| {
            code::analyze_file(&entry.path, lang, &text)
        }),
        FileClass::Doc => markdown::classify(&entry.path)
            .map_or_else(FileFacts::default, |kind| markdown::analyze(&kind, &text)),
        FileClass::Asset | FileClass::Studio => unreachable!("handled above"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sees_what_mosim_keeps_out_of_git() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for (path, text) in [
            (".gitignore", "secret.png\n"),
            ("secret.png", "x"),
            ("public/a.png", "x"),
            (".mosim/.gitignore", "art/\n"),
            (".mosim/art/gem/results/1.png", "x"),
        ] {
            std::fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
            std::fs::write(root.join(path), text).unwrap();
        }
        let cfg = ScanConfig {
            content: ".mosim/content".into(),
        };
        let mut paths: Vec<_> = walk(root, &cfg).into_iter().map(|e| e.path).collect();
        paths.sort();
        assert_eq!(paths, [".mosim/art/gem/results/1.png", "public/a.png"]);
    }
}
