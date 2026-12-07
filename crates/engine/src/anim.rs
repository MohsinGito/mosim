//! Rigged 2D characters (doc 19): `.mosim/characters/<id>/` holds `character.json`
//! (`dim: "rig"`, `source: "body.json"`), `body.json` (joints fitted on the parts, stance,
//! pieces, dangles, outfits), `parts/*.png` (one picture per piece on one shared canvas,
//! `name--look.png` for alternate looks) and `moves/<name>.move.json`.
//!
//! When the character is used in game, its shipped `characters/<id>.character.json` lists the
//! moves (names, lengths and beats), which the index and the game read.

use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil, schema};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use ts_rs::TS;

use crate::characters::{self, CharacterEntry};
use crate::error::{Error, Result};

pub(crate) mod library_files {
    include!(concat!(env!("OUT_DIR"), "/library.rs"));
}

/// Largest part image accepted.
const MAX_PART_BYTES: usize = 32 * 1024 * 1024;
const PNG_MAGIC: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];
/// Where a new body's joints go: template units are body heights, placed on a 1024 canvas.
const CANVAS: f64 = 1024.0;
const BODY_HEIGHT: f64 = 800.0;
const ORIGIN: [f64; 2] = [512.0, 960.0];

/// One move file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MoveEntry {
    pub name: String,
    /// Project-relative path.
    pub path: String,
    #[ts(type = "import(\"./serde_json/JsonValue\").JsonValue")]
    pub data: Value,
    /// Why it can't be read or doesn't match the schema.
    pub error: Option<String>,
}

/// One part image in `parts/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PartFile {
    /// File stem (`hand_f--fist`).
    pub name: String,
    /// Project-relative path.
    pub path: String,
    /// The piece it belongs to (`hand_f`).
    pub base: String,
    /// The look it is, from `name--look.png`.
    pub look: Option<String>,
    /// The outfit folder it is in (`parts/knight/body.png` → `knight`).
    pub outfit: Option<String>,
}

/// Everything the Animation tab needs about a rigged character (topic `anim/<id>`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AnimState {
    pub id: String,
    #[ts(type = "import(\"./serde_json/JsonValue\").JsonValue")]
    pub body: Value,
    pub body_error: Option<String>,
    pub moves: Vec<MoveEntry>,
    pub parts: Vec<PartFile>,
    pub registered: bool,
    /// The pieces placed over the master (`scene.json`), when the character has one.
    pub scene: Option<crate::scene::Scene>,
    pub scene_error: Option<String>,
}

/// A move from Mosim's library, written for one template.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LibraryMove {
    pub template: String,
    pub name: String,
    #[ts(type = "import(\"./serde_json/JsonValue\").JsonValue")]
    pub data: Value,
}

/// Body templates and library moves (embedded from `crates/engine/library/`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Library {
    #[ts(type = "Array<import(\"./serde_json/JsonValue\").JsonValue>")]
    pub templates: Vec<Value>,
    pub moves: Vec<LibraryMove>,
}

/// A decoded reference rig (Spine JSON + atlas) to study, never to ship.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ReferenceRig {
    /// The intake source id (`sword-x-staff`).
    pub source: String,
    /// The rig folder name (`character_Female_1`).
    pub name: String,
    /// Project-relative folder.
    pub dir: String,
    /// Project-relative skeleton JSON.
    pub json: String,
    /// Project-relative atlas.
    pub atlas: String,
    /// Project-relative folder of atlas pages.
    pub images: String,
    /// Size of the JSON, atlas and pages.
    #[ts(type = "number")]
    pub bytes: u64,
}

