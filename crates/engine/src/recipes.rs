//! Recipes (plan `directions-recipes.md`): one per kind of moment or thing in a direction ("Run
//! attack" in Feel, "Monsters" in Look), the whole chain step by step, written by agents from what
//! the user brings. A recipe is one file, `.mosim/direction/recipes/<card>/<id>.recipe.json`.
//!
//! What was made from what is written down, never guessed: a built file names its recipe
//! (`"recipe": "feel/run-attack"`, a layer's `"step": "<id>"`, plain-code steps in `"steps"`), and
//! when an agent's session ends having changed such a file, Mosim notes the recipe's version in
//! `made.json`. From those two facts Mosim says where a recipe is used, which of those were made
//! from an older version, and which steps nothing names yet. Labels the user sees, never checks.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_index::Index;
use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::util::today;

/// A recipe file's suffix.
pub const SUFFIX: &str = ".recipe.json";
/// A recipe's board key and ref prefix (`recipe:feel/run-attack`).
pub const PREFIX: &str = "recipe:";

/// One step of a recipe. `t`, `duration`, `target` and `label` are a feel layer's fields, so a
/// recipe and a built moment line up on the same timeline.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct RecipeStep {
    pub id: String,
    /// Start, in ms.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub t: Option<f64>,
    /// How long it lasts, in ms.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration: Option<f64>,
    pub target: String,
    pub label: String,
    /// What happens, in plain words.
    pub what: String,
    /// `reference` (measured, with where), `user` (their pick) or `guess` (Mosim's).
    pub source: String,
    /// What changes with size (`elite`, `boss`).
    pub sizes: BTreeMap<String, String>,
}

/// One piece of art a recipe uses. No `src` means it is still to be made.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct RecipeArt {
    pub name: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub src: Option<String>,
}

/// How it gets built, in plain words. Kept current by the agent that builds it; not part of the
/// recipe's version (it records how the decision was built, not the decision).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct RecipeMade {
    pub pattern: String,
    pub art: Vec<RecipeArt>,
    pub code: String,
}

/// A picture or clip marked "this is it" or "not like this".
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct RecipeExample {
    pub r#ref: String,
    pub mark: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// One decision, dated: who made it and what it was.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct RecipeLog {
    pub at: String,
    pub by: String,
    pub text: String,
}

/// One recipe, as its file says. Every text field is free: Mosim draws what is there.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct Recipe {
    pub id: String,
    pub direction: String,
    pub name: String,
    pub words: String,
    /// `light`, `solid` or `showpiece`: how much this moment should get.
    pub effort: String,
    pub steps: Vec<RecipeStep>,
    pub lines: Vec<String>,
    /// Recipes in other directions this one is made of (`vfx/burst`).
    pub uses: Vec<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub made: Option<RecipeMade>,
    pub examples: Vec<RecipeExample>,
    pub from: Vec<String>,
    pub log: Vec<RecipeLog>,
}

/// A recipe with where it lives and its version.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RecipeInfo {
    /// `<card>/<id>`.
    pub key: String,
    pub path: String,
    /// A short hash of what the user decided (words, effort, steps, lines, examples).
    pub version: String,
    pub recipe: Recipe,
}

/// A recipe file Mosim couldn't read, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Unreadable {
    pub path: String,
    pub error: String,
}

/// Every recipe of a game.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RecipeBook {
    pub recipes: Vec<RecipeInfo>,
    pub unreadable: Vec<Unreadable>,
}

/// A built thing that names a recipe.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RecipeUse {
    /// The item that names it (`moment:fight.hit`), when the index knows it.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#ref: Option<String>,
    pub path: String,
    /// The recipe version it was last made from, when an agent's session made it.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// Made from an older version than the recipe has now.
    pub older: bool,
}

/// A recipe and what the game has made from it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RecipeState {
    pub info: RecipeInfo,
    pub used: Vec<RecipeUse>,
    /// Step ids no built thing names yet.
    pub not_built: Vec<String>,
}

/// What `made.json` records for one built file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MadeEntry {
    pub recipe: String,
    pub version: String,
    pub at: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
}

#[must_use]
pub fn recipes_dir(project: &Project) -> PathBuf {
    project.direction_dir().join("recipes")
}

fn made_path(project: &Project) -> PathBuf {
    project.direction_dir().join("made.json")
}

