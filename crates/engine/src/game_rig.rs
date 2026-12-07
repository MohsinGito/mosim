//! The game's copy of a rigged character (doc 19, doc 29). Its sources stay in Mosim's folder
//! (`.mosim/characters/<id>/`: body, moves, parts); the bake writes one file the game plays,
//! `<id>.rig.json`. A game on `@mosim/runtime` reads it from `<content>/characters/`; any other
//! game keeps it among its own files, wherever it already is, else in [`GAME_DIR`].
//!
//! The file names its sources and carries their fingerprint (`"mosim": { "from", "source" }`),
//! so Mosim can tell a copy that is current from one behind its sources. Beside the sources,
//! [`RECORD`] keeps the fingerprint of the file as Mosim last wrote it, so a copy edited in the
//! game is noticed instead of overwritten.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use mosim_project::content::ContentKind;
use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;

use crate::error::Result;

/// Where a game not on `@mosim/runtime` gets a character it doesn't have yet.
pub const GAME_DIR: &str = "src/characters";
/// Beside the character's sources: the game file Mosim last wrote and that file's fingerprint.
const RECORD: &str = "in-game.json";
/// The sources a bake reads, in the character's folder. Renders and films stay out: they don't
/// change what the game plays.
const SOURCES: [&str; 4] = ["body.json", "mixes.json", "moves", "parts"];

/// How the game's copy compares with the character's sources.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum GameCopy {
    /// Made from the sources as they are.
    Current,
    /// The sources changed since; the next bake brings it up to date.
    Behind,
    /// Changed in the game since Mosim wrote it; Mosim leaves it until asked to bake again.
    Edited,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Record {
    file: String,
    fingerprint: String,
}