fn character_dir(project: &Project, id: &str) -> PathBuf {
    project.meta_dir().join("characters").join(id)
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

/// `^[a-z0-9]+([_.-][a-z0-9]+)*$`.
#[must_use]
pub fn is_move_name(name: &str) -> bool {
    !name.is_empty()
        && name.split(['_', '.', '-']).all(|part| {
            !part.is_empty()
                && part
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
}

fn check_move_name(name: &str) -> Result<()> {
    if is_move_name(name) {
        Ok(())
    } else {
        Err(Error::Invalid(format!(
            "{name:?} is not a valid move name (lowercase letters, digits, - _ .)"
        )))
    }
}

fn validate(name: &str, file: &str, data: &Value) -> Result<()> {
    if let Some(issue) = schema::validate(name, data).first() {
        return Err(Error::Invalid(format!(
            "{file}: {}",
            format!("{} {}", issue.pointer, issue.message).trim()
        )));
    }
    Ok(())
}

fn first_issue(name: &str, data: &Value) -> Option<String> {
    schema::validate(name, data)
        .first()
        .map(|i| format!("{} {}", i.pointer, i.message).trim().to_owned())
}

fn io(path: &Path, e: std::io::Error) -> Error {
    mosim_project::Error::io(path, e).into()
}

/// The library: body templates and moves.
#[must_use]
pub fn library() -> Library {
    let templates = library_files::TEMPLATES
        .iter()
        .filter_map(|(id, text)| match serde_json::from_str::<Value>(text) {
            Ok(v) => Some(v),
            Err(e) => {
                tracing::warn!(template = id, error = %e, "library template is not JSON");
                None
            }
        })
        .collect();
    let moves = library_files::MOVES
        .iter()
        .filter_map(|(template, name, text)| match serde_json::from_str(text) {
            Ok(data) => Some(LibraryMove {
                template: (*template).to_owned(),
                name: (*name).to_owned(),
                data,
            }),
            Err(e) => {
                tracing::warn!(template, name, error = %e, "library move is not JSON");
                None
            }
        })
        .collect();
    Library { templates, moves }
}

/// Built-in genre profiles (doc 20, C7), embedded from `library/profiles/`.
#[must_use]
pub fn profiles() -> Vec<Value> {
    library_files::PROFILES
        .iter()
        .filter_map(|(id, text)| match serde_json::from_str::<Value>(text) {
            Ok(v) => Some(v),
            Err(e) => {
                tracing::warn!(profile = id, error = %e, "library profile is not JSON");
                None
            }
        })
        .collect()
}

/// The project's genre profile: `.mosim/characters/profile.json`, if it has one.
#[must_use]
pub fn project_profile(project: &Project) -> Option<Value> {
    let path = project.meta_dir().join("characters").join("profile.json");
    fsutil::read_json(&path).ok()
}

/// Copies a built-in profile into the project (`.mosim/characters/profile.json`).
pub fn use_profile(project: &Project, id: &str) -> Result<Value> {
    let profile = profiles()
        .into_iter()
        .find(|p| p.get("id").and_then(Value::as_str) == Some(id))
        .ok_or_else(|| {
            let ids: Vec<String> = profiles()
                .iter()
                .filter_map(|p| p.get("id").and_then(Value::as_str).map(str::to_owned))
                .collect();
            Error::NotFound(format!("profile {id} (profiles: {})", ids.join(", ")))
        })?;
    let path = project.meta_dir().join("characters").join("profile.json");
    fsutil::write_json(&path, &profile)?;
    Ok(profile)
}

fn template(id: &str) -> Result<Value> {
    library()
        .templates
        .into_iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(id))
        .ok_or_else(|| Error::NotFound(format!("template {id}")))
}

/// Template units (body heights, y up from the ground centre) → canvas pixels (y down).
fn place(point: &Value) -> Option<Value> {
    let p = point.as_array()?;
    let x = p.first()?.as_f64()?;
    let y = p.get(1)?.as_f64()?;
    let round = |v: f64| (v * 10.0).round() / 10.0;
    Some(json!([
        round(ORIGIN[0] + x * BODY_HEIGHT),
        round(ORIGIN[1] - y * BODY_HEIGHT)
    ]))
}

/// A body made from a template, joints placed for an 800 px tall figure.
fn body_from_template(template_id: &str, t: &Value) -> Value {
    let joints: Vec<Value> = t
        .get("joints")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|j| {
            let mut out = Map::new();
            out.insert("name".into(), j.get("name")?.clone());
            if let Some(parent) = j.get("parent").filter(|p| p.is_string()) {
                out.insert("parent".into(), parent.clone());
            }
            out.insert(
                "at".into(),
                j.get("at").and_then(place).unwrap_or(json!(ORIGIN)),
            );
            if let Some(tip) = j.get("tip").and_then(place) {
                out.insert("tip".into(), tip);
            }
            if let Some(limit) = j.get("limit") {
                out.insert("limit".into(), limit.clone());
            }
            Some(Value::Object(out))
        })
        .collect();
    let mut body = Map::new();
    body.insert("template".into(), json!(template_id));
    body.insert("canvas".into(), json!([CANVAS, CANVAS]));
    body.insert("origin".into(), json!(ORIGIN));
    body.insert("joints".into(), Value::Array(joints));
    if let Some(stance) = t.get("stance").filter(|s| s.is_object()) {
        body.insert("stance".into(), stance.clone());
    }
    body.insert("pieces".into(), json!([]));
    body.insert("dangles".into(), json!([]));
    Value::Object(body)
}

/// The Animation tab group a template's rigs start in.
fn default_use(template_id: &str) -> &'static str {
    if template_id == "prop" {
        "prop"
    } else {
        "character"
    }
}