/// `recipe:feel/run-attack` or `feel/run-attack` → `("feel", "run-attack")`.
pub fn split_key(key: &str) -> Result<(&str, &str)> {
    let key = key.strip_prefix(PREFIX).unwrap_or(key);
    let ok = |s: &str| mosim_project::content::is_valid_id(s) && !s.contains('.');
    match key.split_once('/') {
        Some((card, id)) if ok(card) && ok(id) => Ok((card, id)),
        _ => Err(Error::Invalid(format!(
            "bad recipe {key:?} (expected <direction>/<id>, like feel/run-attack)"
        ))),
    }
}

/// Where a recipe's file is.
pub fn path_of(project: &Project, key: &str) -> Result<PathBuf> {
    let (card, id) = split_key(key)?;
    Ok(recipes_dir(project)
        .join(card)
        .join(format!("{id}{SUFFIX}")))
}

/// Where a recipe's board is (`recipe:<card>/<id>`).
pub fn board_dir(project: &Project, key: &str) -> Result<PathBuf> {
    let (card, id) = split_key(key)?;
    Ok(recipes_dir(project).join(card).join(id).join("board"))
}

/// The recipe board a project file is in (`.mosim/direction/recipes/feel/run-attack/board/…` →
/// `recipe:feel/run-attack`).
#[must_use]
pub fn board_of(rel: &str) -> Option<String> {
    let rest = rel.strip_prefix(".mosim/direction/recipes/")?;
    let mut parts = rest.split('/');
    let (card, id, board) = (parts.next()?, parts.next()?, parts.next()?);
    (board == "board" && split_key(&format!("{card}/{id}")).is_ok())
        .then(|| format!("{PREFIX}{card}/{id}"))
}

/// A short hash of what the user decided: words, effort, steps, lines and examples.
#[must_use]
pub fn version(recipe: &Recipe) -> String {
    let decided = serde_json::json!([
        recipe.words,
        recipe.effort,
        recipe.steps,
        recipe.lines,
        recipe.examples,
    ]);
    let mut h = Sha256::new();
    h.update(serde_json::to_vec(&decided).unwrap_or_default());
    format!("{:x}", h.finalize())[..12].to_owned()
}

fn read_one(project: &Project, card: &str, id: &str, path: &Path) -> Result<RecipeInfo> {
    let mut recipe: Recipe = fsutil::read_json(path)?;
    // The file's place says what it is; its own fields may be missing.
    id.clone_into(&mut recipe.id);
    card.clone_into(&mut recipe.direction);
    if recipe.name.trim().is_empty() {
        recipe.name = id.replace('-', " ");
    }
    Ok(RecipeInfo {
        key: format!("{card}/{id}"),
        path: project.relative(path).unwrap_or_default(),
        version: version(&recipe),
        recipe,
    })
}

/// One recipe.
pub fn load(project: &Project, key: &str) -> Result<RecipeInfo> {
    let (card, id) = split_key(key)?;
    let path = path_of(project, key)?;
    if !path.is_file() {
        return Err(Error::NotFound(format!("recipe {card}/{id}")));
    }
    read_one(project, card, id, &path)
}

fn sorted_entries(dir: &Path) -> Vec<std::fs::DirEntry> {
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .map(|r| r.flatten().collect())
        .unwrap_or_default();
    entries.sort_by_key(std::fs::DirEntry::file_name);
    entries
}

/// Every recipe, by direction then id. `card` keeps one direction's.
#[must_use]
pub fn load_all(project: &Project, card: Option<&str>) -> RecipeBook {
    let mut book = RecipeBook::default();
    for dir in sorted_entries(&recipes_dir(project)) {
        let name = dir.file_name().to_string_lossy().into_owned();
        if !dir.path().is_dir() || card.is_some_and(|c| c != name) {
            continue;
        }
        for file in sorted_entries(&dir.path()) {
            let file_name = file.file_name().to_string_lossy().into_owned();
            let Some(id) = file_name.strip_suffix(SUFFIX) else {
                continue;
            };
            match read_one(project, &name, id, &file.path()) {
                Ok(info) => book.recipes.push(info),
                Err(err) => book.unreadable.push(Unreadable {
                    path: project.relative(&file.path()).unwrap_or_default(),
                    error: err.to_string(),
                }),
            }
        }
    }
    book
}

/// `made.json`: built file → the recipe and version it was made from.
#[must_use]
pub fn load_made(project: &Project) -> BTreeMap<String, MadeEntry> {
    fsutil::read_json(&made_path(project)).unwrap_or_default()
}

/// The recipe a built file names (`"recipe": "feel/run-attack"`), if any.
fn named_recipe(json: &Value) -> Option<String> {
    let key = json.get("recipe")?.as_str()?;
    split_key(key).ok().map(|(c, i)| format!("{c}/{i}"))
}