fn hex(digest: &[u8]) -> String {
    use std::fmt::Write as _;
    digest[..8].iter().fold(String::new(), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

fn fingerprint(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn character_dir(project: &Project, id: &str) -> PathBuf {
    project.meta_dir().join("characters").join(id)
}

fn on_runtime(project: &Project) -> bool {
    mosim_project::init::uses_runtime(project.root())
}

/// The rig files among the game's own files, by character id (absolute paths). Empty for a game
/// on `@mosim/runtime`, which reads its rigs from the content folder.
#[must_use]
pub fn game_files(project: &Project) -> BTreeMap<String, PathBuf> {
    if on_runtime(project) {
        return BTreeMap::new();
    }
    crate::content_files::list(project, ContentKind::Rig)
        .into_iter()
        .map(|(id, rel)| (id, project.root().join(rel)))
        .collect()
}

/// Where the game's copy of `id` is, or goes: `game` is [`game_files`], walked once by callers
/// that ask for many characters.
#[must_use]
pub fn path_in(project: &Project, game: &BTreeMap<String, PathBuf>, id: &str) -> PathBuf {
    let name = format!("{id}.rig.json");
    if on_runtime(project) {
        return project.content_dir().join("characters").join(name);
    }
    game.get(id)
        .cloned()
        .unwrap_or_else(|| project.root().join(GAME_DIR).join(name))
}

/// Where the game's copy of `id` is, or goes.
#[must_use]
pub fn path(project: &Project, id: &str) -> PathBuf {
    if on_runtime(project) {
        return path_in(project, &BTreeMap::new(), id);
    }
    path_in(project, &game_files(project), id)
}

/// The fingerprint of what a bake of `id` reads.
#[must_use]
pub fn source_fingerprint(project: &Project, id: &str) -> String {
    let dir = character_dir(project, id);
    let mut files = Vec::new();
    for name in SOURCES {
        collect(&dir.join(name), &mut files);
    }
    files.sort();
    let mut hash = Sha256::new();
    for file in files {
        let Ok(bytes) = std::fs::read(&file) else {
            continue;
        };
        let rel = file.strip_prefix(&dir).unwrap_or(&file);
        hash.update(rel.to_string_lossy().replace('\\', "/").as_bytes());
        hash.update([0]);
        hash.update(&bytes);
        hash.update([0]);
    }
    hex(&hash.finalize())
}

fn collect(path: &Path, out: &mut Vec<PathBuf>) {
    if path.is_file() {
        out.push(path.to_owned());
        return;
    }
    for entry in std::fs::read_dir(path).into_iter().flatten().flatten() {
        collect(&entry.path(), out);
    }
}

/// Puts the stamp at the head of a freshly baked rig's text: where its sources are and their
/// fingerprint. The player reads only the fields it knows, so the stamp ships harmlessly.
#[must_use]
pub fn stamp(project: &Project, id: &str, text: &str) -> String {
    let from = project
        .relative(&character_dir(project, id))
        .unwrap_or_else(|| format!(".mosim/characters/{id}"));
    let head = serde_json::json!({
        "from": from,
        "source": source_fingerprint(project, id),
        "note": "Made by Mosim from the character's sources; edit the character in Mosim's Animation tab.",
    });
    let rest = text.trim_start().strip_prefix('{').unwrap_or(text);
    let sep = if rest.trim_start().starts_with('}') {
        ""
    } else {
        ","
    };
    format!("{{\"mosim\":{head}{sep}{rest}")
}

/// Notes the game's copy as Mosim just wrote it.
pub fn remember(project: &Project, id: &str, file: &Path) -> Result<()> {
    let bytes = std::fs::read(file).map_err(|e| mosim_project::Error::io(file, e))?;
    let record = Record {
        file: project.relative(file).unwrap_or_default(),
        fingerprint: fingerprint(&bytes),
    };
    fsutil::write_json(&character_dir(project, id).join(RECORD), &record)?;
    Ok(())
}

/// Forgets the game's copy (it left the game).
pub fn forget(project: &Project, id: &str) {
    let _ = std::fs::remove_file(character_dir(project, id).join(RECORD));
}

/// How the game's copy at `file` compares with `id`'s sources (`None` when there is no copy).
#[must_use]
pub fn compare(project: &Project, id: &str, file: &Path) -> Option<GameCopy> {
    let bytes = std::fs::read(file).ok()?;
    let record: Option<Record> = fsutil::read_json(&character_dir(project, id).join(RECORD)).ok();
    if record.is_some_and(|r| r.fingerprint != fingerprint(&bytes)) {
        return Some(GameCopy::Edited);
    }
    let made_from = stamped_source(&bytes);
    Some(
        if made_from.as_deref() == Some(&*source_fingerprint(project, id)) {
            GameCopy::Current
        } else {
            GameCopy::Behind
        },
    )
}

/// The sources' fingerprint the stamp at the head of a rig file names.
fn stamped_source(bytes: &[u8]) -> Option<String> {
    // The stamp is ASCII and comes first; a cut character at the end doesn't matter.
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(1024)]);
    let at = head.find("\"mosim\"")?;
    let after = &head[at..];
    let key = after.find("\"source\"")?;
    let value = after[key + 8..]
        .trim_start()
        .strip_prefix(':')?
        .trim_start();
    let value = value.strip_prefix('"')?;
    Some(value[..value.find('"')?].to_owned())
}

/// Character files a game not on `@mosim/runtime` can't play yet: it has no character player
/// beside its content loader. A copy changed in the game is noted too, since Mosim stopped
/// keeping it in step.
#[must_use]
pub fn findings(project: &Project) -> Vec<crate::checks::Issue> {
    use crate::checks::{Issue, Severity};
    let game = game_files(project);
    let Some((first, _)) = game.iter().next() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let player =
        crate::loader::find(project).is_some_and(|dir| dir.join("characters.ts").is_file());
    if !player {
        out.push(Issue {
            severity: Severity::Error,
            code: "character.no-player".into(),
            message: "the game has character files but no player for them: `mosim content add` \
                      (or `mosim content update` for an older loader) brings it, then play them \
                      with `characters` from the loader's `characters.ts`"
                .into(),
            r#ref: Some(format!("character:{first}")),
            ..Issue::default()
        });
    }
    for (id, file) in &game {
        if compare(project, id, file) == Some(GameCopy::Edited) {
            out.push(Issue {
                severity: Severity::Info,
                code: "character.edited-in-game".into(),
                message: format!(
                    "{id}.rig.json was changed in the game, so Mosim stopped updating it; edit the \
                     character in Mosim and replace the game's copy (`mosim anim bake {id}`)"
                ),
                path: project.relative(file),
                r#ref: Some(format!("character:{id}")),
                ..Issue::default()
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plain_game() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let chars = project.meta_dir().join("characters/wren/moves");
        std::fs::create_dir_all(&chars).unwrap();
        std::fs::write(chars.join("../body.json"), "{}").unwrap();
        std::fs::write(chars.join("idle.move.json"), "{}").unwrap();
        (dir, project)
    }

    #[test]
    fn the_stamp_tells_current_behind_and_edited_apart() {
        let (_dir, project) = plain_game();
        let file = path(&project, "wren");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let text = stamp(&project, "wren", "{\"joints\":[],\"moves\":{}}");
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json["mosim"]["from"], ".mosim/characters/wren");
        assert!(json["joints"].is_array());
        std::fs::write(&file, &text).unwrap();
        remember(&project, "wren", &file).unwrap();
        assert_eq!(compare(&project, "wren", &file), Some(GameCopy::Current));

        // A move changed in Mosim: the copy is behind.
        let moves = project.meta_dir().join("characters/wren/moves");
        std::fs::write(moves.join("idle.move.json"), "{\"keys\":[]}").unwrap();
        assert_eq!(compare(&project, "wren", &file), Some(GameCopy::Behind));

        // Changed in the game: noticed, whatever the sources say.
        std::fs::write(&file, text.replace("\"joints\":[]", "\"joints\":[1]")).unwrap();
        assert_eq!(compare(&project, "wren", &file), Some(GameCopy::Edited));

        // A bake writes it again and it is current.
        let text = stamp(&project, "wren", "{}");
        std::fs::write(&file, &text).unwrap();
        remember(&project, "wren", &file).unwrap();
        assert_eq!(compare(&project, "wren", &file), Some(GameCopy::Current));
        assert!(serde_json::from_str::<serde_json::Value>(&text).is_ok());

        // No character player beside a content loader yet: said, with the fix.
        let codes = |p: &Project| findings(p).into_iter().map(|i| i.code).collect::<Vec<_>>();
        assert_eq!(codes(&project), ["character.no-player"]);
        let loader = project.root().join("src/content-loader");
        std::fs::create_dir_all(&loader).unwrap();
        std::fs::write(loader.join(crate::loader::MANIFEST), "{}").unwrap();
        std::fs::write(loader.join("characters.ts"), "").unwrap();
        assert_eq!(codes(&project), Vec::<String>::new());
    }
}