/// A new rigged character from a template: `character.json`, `body.json`, empty `parts/` and
/// `moves/`. `group` is its `use` (character, prop, ui, fx); the template picks one
/// when it is `None`.
pub fn create(
    project: &Project,
    id: &str,
    template_id: &str,
    name: Option<&str>,
    group: Option<&str>,
) -> Result<CharacterEntry> {
    check_id(id)?;
    let dir = character_dir(project, id);
    if dir.exists() {
        return Err(Error::Invalid(format!("character {id} already exists")));
    }
    let body = body_from_template(template_id, &template(template_id)?);
    validate("body", "body.json", &body)?;
    let mut character = Map::new();
    character.insert("id".into(), json!(id));
    if let Some(name) = name.map(str::trim).filter(|n| !n.is_empty()) {
        character.insert("name".into(), json!(name));
    }
    character.insert("dim".into(), json!("rig"));
    character.insert("source".into(), json!("body.json"));
    character.insert(
        "use".into(),
        json!(group.unwrap_or_else(|| default_use(template_id))),
    );
    let character = Value::Object(character);
    validate("character", "character.json", &character)?;
    for sub in ["parts", "moves"] {
        let path = dir.join(sub);
        std::fs::create_dir_all(&path).map_err(|e| io(&path, e))?;
    }
    fsutil::write_atomic(
        &dir.join("body.json"),
        fsutil::format_json(&body).as_bytes(),
    )?;
    characters::save(project, id, &character)
}

/// A picture from the Art tab, ready to animate: a rig with the picture as its `master.png` (flat
/// background keyed out) and an empty scene over it, from the humanoid template when new. `id` is
/// the wish: a character already there with another master keeps it (its pieces are built on it),
/// so the picture gets the next free id (`hero-2`).
pub fn from_art(project: &Project, id: &str, image: &str) -> Result<CharacterEntry> {
    check_id(id)?;
    let src = fsutil::join_inside(project.root(), image)?;
    if !src.is_file() {
        return Err(Error::NotFound(format!("image {image}")));
    }
    let staged = project.meta_dir().join("local").join("from-art.png");
    crate::anim_tool::key_file(&src, &staged)?;
    let keyed = std::fs::read(&staged).map_err(|e| io(&staged, e))?;
    let _ = std::fs::remove_file(&staged);

    let base = id;
    let mut id = base.to_owned();
    for n in 2.. {
        let dir = character_dir(project, &id);
        let master = dir.join("master.png");
        let free = !dir.exists();
        let same = std::fs::read(&master).is_ok_and(|b| b == keyed);
        let bare_rig = dir.join("body.json").is_file() && !master.exists();
        if free || same || bare_rig {
            break;
        }
        id = format!("{base}-{n}");
    }
    let dir = character_dir(project, &id);
    if !dir.join("character.json").is_file() {
        create(project, &id, "humanoid", None, None)?;
    }
    let master = dir.join("master.png");
    if !master.is_file() {
        fsutil::write_atomic(&master, &keyed)?;
    }
    if crate::scene::read(project, &id)?.is_none() {
        let img = crate::rig::png::decode(&keyed)?;
        let scene = crate::scene::Scene {
            canvas: Some([f64::from(img.width), f64::from(img.height)]),
            ..crate::scene::Scene::default()
        };
        crate::scene::save(project, &id, &scene)?;
    }
    characters::list(project)
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| Error::NotFound(format!("character {id}")))
}