/// The steps a built file names: every `"step"` in it, and its `"steps"` list.
fn named_steps(json: &Value, out: &mut Vec<String>) {
    match json {
        Value::Object(map) => {
            for (key, value) in map {
                match (key.as_str(), value) {
                    ("step", Value::String(s)) => out.push(s.clone()),
                    ("steps", Value::Array(list)) => {
                        out.extend(list.iter().filter_map(Value::as_str).map(str::to_owned));
                    }
                    _ => named_steps(value, out),
                }
            }
        }
        Value::Array(list) => list.iter().for_each(|v| named_steps(v, out)),
        _ => {}
    }
}

/// After an agent's session: for each file it changed that names a recipe, notes the recipe's
/// version now in `made.json`. Returns the files noted.
pub fn note_made(
    project: &Project,
    touched: &[String],
    session: Option<&str>,
) -> Result<Vec<String>> {
    let mut made = load_made(project);
    let mut noted = Vec::new();
    for rel in touched {
        let has_ext = |ext: &str| {
            std::path::Path::new(rel)
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case(ext))
        };
        if !has_ext("json") || rel.ends_with(SUFFIX) {
            continue;
        }
        let Ok(path) = fsutil::join_inside(project.root(), rel) else {
            continue;
        };
        let Some(key) = std::fs::read_to_string(&path)
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|json| named_recipe(&json))
        else {
            continue;
        };
        let Ok(info) = load(project, &key) else {
            continue;
        };
        made.insert(
            rel.clone(),
            MadeEntry {
                recipe: key,
                version: info.version,
                at: today(),
                session: session.map(str::to_owned),
            },
        );
        noted.push(rel.clone());
    }
    if !noted.is_empty() {
        fsutil::write_json(&made_path(project), &made)?;
    }
    Ok(noted)
}

/// A recipe with where the game uses it: the files that name it (from the index), the version
/// each was made from, and the steps none of them names yet.
pub fn state_of(
    project: &Project,
    index: &Index,
    info: RecipeInfo,
    made: &BTreeMap<String, MadeEntry>,
) -> Result<RecipeState> {
    let mut used: Vec<RecipeUse> = Vec::new();
    let mut named = Vec::new();
    for usage in index.uses(&format!("{PREFIX}{}", info.key))? {
        // Another recipe that uses this one is not a built thing.
        if usage.path.ends_with(SUFFIX) || used.iter().any(|u| u.path == usage.path) {
            continue;
        }
        if let Some(json) = fsutil::join_inside(project.root(), &usage.path)
            .ok()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        {
            named_steps(&json, &mut named);
        }
        let version = made
            .get(&usage.path)
            .filter(|m| m.recipe == info.key)
            .map(|m| m.version.clone());
        used.push(RecipeUse {
            r#ref: usage.from_ref,
            older: version.as_ref().is_some_and(|v| *v != info.version),
            version,
            path: usage.path,
        });
    }
    let not_built = info
        .recipe
        .steps
        .iter()
        .filter(|s| !s.id.is_empty() && !named.contains(&s.id))
        .map(|s| s.id.clone())
        .collect();
    Ok(RecipeState {
        info,
        used,
        not_built,
    })
}

/// Every recipe's state (one direction's with `card`).
pub fn states(
    project: &Project,
    index: &Index,
    card: Option<&str>,
) -> Result<(Vec<RecipeState>, Vec<Unreadable>)> {
    let book = load_all(project, card);
    let made = load_made(project);
    let states = book
        .recipes
        .into_iter()
        .map(|info| state_of(project, index, info, &made))
        .collect::<Result<_>>()?;
    Ok((states, book.unreadable))
}

/// The efforts a recipe may have, in order.
pub const EFFORTS: [&str; 3] = ["light", "solid", "showpiece"];

/// The user picked how much a moment should get: writes the recipe's `effort` and notes the
/// decision in its `log`. Other fields stay as written.
pub fn set_effort(project: &Project, key: &str, effort: &str) -> Result<RecipeInfo> {
    if !EFFORTS.contains(&effort) {
        return Err(Error::Invalid(format!(
            "effort is one of {} (not {effort:?})",
            EFFORTS.join(", ")
        )));
    }
    let path = path_of(project, key)?;
    let mut json: Value = fsutil::read_json(&path)?;
    let Some(map) = json.as_object_mut() else {
        return Err(Error::Invalid(format!("{key} isn't a JSON object")));
    };
    map.insert("effort".into(), Value::String(effort.to_owned()));
    let log = map.entry("log").or_insert_with(|| Value::Array(Vec::new()));
    if let Some(list) = log.as_array_mut() {
        list.push(serde_json::json!({ "at": today(), "by": "user", "text": format!("Effort: {effort}.") }));
    }
    fsutil::write_json(&path, &json)?;
    load(project, key)
}

