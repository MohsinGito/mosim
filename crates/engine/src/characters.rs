//! Characters (doc 08): `.mosim/characters/<id>/character.json` describes a 2D (sprite sheet),
//! rigged (doc 19) or 3D (glTF) character, its clips and clip events. "Use in game" registers it.
//! In a game on `@mosim/runtime`, Mosim writes the runtime part to
//! `<content>/characters/<id>.character.json`, which the game loads, so actors can say
//! `"character": "wren", "clip": "idle"`. Any other game gets a rigged character as one file of
//! its own, `<id>.rig.json` ([`crate::game_rig`]), which its content loader's character player
//! plays. Edits made in Mosim keep the game's copy in step.

use std::collections::BTreeMap;
use std::path::PathBuf;

use mosim_project::{Project, fsutil, schema};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::game_rig::{self, GameCopy};

/// Fields that stay in `.mosim/` (Mosim's knowledge, not the game's).
const PRIVATE: [&str; 2] = ["notes", "use"];

/// One character as the Animation tab sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CharacterEntry {
    pub id: String,
    /// Project-relative `character.json`.
    pub path: String,
    /// Whether the game loads it: its `<content>/characters/<id>.character.json` exists, or, in a
    /// game not on `@mosim/runtime`, its `<id>.rig.json` among the game's files.
    pub registered: bool,
    /// The game's copy, when registered.
    pub shipped_path: Option<String>,
    /// How a rigged character's copy in the game compares with its sources, when it has one.
    pub game_copy: Option<GameCopy>,
    /// The file's JSON (`null` when it can't be read).
    #[ts(type = "import(\"./serde_json/JsonValue\").JsonValue")]
    pub data: Value,
    /// Why the file is unreadable or invalid.
    pub error: Option<String>,
}

fn characters_dir(project: &Project) -> PathBuf {
    project.meta_dir().join("characters")
}

fn shipped_path(project: &Project, id: &str) -> PathBuf {
    project
        .content_dir()
        .join("characters")
        .join(format!("{id}.character.json"))
}

fn on_runtime(project: &Project) -> bool {
    mosim_project::init::uses_runtime(project.root())
}

/// The file whose presence means the game loads `id`: the registered runtime part in a game on
/// `@mosim/runtime`, else the rig among the game's own files (`game` is [`game_rig::game_files`]).
fn game_file(project: &Project, game: &BTreeMap<String, PathBuf>, id: &str) -> PathBuf {
    if on_runtime(project) {
        shipped_path(project, id)
    } else {
        game_rig::path_in(project, game, id)
    }
}

fn check_id(id: &str) -> Result<()> {
    if mosim_project::content::is_valid_id(id) {
        Ok(())
    } else {
        Err(Error::Invalid(format!(
            "{id:?} is not a valid character id"
        )))
    }
}

fn entry(project: &Project, id: &str) -> CharacterEntry {
    entry_in(project, &game_rig::game_files(project), id)
}

fn entry_in(project: &Project, game: &BTreeMap<String, PathBuf>, id: &str) -> CharacterEntry {
    let file = characters_dir(project).join(id).join("character.json");
    let shipped = game_file(project, game, id);
    let (data, error) = match fsutil::read_json::<Value>(&file) {
        Ok(v) => {
            let issues = schema::validate("character", &v);
            let error = issues
                .first()
                .map(|i| format!("{} {}", i.pointer, i.message).trim().to_owned());
            (v, error)
        }
        Err(e) => (Value::Null, Some(e.to_string())),
    };
    let registered = shipped.is_file();
    let game_copy = if registered && is_rig(&data) {
        game_rig::compare(project, id, &game_rig::path_in(project, game, id))
    } else {
        None
    };
    CharacterEntry {
        id: id.to_owned(),
        path: project.relative(&file).unwrap_or_default(),
        registered,
        shipped_path: registered.then(|| project.relative(&shipped)).flatten(),
        game_copy,
        data,
        error,
    }
}

/// Every character, by id.
#[must_use]
pub fn list(project: &Project) -> Vec<CharacterEntry> {
    let mut ids: Vec<String> = std::fs::read_dir(characters_dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().join("character.json").is_file())
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .collect();
    ids.sort();
    let game = game_rig::game_files(project);
    ids.iter().map(|id| entry_in(project, &game, id)).collect()
}

/// Whether the game loads it.
#[must_use]
pub fn is_registered(project: &Project, id: &str) -> bool {
    if on_runtime(project) {
        shipped_path(project, id).is_file()
    } else {
        game_rig::path(project, id).is_file()
    }
}

/// How a registered rig's copy in the game compares with its sources (`None` when it has none).
#[must_use]
pub fn game_copy(project: &Project, id: &str) -> Option<GameCopy> {
    game_rig::compare(project, id, &game_rig::path(project, id))
}