pub(crate) fn read_moves(project: &Project, id: &str) -> Vec<MoveEntry> {
    let dir = character_dir(project, id).join("moves");
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(".move.json"))
        })
        .collect();
    files.sort();
    files
        .into_iter()
        .map(|path| {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .and_then(|n| n.strip_suffix(".move.json"))
                .unwrap_or_default()
                .to_owned();
            let (data, error) = match fsutil::read_json::<Value>(&path) {
                Ok(v) => {
                    let error = first_issue("move", &v);
                    (v, error)
                }
                Err(e) => (Value::Null, Some(e.to_string())),
            };
            MoveEntry {
                name,
                path: project.relative(&path).unwrap_or_default(),
                data,
                error,
            }
        })
        .collect()
}

/// Splits a part file stem into its piece and look (`hand_f--fist` → `hand_f`, `fist`).
fn split_part(stem: &str) -> (String, Option<String>) {
    match stem.split_once("--") {
        Some((base, look)) => (base.to_owned(), Some(look.to_owned())),
        None => (stem.to_owned(), None),
    }
}

fn pngs_in(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("png"))
        })
        .collect();
    files.sort();
    files
}

/// Part images in `parts/` and one level of outfit folders (`parts/knight/`).
fn read_parts(project: &Project, id: &str) -> Vec<PartFile> {
    let dir = character_dir(project, id).join("parts");
    let mut folders: Vec<PathBuf> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    folders.sort();
    let mut out = Vec::new();
    for (folder, outfit) in
        std::iter::once((dir.clone(), None)).chain(folders.into_iter().filter_map(|f| {
            let name = f.file_name()?.to_str()?.to_owned();
            Some((f, Some(name)))
        }))
    {
        for path in pngs_in(&folder) {
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()).map(str::to_owned) else {
                continue;
            };
            let (base, look) = split_part(&stem);
            let Some(rel) = project.relative(&path) else {
                continue;
            };
            out.push(PartFile {
                name: stem,
                path: rel,
                base,
                look,
                outfit: outfit.clone(),
            });
        }
    }
    out
}

/// The tab's view of one rigged character.
pub fn state(project: &Project, id: &str) -> Result<AnimState> {
    check_id(id)?;
    let dir = character_dir(project, id);
    if !dir.join("character.json").is_file() {
        return Err(Error::NotFound(format!("character {id}")));
    }
    let body_path = dir.join("body.json");
    let (body, body_error) = if body_path.is_file() {
        match fsutil::read_json::<Value>(&body_path) {
            Ok(v) => {
                let error = first_issue("body", &v);
                (v, error)
            }
            Err(e) => (Value::Null, Some(e.to_string())),
        }
    } else {
        (Value::Null, Some("no body.json yet".to_owned()))
    };
    let (scene, scene_error) = match crate::scene::read(project, id) {
        Ok(s) => (s, None),
        Err(e) => (None, Some(e.to_string())),
    };
    Ok(AnimState {
        id: id.to_owned(),
        body,
        body_error,
        moves: read_moves(project, id),
        parts: read_parts(project, id),
        registered: characters::is_registered(project, id),
        scene,
        scene_error,
    })
}

/// Saves `body.json` (schema-checked).
pub fn save_body(project: &Project, id: &str, body: &Value) -> Result<AnimState> {
    check_id(id)?;
    let dir = character_dir(project, id);
    if !dir.join("character.json").is_file() {
        return Err(Error::NotFound(format!("character {id}")));
    }
    // Shape keys follow the mesh: their offsets are worked out again on every save.
    let body = &crate::rig::controls::fill_shapes(body);
    validate("body", "body.json", body)?;
    fsutil::write_atomic(&dir.join("body.json"), fsutil::format_json(body).as_bytes())?;
    state(project, id)
}

/// A body with fresh meshes for its bendy pieces, from the character's part pictures (not saved).
pub fn remesh_body(project: &Project, id: &str, body: &Value) -> Result<Value> {
    check_id(id)?;
    let dir = character_dir(project, id);
    if !dir.join("character.json").is_file() {
        return Err(Error::NotFound(format!("character {id}")));
    }
    Ok(crate::rig::mesh::remesh_dir(&dir, body))
}