/// The clip a recipe's examples point at, as `mosim show` takes it (`clip:<file>`): an example
/// that is a clip, or one the user brought (`brought:<id>`).
fn example_clip(project: &Project, recipe: &Recipe) -> Option<String> {
    let brought = crate::direction::load_brought(project);
    recipe.examples.iter().find_map(|e| {
        if e.r#ref.starts_with("clip:") {
            return Some(e.r#ref.clone());
        }
        let id = e.r#ref.strip_prefix("brought:")?;
        let b = brought.iter().find(|b| b.id == id && b.kind == "clip")?;
        b.file.as_ref().map(|f| format!("clip:{f}"))
    })
}

/// Puts the three cards Mosim keeps from the recipe on a board nothing is on yet: Show (the
/// moment that uses it, with the clip the user brought beside it), Steps (when it has steps) and
/// How it's made. Once an agent or the user has laid the board out, where the cards go is theirs.
pub fn ensure_cards(project: &Project, state: &RecipeState) -> Result<()> {
    let dir = board_dir(project, &state.info.key)?;
    let current = crate::board::load(project.root(), &dir);
    if !current.items.is_empty() {
        return Ok(());
    }
    let of = format!("{PREFIX}{}", state.info.key);
    let clip = example_clip(project, &state.info.recipe);
    let shown = state
        .used
        .iter()
        .find_map(|u| u.r#ref.clone().filter(|r| r.starts_with("moment:")))
        .or_else(|| clip.clone());
    let card = |id: &str, kind: &str, of: String, beside: Option<String>| crate::board::Item {
        id: id.to_owned(),
        kind: crate::board::ItemType::Card,
        card: Some(kind.to_owned()),
        of: Some(of),
        beside,
        by: Some("agent".to_owned()),
        ..crate::board::Item::default()
    };
    let mut cards = Vec::new();
    if let Some(shown) = shown {
        // The clip itself is shown when no moment uses the recipe yet: nothing beside it.
        let beside = clip.filter(|c| *c != shown).map(|c| format!("{c}@0"));
        cards.push((card("show", "show", shown, beside), [0.0, 0.0]));
    }
    if !state.info.recipe.steps.is_empty() {
        cards.push((card("steps", "steps", of.clone(), None), [0.0, 330.0]));
    }
    cards.push((card("made", "made", of, None), [550.0, 0.0]));
    for (item, at) in &cards {
        crate::board::move_item(&dir, &item.id, Some(*at))?;
        crate::board::write_item(&dir, item)?;
    }
    Ok(())
}

/// What a fresh session building a recipe is told: the steps no moment has yet and the moments
/// made from an older version, with where to start.
#[must_use]
pub fn build_task(state: &RecipeState) -> String {
    let key = &state.info.key;
    let r = &state.info.recipe;
    let mut out = format!(
        "Build the recipe `{key}` ({}) into the game. `mosim recipe show {key}` has it step by \
         step; its board is the place to start (`mosim board status {PREFIX}{key}`): the user's \
         clips, notes and answers are there. Look at the reference beside the game with \
         `mosim show <moment> --beside <clip>`. Name the recipe in each file you make from it \
         (`\"recipe\": \"{key}\"`, a layer's `\"step\"`), and keep its `made` true.\n",
        r.name.trim()
    );
    if !state.not_built.is_empty() {
        let _ = writeln!(
            out,
            "\nSteps not in the game yet: {}.",
            state
                .not_built
                .iter()
                .map(|s| format!("`{s}`"))
                .collect::<Vec<_>>()
                .join(", ")
        );
    }
    let older: Vec<String> = state
        .used
        .iter()
        .filter(|u| u.older)
        .map(|u| match &u.r#ref {
            Some(r) => format!("`{r}` (`{}`)", u.path),
            None => format!("`{}`", u.path),
        })
        .collect();
    if !older.is_empty() {
        let _ = writeln!(
            out,
            "\nMade from an older version of the recipe, to bring up to date: {}.",
            older.join(", ")
        );
    }
    out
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

    const RUN_ATTACK: &str = r#"{
      "name": "Run attack",
      "words": "The hero dashes in and hits.",
      "effort": "showpiece",
      "steps": [
        { "id": "cast-ring", "t": 0, "duration": 150, "target": "hero", "label": "Cast ring", "source": "reference" },
        { "id": "punch", "t": 470, "duration": 90, "target": "camera", "label": "Punch", "source": "user",
          "sizes": { "boss": "18 px" } }
      ],
      "uses": ["vfx/burst"],
      "made": { "pattern": "five beats" },
      "log": [{ "at": "2026-12-06", "by": "user", "text": "Camera punch, no shake." }]
    }"#;

    fn write(project: &Project, rel: &str, text: &str) {
        let path = project.root().join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn reads_recipes_and_versions_ignore_how_it_was_made() {
        let (_dir, project) = project();
        write(
            &project,
            ".mosim/direction/recipes/feel/run-attack.recipe.json",
            RUN_ATTACK,
        );
        write(
            &project,
            ".mosim/direction/recipes/feel/broken.recipe.json",
            "{",
        );
        let book = load_all(&project, None);
        assert_eq!(book.recipes.len(), 1);
        assert_eq!(book.unreadable.len(), 1);
        let info = &book.recipes[0];
        assert_eq!(info.key, "feel/run-attack");
        assert_eq!(info.recipe.direction, "feel");
        assert_eq!(info.recipe.steps[1].sizes["boss"], "18 px");

        let mut changed = info.recipe.clone();
        changed.made = Some(RecipeMade::default());
        assert_eq!(version(&changed), info.version);
        changed.effort = "solid".into();
        assert_ne!(version(&changed), info.version);
        assert_eq!(load_all(&project, Some("vfx")).recipes.len(), 0);
        assert!(split_key("../x").is_err());
        assert_eq!(split_key("recipe:feel/a").unwrap(), ("feel", "a"));
    }

    #[test]
    fn notes_what_was_made_and_says_what_is_older_or_not_built() {
        let (_dir, project) = project();
        write(
            &project,
            ".mosim/direction/recipes/feel/run-attack.recipe.json",
            RUN_ATTACK,
        );
        write(
            &project,
            "src/fx/hit.feel.json",
            r#"{ "recipe": "feel/run-attack", "layers": [{ "t": 0, "type": "ring", "step": "cast-ring" }] }"#,
        );
        let noted = note_made(
            &project,
            &["src/fx/hit.feel.json".into(), "src/other.json".into()],
            Some("s1"),
        )
        .unwrap();
        assert_eq!(noted, ["src/fx/hit.feel.json"]);

        let mut index = Index::open(&project).unwrap();
        index.refresh().unwrap();
        let (all, _) = states(&project, &index, None).unwrap();
        let state = &all[0];
        assert_eq!(state.used.len(), 1);
        assert_eq!(state.used[0].r#ref.as_deref(), Some("moment:hit"));
        assert!(!state.used[0].older);
        assert_eq!(state.not_built, ["punch"]);

        // The user changes their mind: the moment was made from the older version.
        let path = project
            .root()
            .join(".mosim/direction/recipes/feel/run-attack.recipe.json");
        let text = std::fs::read_to_string(&path).unwrap();
        std::fs::write(&path, text.replace("showpiece", "solid")).unwrap();
        let (all, _) = states(&project, &index, None).unwrap();
        assert!(all[0].used[0].older);
    }

    #[test]
    fn opening_a_recipe_puts_its_cards_on_its_board_and_effort_is_logged() {
        let (_dir, project) = project();
        write(
            &project,
            ".mosim/direction/recipes/feel/run-attack.recipe.json",
            RUN_ATTACK,
        );
        let mut index = Index::open(&project).unwrap();
        index.refresh().unwrap();
        let (all, _) = states(&project, &index, None).unwrap();
        ensure_cards(&project, &all[0]).unwrap();
        let dir = board_dir(&project, "feel/run-attack").unwrap();
        let board = crate::board::load(project.root(), &dir);
        let kinds: Vec<_> = board.items.iter().filter_map(|i| i.card.clone()).collect();
        // No moment uses it and no clip was brought: nothing to show yet.
        assert_eq!(kinds, ["made", "steps"]);
        assert_eq!(
            board_of(".mosim/direction/recipes/feel/run-attack/board/items/made.json").as_deref(),
            Some("recipe:feel/run-attack")
        );
        assert_eq!(
            board_of(".mosim/direction/recipes/feel/run-attack.recipe.json"),
            None
        );

        let info = set_effort(&project, "feel/run-attack", "solid").unwrap();
        assert_eq!(info.recipe.effort, "solid");
        assert_eq!(info.recipe.log.last().unwrap().text, "Effort: solid.");
        assert!(set_effort(&project, "feel/run-attack", "huge").is_err());
        assert!(build_task(&all[0]).contains("`cast-ring`"));
    }
}
