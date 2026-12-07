//! The content loader a game owns (doc 30): the small part of Mosim's player that builds a
//! game's own content files (`<id>.screen.json`, `<id>.actor.json`, `<id>.feel.json`,
//! `theme.json`), copied into the game's source like Spine's runtime. From then on it is the
//! game's own code: nothing in it imports from Mosim, and the game builds the same without
//! `.mosim/`. `mosim content update` brings a newer copy and never replaces a file the game
//! changed unless asked to.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{Error, Result};
use crate::runtime_pkg;

/// Where `mosim content add` puts the loader unless told otherwise.
pub const DEFAULT_DIR: &str = "src/content-loader";
/// Written in the loader's folder: how Mosim finds it again (the game may move the folder) and
/// tells the files the game changed from the ones it didn't.
pub const MANIFEST: &str = "content-loader.json";

/// What the loader is built from: the entry in Mosim's player per engine. Every file it
/// imports comes with it.
const ENTRIES: &[(&str, &str)] = &[
    ("phaser", "src/loader.phaser.ts"),
    ("three", "src/loader.three.ts"),
];

/// Parts a game imports on its own, beside the loader: `(engine, entry, name in the folder)`.
/// The rigged-character player (doc 19) comes this way, so a game that never imports it never
/// carries it.
const EXTRAS: &[(&str, &str, &str)] = &[("phaser", "src/characters.phaser.ts", "characters.ts")];

/// Leads every copied file. The loader is type-checked where it is made; a game's own compiler
/// settings (and its Phaser version's types) don't apply to it, so its build can't fail on it.
const HEADER: &str = "// @ts-nocheck\n// Part of this game's content loader (`mosim content update` brings a newer copy).\n";

#[derive(Debug, Default, Serialize, Deserialize)]
struct Manifest {
    engine: String,
    /// Each file as Mosim wrote it: path in the folder → fingerprint of its text.
    files: BTreeMap<String, String>,
}

/// What `add` or `update` did.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Report {
    /// The loader's folder, from the game's root.
    pub dir: String,
    pub engine: String,
    /// Files written (new, or a newer copy of one the game hadn't changed).
    pub written: Vec<String>,
    /// Files the game changed, with a newer copy available: left as they are.
    pub kept: Vec<String>,
    /// Files the loader no longer has, removed.
    pub removed: Vec<String>,
}

fn fingerprint(text: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in text.bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{h:016x}")
}

/// The file a relative import names, from the file that imports it.
fn resolve(from: &str, import: &str) -> Option<&'static str> {
    let mut parts: Vec<&str> = from.split('/').collect();
    parts.pop();
    for seg in import.split('/') {
        match seg {
            "." | "" => {}
            ".." => {
                parts.pop()?;
            }
            s => parts.push(s),
        }
    }
    let base = parts.join("/");
    [format!("{base}.ts"), format!("{base}/index.ts")]
        .iter()
        .find_map(|p| runtime_pkg::source_path(p))
}

/// The loader's files for an engine: `(path in the loader's folder, text)`. The entry becomes
/// `index.ts` and each of the engine's [`EXTRAS`] its own name; what they import keeps its place
/// beside them (`core/…`, `phaser/…`).
pub fn files(engine: &str) -> Result<Vec<(String, String)>> {
    let entry = ENTRIES
        .iter()
        .find(|(e, _)| *e == engine)
        .map(|(_, f)| *f)
        .ok_or_else(|| {
            Error::Invalid(format!(
                "there is no content loader for {engine} yet (it exists for: {})",
                ENTRIES
                    .iter()
                    .map(|(e, _)| *e)
                    .collect::<Vec<_>>()
                    .join(", ")
            ))
        })?;
    let import =
        regex::Regex::new(r#"(?:from|import)\s*\(?\s*"(\.[^"]+)""#).expect("a valid regex");
    let mut seen = BTreeSet::new();
    let extras: Vec<(&str, &str)> = EXTRAS
        .iter()
        .filter(|(e, _, _)| *e == engine)
        .map(|(_, f, name)| (*f, *name))
        .collect();
    let mut stack = vec![entry];
    stack.extend(extras.iter().map(|(f, _)| *f));
    let mut out = Vec::new();
    while let Some(file) = stack.pop() {
        if !seen.insert(file) {
            continue;
        }
        let text = runtime_pkg::source(file)
            .ok_or_else(|| Error::NotFound(format!("the player's {file}")))?;
        for found in import.captures_iter(text) {
            if let Some(next) = resolve(file, &found[1]) {
                stack.push(next);
            }
        }
        let inside = file.strip_prefix("src/").unwrap_or(file);
        let name = if file == entry {
            "index.ts"
        } else {
            extras
                .iter()
                .find(|(f, _)| *f == file)
                .map_or(inside, |(_, name)| *name)
        };
        out.push((name.to_owned(), format!("{HEADER}{text}")));
    }
    out.sort();
    Ok(out)
}

/// The engine the game uses, from its `package.json`.
pub fn engine_of(project: &Project) -> Result<String> {
    let pkg: Value = fsutil::read_json(&project.root().join("package.json"))?;
    let uses = |name: &str| {
        ["dependencies", "devDependencies"]
            .iter()
            .any(|group| pkg.get(group).and_then(|g| g.get(name)).is_some())
    };
    ENTRIES
        .iter()
        .map(|(engine, _)| *engine)
        .find(|engine| uses(engine))
        .map(str::to_owned)
        .ok_or_else(|| {
            Error::Invalid(format!(
                "package.json lists none of the engines the content loader exists for ({})",
                ENTRIES
                    .iter()
                    .map(|(e, _)| *e)
                    .collect::<Vec<_>>()
                    .join(", ")
            ))
        })
}

const SKIP: [&str; 6] = ["node_modules", ".mosim", ".git", "dist", "build", "public"];

/// The loader's folder in the game, wherever the game keeps it.
#[must_use]
pub fn find(project: &Project) -> Option<PathBuf> {
    fn look(dir: &Path, depth: usize) -> Option<PathBuf> {
        if dir.join(MANIFEST).is_file() {
            return Some(dir.to_owned());
        }
        if depth == 0 {
            return None;
        }
        let mut folders: Vec<PathBuf> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_dir()
                    && p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| !SKIP.contains(&n))
            })
            .collect();
        folders.sort();
        folders.iter().find_map(|f| look(f, depth - 1))
    }
    look(project.root(), 6)
}