/// A body estimated from the character's base parts (`parts/*.png`) on its template: joints
/// placed where the parts overlap, pieces, dangles and meshes (`rig::fit`). Not saved; the Body
/// tab keeps outfits and tints and saves it.
pub fn fit_body(project: &Project, id: &str) -> Result<Value> {
    check_id(id)?;
    let dir = character_dir(project, id);
    let body: Value = mosim_project::fsutil::read_json(&dir.join("body.json"))
        .map_err(|_| Error::NotFound(format!("rigged character {id}")))?;
    let tid = body
        .get("template")
        .and_then(Value::as_str)
        .unwrap_or("humanoid");
    let template = library()
        .templates
        .into_iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
        .ok_or_else(|| Error::NotFound(format!("template {tid}")))?;
    let mut parts = Vec::new();
    for path in pngs_in(&dir.join("parts")) {
        let (Some(stem), Some(file)) = (
            path.file_stem().and_then(|s| s.to_str()),
            path.file_name().and_then(|s| s.to_str()),
        ) else {
            continue;
        };
        let Ok(bitmap) = crate::rig::png::read(&path) else {
            continue;
        };
        parts.push(crate::rig::fit::PartImage {
            name: stem.to_owned(),
            path: format!("parts/{file}"),
            bitmap,
        });
    }
    if parts.is_empty() {
        return Err(Error::NotFound(format!(
            "parts for {id}: add part pictures to parts/ first"
        )));
    }
    Ok(crate::rig::fit::fit_body(&template, parts, &[]))
}

fn move_path(project: &Project, id: &str, name: &str) -> PathBuf {
    character_dir(project, id)
        .join("moves")
        .join(format!("{name}.move.json"))
}

/// Saves a move (schema-checked); `previous` renames it. A registered character's shipped
/// file follows.
pub fn save_move(
    project: &Project,
    id: &str,
    name: &str,
    data: &Value,
    previous: Option<&str>,
) -> Result<AnimState> {
    check_id(id)?;
    check_move_name(name)?;
    if !character_dir(project, id).join("character.json").is_file() {
        return Err(Error::NotFound(format!("character {id}")));
    }
    let mut data = data.clone();
    let Some(obj) = data.as_object_mut() else {
        return Err(Error::Invalid("a move is a JSON object".to_owned()));
    };
    obj.insert("name".into(), json!(name));
    validate("move", &format!("{name}.move.json"), &data)?;
    let path = move_path(project, id, name);
    let renamed = previous.filter(|p| *p != name);
    if let Some(old) = renamed {
        check_move_name(old)?;
        if path.exists() {
            return Err(Error::Invalid(format!("move {name} already exists")));
        }
    }
    fsutil::write_atomic(&path, fsutil::format_json(&data).as_bytes())?;
    if let Some(old) = renamed {
        let old_path = move_path(project, id, old);
        if old_path.is_file() {
            std::fs::remove_file(&old_path).map_err(|e| io(&old_path, e))?;
        }
    }
    characters::refresh_shipped(project, id)?;
    state(project, id)
}

/// Deletes a move.
pub fn delete_move(project: &Project, id: &str, name: &str) -> Result<AnimState> {
    check_id(id)?;
    check_move_name(name)?;
    let path = move_path(project, id, name);
    if !path.is_file() {
        return Err(Error::NotFound(format!("move {id}/{name}")));
    }
    std::fs::remove_file(&path).map_err(|e| io(&path, e))?;
    characters::refresh_shipped(project, id)?;
    state(project, id)
}