/// Re-writes the shipped file of a registered character (a rig's moves changed). Only a game on
/// `@mosim/runtime` has one; any other game's rig follows its sources by the next bake.
pub fn refresh_shipped(project: &Project, id: &str) -> Result<()> {
    let shipped = shipped_path(project, id);
    if !shipped.is_file() {
        return Ok(());
    }
    let current = entry(project, id);
    if current.data.is_null() {
        return Ok(());
    }
    fsutil::write_atomic(
        &shipped,
        fsutil::format_json(&runtime_part(project, id, &current.data)).as_bytes(),
    )?;
    Ok(())
}

/// The part of a character the game loads. Rig characters list their moves (doc 19).
fn runtime_part(project: &Project, id: &str, data: &Value) -> Value {
    let mut out = data.clone();
    if let Some(o) = out.as_object_mut() {
        for key in PRIVATE {
            o.remove(key);
        }
        if o.get("dim").and_then(Value::as_str) == Some("rig") {
            o.insert(
                "moves".to_owned(),
                Value::Array(crate::anim::moves_summary(project, id)),
            );
            // The game loads the baked rig, not the authoring body.
            o.insert(
                "rig".to_owned(),
                Value::String(format!("characters/{id}.rig.json")),
            );
        }
        o.insert(
            "$schema".to_owned(),
            Value::String(schema::schema_url("character")),
        );
    }
    out
}

fn validate(data: &Value) -> Result<()> {
    if let Some(issue) = schema::validate("character", data).first() {
        return Err(Error::Invalid(format!(
            "character.json{}: {}",
            if issue.pointer.is_empty() { "" } else { " " },
            format!("{} {}", issue.pointer, issue.message).trim()
        )));
    }
    Ok(())
}

/// Saves a character (schema-checked). When it is registered, the shipped file follows.
pub fn save(project: &Project, id: &str, data: &Value) -> Result<CharacterEntry> {
    check_id(id)?;
    let mut data = data.clone();
    if let Some(o) = data.as_object_mut() {
        o.insert("id".to_owned(), Value::String(id.to_owned()));
    }
    validate(&data)?;
    let file = characters_dir(project).join(id).join("character.json");
    fsutil::write_atomic(&file, fsutil::format_json(&data).as_bytes())?;
    let shipped = shipped_path(project, id);
    if shipped.is_file() {
        fsutil::write_atomic(
            &shipped,
            fsutil::format_json(&runtime_part(project, id, &data)).as_bytes(),
        )?;
    }
    Ok(entry(project, id))
}

/// "Use in game": writes the runtime part so actors can reference the character.
pub fn register(project: &Project, id: &str) -> Result<CharacterEntry> {
    check_id(id)?;
    let current = entry(project, id);
    if current.data.is_null() {
        return Err(Error::NotFound(format!("character {id}")));
    }
    validate(&current.data)?;
    if crate::demos::demo_of(&current.data).is_some()
        || current.data.get("dim").and_then(Value::as_str) == Some("rig-import")
    {
        return Err(Error::Invalid(format!(
            "{id} is a demo character: it shows what Mosim's animation can do and stays out of \
             games. Make your own character to use in game."
        )));
    }
    if is_rig(&current.data) {
        // The game plays the baked rig (doc 19, A5): solve every move and pack the art first.
        crate::anim_tool::bake(project, id)?;
    }
    if !on_runtime(project) {
        // The game's own copy is the rig itself; there is no content folder to register in.
        if !is_rig(&current.data) {
            return Err(Error::Invalid(format!(
                "{id} is a sprite sheet or 3D character: the game uses its own files for those \
                 (load the sheet or model in the game's code). Only rigged characters get a \
                 game copy from Mosim."
            )));
        }
        return Ok(entry(project, id));
    }
    let shipped = shipped_path(project, id);
    fsutil::write_atomic(
        &shipped,
        fsutil::format_json(&runtime_part(project, id, &current.data)).as_bytes(),
    )?;
    Ok(entry(project, id))
}

fn is_rig(data: &Value) -> bool {
    data.get("dim").and_then(Value::as_str) == Some("rig")
}

/// Stops the game loading it (actors that use it become missing refs).
pub fn unregister(project: &Project, id: &str) -> Result<CharacterEntry> {
    check_id(id)?;
    for shipped in [
        shipped_path(project, id),
        crate::anim_tool::shipped_rig_path(project, id),
    ] {
        if shipped.is_file() {
            std::fs::remove_file(&shipped).map_err(|e| mosim_project::Error::io(&shipped, e))?;
        }
    }
    game_rig::forget(project, id);
    Ok(entry(project, id))
}