/// Copies the loader into the game (`dir` from the game's root, [`DEFAULT_DIR`] when unset).
pub fn add(project: &Project, dir: Option<&str>) -> Result<Report> {
    if let Some(at) = find(project) {
        return Err(Error::Invalid(format!(
            "the game already has the content loader at {} (`mosim content update` brings a newer copy)",
            project.relative(&at).unwrap_or_default()
        )));
    }
    let target = project.resolve(dir.unwrap_or(DEFAULT_DIR))?;
    write(
        project,
        &target,
        &engine_of(project)?,
        &Manifest::default(),
        false,
    )
}

/// Brings the game's loader up to this Mosim's. A file the game changed is left alone (and
/// listed) unless `force`.
pub fn update(project: &Project, force: bool) -> Result<Report> {
    let dir = find(project).ok_or_else(|| {
        Error::Invalid(
            "the game has no content loader yet (`mosim content add` copies it in)".into(),
        )
    })?;
    let manifest: Manifest = fsutil::read_json(&dir.join(MANIFEST))?;
    let engine = manifest.engine.clone();
    write(project, &dir, &engine, &manifest, force)
}

fn write(
    project: &Project,
    dir: &Path,
    engine: &str,
    before: &Manifest,
    force: bool,
) -> Result<Report> {
    let io = |p: &Path, e| mosim_project::Error::io(p, e);
    let mut report = Report {
        dir: project.relative(dir).unwrap_or_default(),
        engine: engine.to_owned(),
        ..Report::default()
    };
    let mut after = Manifest {
        engine: engine.to_owned(),
        files: BTreeMap::new(),
    };
    let files = files(engine)?;
    for (name, text) in &files {
        let path = dir.join(name);
        let on_disk = std::fs::read_to_string(&path).ok();
        let as_written = before.files.get(name);
        // The game's own change: what's there is neither what Mosim wrote nor the new copy.
        let changed = on_disk
            .as_deref()
            .is_some_and(|t| t != text && as_written.is_none_or(|w| *w != fingerprint(t)));
        if changed && !force {
            report.kept.push(name.clone());
            if let Some(w) = as_written {
                after.files.insert(name.clone(), w.clone());
            }
            continue;
        }
        if on_disk.as_deref() != Some(text.as_str()) {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| io(parent, e))?;
            }
            fsutil::write_atomic(&path, text.as_bytes())?;
            report.written.push(name.clone());
        }
        after.files.insert(name.clone(), fingerprint(text));
    }
    // A file the loader no longer has goes, unless the game changed it.
    for (name, written) in &before.files {
        if files.iter().any(|(n, _)| n == name) {
            continue;
        }
        let path = dir.join(name);
        match std::fs::read_to_string(&path) {
            Ok(text) if fingerprint(&text) == *written || force => {
                std::fs::remove_file(&path).map_err(|e| io(&path, e))?;
                report.removed.push(name.clone());
            }
            Ok(_) => report.kept.push(name.clone()),
            Err(_) => {}
        }
    }
    fsutil::write_atomic(
        &dir.join(MANIFEST),
        fsutil::format_json(&serde_json::to_value(&after).unwrap_or_default()).as_bytes(),
    )?;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("package.json"),
            r#"{ "dependencies": { "phaser": "^4.0.0" } }"#,
        )
        .unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        (dir, project)
    }

    #[test]
    fn adds_then_updates_without_replacing_the_games_changes() {
        let (dir, project) = game();
        let added = add(&project, None).unwrap();
        assert_eq!(added.dir, DEFAULT_DIR);
        assert!(added.written.contains(&"index.ts".to_owned()));
        assert!(add(&project, None).is_err());

        // Nothing to do when it is current.
        let same = update(&project, false).unwrap();
        assert!(same.written.is_empty() && same.kept.is_empty());

        // The game moves the folder and changes a file; an older copy of another file is there.
        let moved = dir.path().join("src/game/content");
        std::fs::create_dir_all(moved.parent().unwrap()).unwrap();
        std::fs::rename(dir.path().join(DEFAULT_DIR), &moved).unwrap();
        std::fs::write(moved.join("index.ts"), "// the game's own\n").unwrap();
        let mut manifest: Manifest = fsutil::read_json(&moved.join(MANIFEST)).unwrap();
        manifest
            .files
            .insert("core/json.ts".into(), fingerprint("// older\n"));
        std::fs::write(moved.join("core/json.ts"), "// older\n").unwrap();
        std::fs::write(
            moved.join(MANIFEST),
            serde_json::to_string(&manifest).unwrap(),
        )
        .unwrap();

        let updated = update(&project, false).unwrap();
        assert_eq!(updated.dir, "src/game/content");
        assert_eq!(updated.written, ["core/json.ts"]);
        assert_eq!(updated.kept, ["index.ts"]);
        assert_eq!(
            std::fs::read_to_string(moved.join("index.ts")).unwrap(),
            "// the game's own\n"
        );

        let forced = update(&project, true).unwrap();
        assert_eq!(forced.written, ["index.ts"]);
    }
}