/// An outfit (and outfit folder) name: a lowercase letter, then lowercase letters, digits, `_`.
#[must_use]
pub fn is_outfit_name(name: &str) -> bool {
    name.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// Lowercase `[a-z0-9_-]`, others become `_`, trimmed of `_` and `-`.
fn clean(part: &str) -> String {
    let s: String = part
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    s.trim_matches(|c| c == '_' || c == '-').to_owned()
}

/// A safe part file name (`Hand F--Fist.PNG` → `hand_f--fist.png`), or `None`.
fn part_file_name(name: &str) -> Option<String> {
    let file = name.rsplit(['/', '\\']).next()?;
    let stem = file
        .strip_suffix(".png")
        .or_else(|| file.strip_suffix(".PNG"))
        .or_else(|| {
            (file.len() > 4 && file[file.len() - 4..].eq_ignore_ascii_case(".png"))
                .then(|| &file[..file.len() - 4])
        })?;
    let (base, look) = match stem.split_once("--") {
        Some((b, l)) => (clean(b), Some(clean(&l.replace("--", "-")))),
        None => (clean(stem), None),
    };
    if base.is_empty() {
        return None;
    }
    Some(match look.filter(|l| !l.is_empty()) {
        Some(look) => format!("{base}--{look}.png"),
        None => format!("{base}.png"),
    })
}

/// Writes PNG parts into `parts/` (or an outfit's `parts/<outfit>/`), overwriting same names.
/// Non-PNGs are refused.
pub fn add_parts(
    project: &Project,
    id: &str,
    outfit: Option<&str>,
    files: Vec<(String, Vec<u8>)>,
) -> Result<AnimState> {
    check_id(id)?;
    let dir = character_dir(project, id);
    if !dir.join("character.json").is_file() {
        return Err(Error::NotFound(format!("character {id}")));
    }
    let folder = match outfit {
        Some(o) if is_outfit_name(o) => dir.join("parts").join(o),
        Some(o) => {
            return Err(Error::Invalid(format!(
                "{o:?} is not an outfit name (lowercase letters, digits and _)"
            )));
        }
        None => dir.join("parts"),
    };
    let mut checked = Vec::with_capacity(files.len());
    for (name, bytes) in files {
        let Some(file) = part_file_name(&name) else {
            return Err(Error::Invalid(format!("{name:?} is not a .png part")));
        };
        if !bytes.starts_with(&PNG_MAGIC) {
            return Err(Error::Invalid(format!("{name:?} is not a PNG image")));
        }
        if bytes.len() > MAX_PART_BYTES {
            return Err(Error::Invalid(format!("{name:?} is over 32 MB")));
        }
        checked.push((file, bytes));
    }
    for (file, bytes) in checked {
        fsutil::write_atomic(&folder.join(file), &bytes)?;
    }
    state(project, id)
}

/// The shipped `moves` summary of a rigged character: names, kinds, lengths and beats.
#[must_use]
pub fn moves_summary(project: &Project, id: &str) -> Vec<Value> {
    read_moves(project, id)
        .into_iter()
        .filter(|m| m.data.is_object())
        .map(|m| {
            let d = &m.data;
            let mut out = Map::new();
            out.insert("name".into(), json!(m.name));
            if let Some(kind) = d
                .get("kind")
                .and_then(Value::as_str)
                .filter(|k| matches!(*k, "loop" | "action" | "reaction"))
            {
                out.insert("kind".into(), json!(kind));
            }
            if let Some(frames) = d
                .get("length")
                .and_then(Value::as_f64)
                .filter(|f| *f >= 1.0)
            {
                #[allow(clippy::cast_possible_truncation)]
                out.insert("frames".into(), json!(frames.round() as i64));
            }
            out.insert(
                "fps".into(),
                d.get("fps")
                    .filter(|f| f.as_f64().is_some_and(|f| f >= 1.0))
                    .cloned()
                    .unwrap_or(json!(30)),
            );
            let beats: Vec<Value> = d
                .get("beats")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|b| {
                    let mut beat = Map::new();
                    beat.insert("at".into(), b.get("at").filter(|a| a.is_number())?.clone());
                    for key in ["moment", "sound", "fx", "signal"] {
                        if let Some(v) = b.get(key).filter(|v| v.is_string()) {
                            beat.insert(key.into(), v.clone());
                        }
                    }
                    (beat.len() > 1).then_some(Value::Object(beat))
                })
                .collect();
            if !beats.is_empty() {
                out.insert("beats".into(), Value::Array(beats));
            }
            Value::Object(out)
        })
        .collect()
}

fn dir_bytes(dir: &Path) -> u64 {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(std::fs::Metadata::is_file)
        .map(|m| m.len())
        .sum()
}