/// Deletes a character: the game's copy (when registered) and its `.mosim/characters/<id>/`
/// folder (body, moves, parts). Actors that use it become missing refs.
pub fn delete(project: &Project, id: &str) -> Result<()> {
    check_id(id)?;
    let dir = characters_dir(project).join(id);
    if !dir.join("character.json").is_file() {
        return Err(Error::NotFound(format!("character {id}")));
    }
    unregister(project, id)?;
    std::fs::remove_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    let _ = std::fs::remove_dir_all(crate::anim_tool::render_dir(project, id));
    crate::git_ignore::sync(project);
    Ok(())
}

/// Removes renders (`.mosim/local/anim/<id>/`) of characters that no longer exist.
pub fn tidy_renders(project: &Project) {
    let renders = project.local_dir().join("anim");
    for entry in std::fs::read_dir(&renders).into_iter().flatten().flatten() {
        let path = entry.path();
        let id = entry.file_name();
        if path.is_dir()
            && !characters_dir(project)
                .join(&id)
                .join("character.json")
                .is_file()
        {
            tracing::info!(id = ?id, "removing renders of a deleted character");
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

/// Whether a content file plays `clip` of `character` somewhere (a node with
/// `"character": "<id>", "clip": "<clip>"`).
#[must_use]
pub fn plays_clip(json: &Value, character: &str, clip: &str) -> bool {
    match json {
        Value::Object(o) => {
            (o.get("character").and_then(Value::as_str) == Some(character)
                && o.get("clip").and_then(Value::as_str) == Some(clip))
                || o.values().any(|v| plays_clip(v, character, clip))
        }
        Value::Array(a) => a.iter().any(|v| plays_clip(v, character, clip)),
        _ => false,
    }
}

/// A new character with the standard clip names, ready for the dock or the editor.
pub fn create(project: &Project, id: &str, dim: &str, source: &str) -> Result<CharacterEntry> {
    check_id(id)?;
    if dim == "rig" {
        // Rigged characters start from a body template (doc 19); `source` is always body.json.
        return crate::anim::create(project, id, "humanoid", None, None);
    }
    if characters_dir(project).join(id).exists() {
        return Err(Error::Invalid(format!("character {id} already exists")));
    }
    let mut data = Map::new();
    data.insert("id".into(), json!(id));
    data.insert("dim".into(), json!(dim));
    data.insert("source".into(), json!(source));
    if dim == "3d" {
        data.insert("scale".into(), json!(1));
        data.insert("forward".into(), json!("+z"));
        data.insert("clips".into(), json!([]));
    } else {
        data.insert("frame".into(), json!({ "w": 64, "h": 64 }));
        data.insert("fps".into(), json!(12));
        data.insert(
            "clips".into(),
            json!([{ "name": "idle", "frames": [0, 0], "loop": true, "speed": 1 }]),
        );
    }
    save(project, id, &Value::Object(data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_save_and_register() {
        let dir = tempfile::tempdir().unwrap();
        // A game on `@mosim/runtime`: Use in game registers in the content folder.
        std::fs::write(
            dir.path().join("package.json"),
            r#"{ "dependencies": { "@mosim/runtime": "file:.mosim/runtime" } }"#,
        )
        .unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let wren = create(&project, "wren", "2d", "chars/wren.png").unwrap();
        assert!(!wren.registered);
        assert!(wren.error.is_none(), "{:?}", wren.error);

        let mut data = wren.data.clone();
        data["notes"] = json!("hand-drawn, 12 fps");
        data["clips"][0]["events"] = json!([{ "frame": 0, "moment": "wren.blink" }]);
        let saved = save(&project, "wren", &data).unwrap();
        assert_eq!(saved.data["notes"], "hand-drawn, 12 fps");

        let registered = register(&project, "wren").unwrap();
        assert!(registered.registered);
        let shipped: Value = fsutil::read_json(&shipped_path(&project, "wren")).unwrap();
        assert!(shipped.get("notes").is_none(), "notes stay in .mosim");
        assert_eq!(shipped["clips"][0]["events"][0]["moment"], "wren.blink");

        // Edits follow into the shipped file.
        data["clips"][0]["speed"] = json!(2);
        save(&project, "wren", &data).unwrap();
        let shipped: Value = fsutil::read_json(&shipped_path(&project, "wren")).unwrap();
        assert_eq!(shipped["clips"][0]["speed"], 2);

        // Invalid data is refused.
        data["dim"] = json!("4d");
        assert!(save(&project, "wren", &data).is_err());
        assert!(!unregister(&project, "wren").unwrap().registered);
        assert_eq!(list(&project).len(), 1);

        // Delete removes the game's copy and the authoring folder.
        register(&project, "wren").unwrap();
        delete(&project, "wren").unwrap();
        assert!(!shipped_path(&project, "wren").exists());
        assert!(!characters_dir(&project).join("wren").exists());
        assert_eq!(list(&project).len(), 0);
        assert!(delete(&project, "wren").is_err());
    }
}