/// A rig folder's `<rig>.<ext>`, else its first `*.<ext>` by name (straight-alpha atlases before
/// `-pma` ones).
fn export_file(dir: &Path, name: &str, ext: &str) -> Option<PathBuf> {
    let own = dir.join(format!("{name}.{ext}"));
    if own.is_file() {
        return Some(own);
    }
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().and_then(|e| e.to_str()) == Some(ext))
        .collect();
    found.sort_by_key(|p| (p.to_string_lossy().contains("-pma"), p.clone()));
    found.into_iter().next()
}

/// A reference rig's skeleton JSON on disk, by name: a decoded export under `.mosim/reference/`,
/// else a demo's (`~/.mosim/demos/[<game>/]<id>/rig.json.gz`, study only).
pub fn reference_json(project: &Project, name: &str) -> Result<PathBuf> {
    if let Some(r) = references(project).into_iter().find(|r| r.name == name) {
        return Ok(project.root().join(&r.json));
    }
    crate::demos::dir(name)
        .map(|d| d.join("rig.json.gz"))
        .filter(|p| p.is_file())
        .ok_or_else(|| {
            Error::NotFound(format!(
                "reference rig {name} (a decoded export or a demo id)"
            ))
        })
}

/// Decoded Spine exports under `.mosim/reference/<source>/anim/spine/export/<rig>/`.
#[must_use]
pub fn references(project: &Project) -> Vec<ReferenceRig> {
    let root = project.meta_dir().join("reference");
    let mut out = Vec::new();
    let mut sources: Vec<PathBuf> = std::fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    sources.sort();
    for source in sources {
        let export = source.join("anim/spine/export");
        let mut rigs: Vec<PathBuf> = std::fs::read_dir(&export)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        rigs.sort();
        for dir in rigs {
            let Some(name) = dir.file_name().and_then(|n| n.to_str()).map(str::to_owned) else {
                continue;
            };
            // `<rig>.json` + `<rig>.atlas` + `images/`, or a plain Spine export folder (the
            // learning samples: `coin-pro.json`, `coin.atlas` and its pages side by side).
            let (Some(json), Some(atlas)) = (
                export_file(&dir, &name, "json"),
                export_file(&dir, &name, "atlas"),
            ) else {
                continue;
            };
            let images = if dir.join("images").is_dir() {
                dir.join("images")
            } else {
                dir.clone()
            };
            let size = |p: &Path| std::fs::metadata(p).map_or(0, |m| m.len());
            let (Some(rel_dir), Some(rel_json), Some(rel_atlas), Some(rel_images)) = (
                project.relative(&dir),
                project.relative(&json),
                project.relative(&atlas),
                project.relative(&images),
            ) else {
                continue;
            };
            out.push(ReferenceRig {
                source: source
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or_default()
                    .to_owned(),
                name,
                dir: rel_dir,
                json: rel_json,
                atlas: rel_atlas,
                images: rel_images,
                bytes: if images == dir {
                    dir_bytes(&dir)
                } else {
                    size(&json) + size(&atlas) + dir_bytes(&images)
                },
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_from_art_becomes_a_rig_with_its_master() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let mut img = crate::rig::png::Bitmap::blank(8, 8);
        img.data
            .chunks_mut(4)
            .for_each(|p| p.copy_from_slice(&[90, 70, 82, 255]));
        let rel = ".mosim/art/board/results/v1/hero.png";
        let src = dir.path().join(rel);
        std::fs::create_dir_all(src.parent().unwrap()).unwrap();
        std::fs::write(&src, crate::rig::png::encode(&img).unwrap()).unwrap();

        let entry = from_art(&project, "hero", rel).unwrap();
        assert_eq!(entry.id, "hero");
        let master = character_dir(&project, "hero").join("master.png");
        assert!(master.is_file());
        assert!(crate::scene::read(&project, "hero").unwrap().is_some());
        // The same picture opens the same character.
        assert_eq!(from_art(&project, "hero", rel).unwrap().id, "hero");
        // Another master is kept; the picture gets its own character.
        std::fs::write(&master, b"kept").unwrap();
        assert_eq!(from_art(&project, "hero", rel).unwrap().id, "hero-2");
        assert_eq!(std::fs::read(&master).unwrap(), b"kept");
        assert!(from_art(&project, "hero", "../outside.png").is_err());
    }
}
