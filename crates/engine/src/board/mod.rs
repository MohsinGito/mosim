//! Boards: a free whiteboard the user and an agent both edit, as small files Mosim draws.
//!
//! One board is one folder. Each item is its own file, so the agent and the user never overwrite
//! each other's items; where each item sits is the UI's alone:
//!
//! - `items/<id>.json`: one item ([`Item`]);
//! - `mockups/<id>.html|svg`: a mockup's source (the mockup guide, `sections/mockup-guide.md`);
//! - `media/<id>.<ext>`: a picture, a game grab, a clip or a voice note (`<id>.txt`: its
//!   transcript);
//! - `sketches/<id>.svg`: a freehand drawing;
//! - `positions.json`: id → `[x, y]` (the UI's moves, and an agent's [`place`]); items without
//!   one are placed by Mosim along the top, so the board grows upward;
//! - `planned.json`: id → hash of each item when tasks were last made from the board;
//! - `.trash/`: the files of deleted items, kept a day so an undo can bring them back.
//!
//! A board is named by a key ([`dir_of`]): a release id for its plan board
//! (`.mosim/releases/<id>/plan/`), `design` for the design board (`.mosim/design/board/`, where
//! `planned.json` is what the docs were written from), `design:<doc>` for a design part's board
//! (`.mosim/design/parts/<doc>/`: the pictures of one doc), or a session id for the board the user and
//! that session's agent share (`.mosim/boards/<id>/`). [`check`] is the free check an agent's turn ends with, and
//! `mosim board` reads and checks either.

pub mod cards;
pub mod check;
pub mod read;
pub mod tidy;
pub mod views;

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;

use crate::error::{Error, Result};

/// What a board item is.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, rename = "BoardItemType")]
pub enum ItemType {
    /// A sticky: an idea, a rule, a number, a doubt.
    #[default]
    Note,
    /// Loose words written straight on the board.
    Text,
    /// A screen or moment as a mockup file (`mockups/<id>.html` or `.svg`).
    Mockup,
    /// A picture, a reference or a grab of the game (`media/<id>.png`).
    Image,
    /// A freehand drawing (`sketches/<id>.svg`).
    Sketch,
    /// A voice note (`media/<id>.webm`, its transcript in `media/<id>.txt` when there is one).
    Voice,
    /// A video (`media/<id>.mp4`), played muted on a click.
    Clip,
    /// Something Mosim already knows, drawn from its own file each time ([`cards`]): `card` says
    /// which kind, `of` what it shows.
    Card,
    /// Moments in order, as a comic strip ([`views`]): `panels`, each a picture and a few words.
    Storyboard,
    /// Options side by side, one to pick ([`views`]): `options`; the pick is `answer`.
    Compare,
    /// The agent's question, pinned next to the item it's about, with answers to tap.
    Question,
    /// A line from one item to another, with a word on it that says how they relate.
    Arrow,
    /// A named frame the user draws around items: everything whose middle lies inside it
    /// belongs to it (measured from where things sit, like the user sees it).
    Group,
}

/// One thing on a board.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields, rename = "BoardItem")]
pub struct Item {
    /// The file's name; filled in on load.
    #[serde(default)]
    pub id: String,
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub kind: ItemType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// The item's file, relative to the board (`mockups/boss.html`, `media/grab-1.png`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<String>,
    /// Who made it: `user` or `agent`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    /// Questions: the item it's about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
    /// Questions: answers to tap.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<String>>")]
    pub answers: Vec<String>,
    /// Questions: what the user answered. Compares: the option they picked (its title).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    /// Storyboards: the panels, in order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<views::Panel>>")]
    pub panels: Vec<views::Panel>,
    /// Compares: the options, side by side.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<views::Choice>>")]
    pub options: Vec<views::Choice>,
    /// Compares: what the options are scored on (each option's `scores`), drawn as a map and a table.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<views::Measure>>")]
    pub measures: Vec<views::Measure>,
    /// Compares: the two measures the map shows, across and up (the user picks them; unset: the
    /// first two).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub axes: Option<[String; 2]>,
    /// Mockups: what the user picked in its choices (`data-mosim-ask` → its picked answers).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[ts(optional, as = "Option<BTreeMap<String, Vec<String>>>")]
    pub picked: BTreeMap<String, Vec<String>>,
    /// Arrows: the two ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    /// Arrows: what kind of link it is, picked from [`ARROW_RELATIONS`] (unset: none said).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relation: Option<String>,
    /// Arrows: the user's own words on the line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Notes: `yellow`, `pink`, `blue` or `green`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Width and height on the board; unset: the type's size. Mockups, storyboards and compares:
    /// the screen size their pictures are drawn at (unset: a portrait phone), scaled on the board.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<[f64; 2]>,
    /// Mockups: how much bigger or smaller the user made it on the board (unset: 1, its usual
    /// width). Its `size` stays the screen's design size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<f64>,
    /// Mockups, pictures and sketches: the screen or thing it pictures (`ui:dialogue`). Tasks
    /// and checklist items naming that ref show this picture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shows: Option<String>,
    /// Mockups, pictures and sketches: the user's verdict, `this` ("This is it": make it like
    /// this) or `not` ("Not like this").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mark: Option<String>,
    /// Cards: which kind (`steps`, `show`, `made`; [`cards::all`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<String>,
    /// Cards: what it shows (`moment:fight.hit`, `recipe:feel/run-attack`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub of: Option<String>,
    /// Show cards: a reference clip beside it (`clip:<file>@<seconds>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beside: Option<String>,
    /// Where it sits (from `positions.json`; [`write_item`] never writes it to the item's file).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<[f64; 2]>,
}

/// A board as the UI shows it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, rename = "Board")]
pub struct Board {
    /// The board folder, from the project root (`.mosim/releases/v0-5/plan`).
    pub dir: String,
    pub items: Vec<Item>,
    /// Items new or changed since tasks were last made from the board.
    pub changed: Vec<String>,
    /// Items gone since then.
    pub removed: Vec<String>,
    /// Tasks have been made from this board at least once.
    pub planned: bool,
    /// Files that couldn't be read, with why.
    pub issues: Vec<String>,
}

/// The kinds of link an arrow may be, as the user picks them.
pub const ARROW_RELATIONS: &[&str] = &["leads to", "becomes", "part of", "like this"];

/// Colours a note may have.
pub const NOTE_COLORS: &[&str] = &["yellow", "pink", "blue", "green"];

fn items_dir(dir: &Path) -> PathBuf {
    dir.join("items")
}

fn positions_path(dir: &Path) -> PathBuf {
    dir.join("positions.json")
}

fn planned_path(dir: &Path) -> PathBuf {
    dir.join("planned.json")
}

/// Where session boards live, from the project root.
pub const SESSION_BOARDS: &str = ".mosim/boards";

/// The design board's key, and its folder from the project root.
pub const DESIGN: &str = "design";
pub const DESIGN_BOARD: &str = ".mosim/design/board";

/// A design part's board key starts with this, then the doc's id (`design:features/pets`).
pub const PART: &str = "design:";
/// Where the design parts' boards live, from the project root: one folder per doc, its id with
/// `/` as `--` (`features--pets`).
pub const PARTS_DIR: &str = ".mosim/design/parts";

/// A design part's board key for a doc id (`features/pets` → `design:features/pets`).
#[must_use]
pub fn part_key(doc: &str) -> String {
    format!("{PART}{doc}")
}

/// The doc id a part board key names, when it's one and a safe id.
#[must_use]
pub fn part_doc(key: &str) -> Option<&str> {
    let id = key.strip_prefix(PART)?;
    let safe = !id.is_empty()
        && !id.starts_with('/')
        && !id.ends_with('/')
        && !id.contains("--")
        && id
            .split('/')
            .all(|s| !s.is_empty() && s != "." && s != "..")
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '/' | '.'));
    safe.then_some(id)
}

/// The part board key a project file is in (`.mosim/design/parts/features--pets/…` →
/// `design:features/pets`).
#[must_use]
pub fn part_of(rel: &str) -> Option<String> {
    let rest = rel.strip_prefix(PARTS_DIR)?.strip_prefix('/')?;
    let folder = rest.split('/').next().filter(|f| !f.is_empty())?;
    Some(part_key(&folder.replace("--", "/")))
}

/// A board's folder by its key: a release id (`v0-5`: its plan board), `design` (the design
/// board), `design:<doc>` (a design part's board) or a session id (`s20261123-…`: that
/// session's board).
pub fn dir_of(project: &mosim_project::Project, key: &str) -> Result<PathBuf> {
    if key.starts_with(PART) {
        let doc = part_doc(key).ok_or_else(|| Error::Invalid(format!("bad part board {key:?}")))?;
        return Ok(project.root().join(PARTS_DIR).join(doc.replace('/', "--")));
    }
    if key == DESIGN {
        return Ok(project.root().join(DESIGN_BOARD));
    }
    if key.starts_with(crate::recipes::PREFIX) {
        return crate::recipes::board_dir(project, key);
    }
    if key.starts_with('v') {
        // A release that isn't there has no board (writing one would leave a stray folder).
        if !crate::releases::release_dir(project, key)?.is_dir() {
            return Err(Error::Invalid(format!("there's no release {key}")));
        }
        return crate::releases::plan_dir(project, key);
    }
    if !key.starts_with('s') {
        return Err(Error::Invalid(format!(
            "bad board {key:?} (a release id like v0-5, `design`, `design:<doc id>`, `recipe:<direction>/<id>`, or a session id)"
        )));
    }
    // Refuses ids that would leave the folder.
    crate::sessions::session_dir(project, key)?;
    Ok(project.root().join(SESSION_BOARDS).join(key))
}

/// The session whose board a project file is in (`.mosim/boards/<id>/…` → `<id>`).
#[must_use]
pub fn session_of(rel: &str) -> Option<&str> {
    let rest = rel.strip_prefix(SESSION_BOARDS)?.strip_prefix('/')?;
    rest.split('/').next().filter(|id| !id.is_empty())
}

/// Refuses ids that aren't lowercase words with dashes (they're file names).
pub fn check_id(id: &str) -> Result<()> {
    if mosim_project::content::is_valid_id(id) && !id.contains("..") && id.len() <= 64 {
        Ok(())
    } else {
        Err(Error::Invalid(format!(
            "bad board item id {id:?} (lowercase letters, digits and dashes)"
        )))
    }
}

/// The schema each item file follows (`schemas/plan-board.schema.json`).
pub const ITEM_SCHEMA: &str = "plan-board";

/// Every item file, by id, as written. A file that breaks [`ITEM_SCHEMA`] is still loaded when
/// it can be; what's wrong goes in the issues, so the free check sends it back to the agent.
fn raw_items(dir: &Path) -> (BTreeMap<String, Item>, Vec<String>) {
    let mut items = BTreeMap::new();
    let mut issues = Vec::new();
    let mut entries: Vec<PathBuf> = std::fs::read_dir(items_dir(dir))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    entries.sort();
    for path in entries {
        let Some(id) = path.file_stem().and_then(|s| s.to_str()).map(str::to_owned) else {
            continue;
        };
        let value = match fsutil::read_json::<serde_json::Value>(&path) {
            Ok(v) => v,
            Err(e) => {
                issues.push(format!("items/{id}.json: {e}"));
                continue;
            }
        };
        for issue in mosim_project::schema::validate(ITEM_SCHEMA, &value) {
            let at = if issue.pointer.is_empty() {
                String::new()
            } else {
                format!(" at {}", issue.pointer)
            };
            issues.push(format!("items/{id}.json{at}: {}", issue.message));
        }
        match serde_json::from_value::<Item>(value) {
            Ok(mut item) => {
                item.id.clone_from(&id);
                items.insert(id, item);
            }
            Err(e) => issues.push(format!("items/{id}.json: {e}")),
        }
    }
    (items, issues)
}

/// An item's words and the size and time of the file it points to: while they stay the same, so
/// does its hash.
type HashKey = (Vec<u8>, PathBuf, u64, SystemTime);

/// Hashes of items with a file, worked out once: every board read used to read every picture and
/// clip on the board in full, which made big boards slow.
static HASHES: LazyLock<Mutex<HashMap<HashKey, String>>> = LazyLock::new(Mutex::default);
/// Past this many, the kept hashes start over.
const HASHES_KEEP: usize = 20_000;

/// The hash of what an item says (its file, and the file it points to).
fn item_hash(dir: &Path, item: &Item) -> String {
    let mut clean = item.clone();
    clean.at = None;
    let json = serde_json::to_vec(&clean).unwrap_or_default();
    let file = item
        .src
        .as_ref()
        .and_then(|src| fsutil::join_inside(dir, src).ok());
    let key = file.as_ref().and_then(|path| {
        let meta = std::fs::metadata(path).ok()?;
        Some((
            json.clone(),
            path.clone(),
            meta.len(),
            meta.modified().ok()?,
        ))
    });
    if let Some(hit) = key
        .as_ref()
        .and_then(|k| HASHES.lock().expect("hashes lock poisoned").get(k).cloned())
    {
        return hit;
    }
    let mut h = Sha256::new();
    h.update(&json);
    if let Some(bytes) = file.and_then(|path| std::fs::read(path).ok()) {
        h.update(&bytes);
    }
    let out = format!("{:x}", h.finalize())[..16].to_owned();
    if let Some(key) = key {
        let mut kept = HASHES.lock().expect("hashes lock poisoned");
        if kept.len() >= HASHES_KEEP {
            kept.clear();
        }
        kept.insert(key, out.clone());
    }
    out
}

/// Reads a board (an empty one when the folder doesn't exist yet).
#[must_use]
pub fn load(root: &Path, dir: &Path) -> Board {
    let (items, issues) = raw_items(dir);
    let positions: BTreeMap<String, [f64; 2]> =
        fsutil::read_json(&positions_path(dir)).unwrap_or_default();
    let planned: Option<BTreeMap<String, String>> = fsutil::read_json(&planned_path(dir)).ok();
    let mut board = Board {
        dir: fsutil::relative_slash(root, dir).unwrap_or_default(),
        planned: planned.is_some(),
        issues,
        ..Board::default()
    };
    let planned = planned.unwrap_or_default();
    for (id, mut item) in items {
        if board.planned && planned.get(&id) != Some(&item_hash(dir, &item)) {
            board.changed.push(id.clone());
        }
        item.at = positions.get(&id).copied();
        board.items.push(item);
    }
    board.removed = planned
        .keys()
        .filter(|id| !board.items.iter().any(|i| &i.id == *id))
        .cloned()
        .collect();
    board
}

/// Where a deleted item's files wait, in case the delete is undone.
fn trash_dir(dir: &Path) -> PathBuf {
    dir.join(".trash")
}

/// How long a deleted item's files are kept for an undo.
const TRASH_KEEP: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// `src`'s place in the trash (its folder kept in the name: `media/a.png` → `.trash/media--a.png`).
fn trashed(dir: &Path, src: &str) -> PathBuf {
    trash_dir(dir).join(src.replace('/', "--"))
}

/// Moves a file (and its transcript) between its place and the trash; quiet when it isn't there.
fn shift(from: &Path, to: &Path) {
    if !from.exists() {
        return;
    }
    if let Some(parent) = to.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::rename(from, to);
    let (from_txt, to_txt) = (from.with_extension("txt"), to.with_extension("txt"));
    if from_txt.exists() {
        let _ = std::fs::rename(from_txt, to_txt);
    }
}

/// Forgets trashed files older than [`TRASH_KEEP`].
fn prune_trash(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(trash_dir(dir)) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > TRASH_KEEP);
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Writes one item (the user's edit, or a question's answer). Keeps fields the UI doesn't send.
/// An item written back after a delete (an undo) gets its files back from the trash.
pub fn write_item(dir: &Path, item: &Item) -> Result<()> {
    check_id(&item.id)?;
    if let Some(src) = &item.src {
        let path = fsutil::join_inside(dir, src)?;
        if !path.exists() {
            shift(&trashed(dir, src), &path);
        }
    }
    let mut clean = item.clone();
    clean.at = None;
    let path = items_dir(dir).join(format!("{}.json", item.id));
    Ok(fsutil::write_json(&path, &clean)?)
}

/// Removes an item, its place, and the arrows and questions pinned to it. Its own files go to the
/// trash for a day, so an undo ([`write_item`] of the same item) brings them back.
pub fn delete_item(dir: &Path, id: &str) -> Result<()> {
    check_id(id)?;
    prune_trash(dir);
    let (items, _) = raw_items(dir);
    let mut gone = vec![id.to_owned()];
    gone.extend(
        items
            .values()
            .filter(|i| {
                i.from.as_deref() == Some(id)
                    || i.to.as_deref() == Some(id)
                    || i.about.as_deref() == Some(id)
            })
            .map(|i| i.id.clone()),
    );
    for g in &gone {
        if let Some(item) = items.get(g) {
            if let Some(src) = &item.src {
                // Only files that belong to this item (named after it).
                if let Ok(path) = fsutil::join_inside(dir, src) {
                    if path.file_stem().and_then(|s| s.to_str()) == Some(g.as_str()) {
                        shift(&path, &trashed(dir, src));
                    }
                }
            }
        }
        let _ = std::fs::remove_file(items_dir(dir).join(format!("{g}.json")));
    }
    let mut positions: BTreeMap<String, [f64; 2]> =
        fsutil::read_json(&positions_path(dir)).unwrap_or_default();
    if gone.iter().any(|g| positions.remove(g).is_some()) {
        fsutil::write_json(&positions_path(dir), &positions)?;
    }
    Ok(())
}

/// Keeps where the user put an item (unset: back to Mosim's placing).
pub fn move_item(dir: &Path, id: &str, at: Option<[f64; 2]>) -> Result<()> {
    check_id(id)?;
    let mut positions: BTreeMap<String, [f64; 2]> =
        fsutil::read_json(&positions_path(dir)).unwrap_or_default();
    match at {
        Some(at) => positions.insert(id.to_owned(), at),
        None => positions.remove(id),
    };
    Ok(fsutil::write_json(&positions_path(dir), &positions)?)
}

/// Where an agent puts an item: its top-left corner and, when given, its new size.
#[derive(Debug, Clone, PartialEq)]
pub struct Spot {
    pub id: String,
    pub at: [f64; 2],
    pub size: Option<[f64; 2]>,
}

/// Places items in one go, at corners measured like `mosim board status` shows them: from the
/// top-left of what's already placed (or the board's own origin when nothing is). Every id must be
/// on the board; nothing changes when one isn't.
pub fn place(dir: &Path, spots: &[Spot]) -> Result<()> {
    let (mut items, _) = raw_items(dir);
    if let Some(s) = spots.iter().find(|s| !items.contains_key(&s.id)) {
        return Err(Error::NotFound(format!("board item {}", s.id)));
    }
    let mut positions: BTreeMap<String, [f64; 2]> =
        fsutil::read_json(&positions_path(dir)).unwrap_or_default();
    let shown = positions
        .iter()
        .filter(|(id, _)| items.get(*id).is_some_and(|i| i.kind != ItemType::Arrow));
    let origin = shown.fold(None, |o: Option<[f64; 2]>, (_, p)| {
        Some(o.map_or(*p, |o| [o[0].min(p[0]), o[1].min(p[1])]))
    });
    let [ox, oy] = origin.unwrap_or([0.0, 0.0]);
    for s in spots {
        positions.insert(s.id.clone(), [s.at[0] + ox, s.at[1] + oy]);
        if let (Some(size), Some(item)) = (s.size, items.get_mut(&s.id)) {
            item.size = Some(size);
            write_item(dir, item)?;
        }
    }
    Ok(fsutil::write_json(&positions_path(dir), &positions)?)
}

/// Lays the whole board out neatly ([`tidy::tidy`]) and saves it: every item's place, and each
/// group's size.
pub fn prettify(dir: &Path) -> Result<()> {
    let board = load(dir, dir);
    let spots = tidy::tidy(&board);
    let mut positions: BTreeMap<String, [f64; 2]> =
        fsutil::read_json(&positions_path(dir)).unwrap_or_default();
    for item in &board.items {
        let Some(spot) = spots.get(&item.id) else {
            continue;
        };
        positions.insert(item.id.clone(), spot.at);
        if spot.size.is_some() && spot.size != item.size {
            write_item(
                dir,
                &Item {
                    size: spot.size,
                    ..item.clone()
                },
            )?;
        }
    }
    Ok(fsutil::write_json(&positions_path(dir), &positions)?)
}

/// The kinds of file the user can put on a board, by extension, and the most each may weigh.
const MEDIA: &[(&str, &str, u64)] = &[
    ("png", "media", 8 << 20),
    ("jpg", "media", 8 << 20),
    ("jpeg", "media", 8 << 20),
    ("webp", "media", 8 << 20),
    ("gif", "media", 8 << 20),
    ("webm", "media", 16 << 20),
    ("ogg", "media", 16 << 20),
    ("m4a", "media", 16 << 20),
    // A clip travels to the board in one message (the socket takes 32 MB, base64 adds a third).
    ("mp4", "media", 20 << 20),
    ("svg", "sketches", 512 << 10),
];

/// Saves a file the user dropped, grabbed, drew or recorded for item `id`; returns its `src`.
pub fn save_media(dir: &Path, id: &str, ext: &str, bytes: &[u8]) -> Result<String> {
    check_id(id)?;
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    let Some((_, folder, max)) = MEDIA.iter().find(|(e, _, _)| *e == ext) else {
        return Err(Error::Invalid(format!(
            "can't put a .{ext} file on the board"
        )));
    };
    if bytes.len() as u64 > *max {
        return Err(Error::Invalid(format!(
            "that file is too big for the board (over {} MB)",
            max >> 20
        )));
    }
    if ext == "svg" {
        let text = String::from_utf8_lossy(bytes);
        let problems = check::svg_problems(&text);
        if !problems.is_empty() {
            return Err(Error::Invalid(format!(
                "the drawing can't be shown: {}",
                problems.join("; ")
            )));
        }
    }
    let src = format!("{folder}/{id}.{ext}");
    fsutil::write_atomic(&dir.join(&src), bytes)?;
    Ok(src)
}

/// A free id on a board for a copy of `id` (`id` itself when it's free, else `id-copy`, …).
fn free_id(id: &str, taken: &std::collections::BTreeSet<String>) -> String {
    if !taken.contains(id) {
        return id.to_owned();
    }
    let base: String = id.chars().take(50).collect();
    let base = base.trim_end_matches('-');
    let mut n = 1;
    loop {
        let c = if n == 1 {
            format!("{base}-copy")
        } else {
            format!("{base}-copy-{n}")
        };
        if !taken.contains(&c) {
            return c;
        }
        n += 1;
    }
}

/// Copies items `ids` of board `from` for board `to` (the same board makes duplicates): each
/// item's own file (mockup, picture, drawing, voice note and its transcript) goes into `to` under
/// the item's new id, and the items come back with ids that are free on `to`, their links
/// (arrows, questions) following when both ends came along, and their places on `from`. The
/// items themselves aren't written: the caller puts them on the board (so the copy is one step
/// the user can undo). Ids no longer on `from` are skipped.
pub fn copy_items(from: &Path, to: &Path, ids: &[String]) -> Result<Vec<Item>> {
    let from_board = load(from, from);
    let (mut items, _) = raw_items(from);
    items.retain(|id, _| ids.contains(id));
    let positions: BTreeMap<String, [f64; 2]> =
        fsutil::read_json(&positions_path(from)).unwrap_or_default();
    let (current, _) = raw_items(to);
    let mut taken: std::collections::BTreeSet<String> = current.into_keys().collect();
    let mut new_ids = BTreeMap::new();
    for id in items.keys() {
        let new = free_id(id, &taken);
        check_id(&new)?;
        taken.insert(new.clone());
        new_ids.insert(id.clone(), new);
    }
    let remap = |r: &Option<String>| r.as_ref().and_then(|r| new_ids.get(r).cloned());
    let mut out = Vec::new();
    for (id, item) in &items {
        let mut copy = item.clone();
        copy.id.clone_from(&new_ids[id]);
        // Links to things that aren't on the board go: the check would call them loose ends.
        if item.from.is_some() || item.to.is_some() {
            copy.from = remap(&item.from);
            copy.to = remap(&item.to);
            if copy.from.is_none() || copy.to.is_none() {
                continue;
            }
        }
        if item.about.is_some() {
            copy.about = remap(&item.about);
        }
        if let Some(src) = &item.src {
            let path = fsutil::join_inside(from, src)?;
            if path.is_file() {
                // Same folder and kind of file, named after the copy.
                let (folder, file) = src.rsplit_once('/').unwrap_or(("", src.as_str()));
                let name = match file.rsplit_once('.') {
                    Some((_, ext)) => format!("{}.{ext}", copy.id),
                    None => copy.id.clone(),
                };
                let new_src = if folder.is_empty() {
                    name
                } else {
                    format!("{folder}/{name}")
                };
                let dest = fsutil::join_inside(to, &new_src)?;
                let bytes = std::fs::read(&path)
                    .map_err(|e| Error::Invalid(format!("can't read {src}: {e}")))?;
                fsutil::write_atomic(&dest, &bytes)?;
                let txt = path.with_extension("txt");
                if txt != path && txt.is_file() {
                    if let Ok(t) = std::fs::read(&txt) {
                        fsutil::write_atomic(&dest.with_extension("txt"), &t)?;
                    }
                }
                copy.src = Some(new_src);
            }
        }
        views::copy_pictures(&from_board, from, to, &mut copy);
        copy.at = positions.get(id).copied();
        out.push(copy);
    }
    Ok(out)
}

/// Remembers the board as it is now: what tasks were made from (Make or Update tasks).
pub fn mark_planned(dir: &Path) -> Result<()> {
    let (items, _) = raw_items(dir);
    let hashes: BTreeMap<String, String> = items
        .iter()
        .map(|(id, item)| (id.clone(), item_hash(dir, item)))
        .collect();
    Ok(fsutil::write_json(&planned_path(dir), &hashes)?)
}

/// A board's folder under `.mosim/local/board/`, for what Mosim draws of it.
fn local_key(board: &Board) -> String {
    board
        .dir
        .replace(['/', '.'], "-")
        .trim_matches('-')
        .to_owned()
}

/// A short, readable line for one item: what an agent reads in `mosim board status`.
#[must_use]
pub fn describe(board: &Board, item: &Item) -> String {
    let kind = serde_json::to_value(item.kind)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    let mut line = format!("- `{}` {kind}", item.id);
    if item.by.as_deref() == Some("user") {
        line.push_str(" (user)");
    }
    if let Some(t) = item.title.as_deref().filter(|t| !t.is_empty()) {
        let _ = write!(line, " · {t}");
    }
    if let Some(t) = item.text.as_deref().filter(|t| !t.is_empty()) {
        let _ = write!(line, ": {}", t.replace('\n', " "));
    }
    if let Some(src) = &item.src {
        let _ = write!(line, " · `{}/{src}`", board.dir);
    }
    if let Some(r) = &item.shows {
        let _ = write!(line, " · shows `{r}`");
    }
    if item.kind == ItemType::Clip {
        if let Some(src) = &item.src {
            let _ = write!(
                line,
                " · look inside with `mosim show clip:{}/{src}`",
                board.dir
            );
        }
    }
    if let Some(s) = views::summary(item) {
        let _ = write!(line, " · {s}");
    }
    if let Some(kind) = &item.card {
        let _ = write!(line, " · {kind}");
        if let Some(of) = &item.of {
            let _ = write!(line, " of `{of}`");
        }
        if let Some(b) = &item.beside {
            let _ = write!(line, " beside `{b}`");
        }
    }
    match item.mark.as_deref() {
        Some("this") => line.push_str(" · marked THIS IS IT (make it like this)"),
        Some("not") => line.push_str(" · marked NOT LIKE THIS"),
        _ => {}
    }
    if item.kind == ItemType::Voice && item.text.is_none() {
        line.push_str(" · not transcribed");
    }
    if let (Some(f), Some(t)) = (&item.from, &item.to) {
        let _ = write!(line, " `{f}` → `{t}`");
    }
    if let Some(a) = &item.about {
        let _ = write!(line, " · about `{a}`");
    }
    for (ask, answers) in &item.picked {
        let _ = write!(line, " · picked for \"{ask}\": {}", answers.join(", "));
    }
    if item.kind == ItemType::Question {
        match &item.answer {
            Some(a) => {
                let _ = write!(line, " · answered: {a}");
            }
            None => line.push_str(" · not answered yet"),
        }
    }
    if board.changed.contains(&item.id) {
        line.push_str(if is_design_board(board) {
            " · NEW/CHANGED since the docs were written"
        } else {
            " · NEW/CHANGED since the last plan"
        });
    }
    line
}

/// What the user pointed at, as a line for the agent: an item (`boss`), or one panel or option of
/// a storyboard or compare (`story#3`, counted from 1). None when it isn't on the board.
#[must_use]
pub fn describe_pointed(board: &Board, dir: &Path, pointed: &str) -> Option<String> {
    let (id, part) = match pointed.split_once('#') {
        Some((id, n)) => (id, n.parse::<usize>().ok()),
        None => (pointed, None),
    };
    let item = board.items.iter().find(|i| i.id == id)?;
    let mut line = describe(board, item);
    if let Some(n) = part.filter(|n| *n > 0) {
        if let Some(words) = views::words(board, dir, item).get(n - 1) {
            let what = if item.kind == ItemType::Compare {
                "option"
            } else {
                "panel"
            };
            let _ = write!(line, "\n  only its {what} {words}");
        }
    }
    Some(line)
}

/// Whether the board is a session's own (`.mosim/boards/<session>/`): ideas, never tasks.
#[must_use]
pub fn is_session_board(board: &Board) -> bool {
    board
        .dir
        .strip_prefix(SESSION_BOARDS)
        .is_some_and(|rest| rest.starts_with('/'))
}

/// Whether the board is the design board (`.mosim/design/board/`): the docs are written from it.
#[must_use]
pub fn is_design_board(board: &Board) -> bool {
    board.dir == DESIGN_BOARD
}

/// The board as text: every item, what changed since the last plan (a release's plan board),
/// and open problems.
#[must_use]
pub fn status(board: &Board) -> String {
    let mut out = String::new();
    if board.items.is_empty() {
        let _ = writeln!(out, "The board `{}` is empty.", board.dir);
    } else {
        let _ = writeln!(out, "Board `{}`: {} items.", board.dir, board.items.len());
        for item in &board.items {
            out.push_str(&describe(board, item));
            out.push('\n');
        }
    }
    out.push_str(&plan_and_problems(board));
    out
}

/// The end of a board's status: where it stands against its tasks (a release's plan board) and
/// the files that couldn't be read.
#[must_use]
pub fn plan_and_problems(board: &Board) -> String {
    let mut out = String::new();
    if is_session_board(board) || board.dir.starts_with(&format!("{PARTS_DIR}/")) {
        // Ideas talked through, or a design part's pictures (its doc is the truth): no tasks
        // are made from it.
    } else if is_design_board(board) {
        if !board.planned {
            out.push_str("\nThe docs haven't been written from it yet.\n");
        } else if board.changed.is_empty() && board.removed.is_empty() {
            out.push_str("\nNothing changed since the docs were written from it.\n");
        } else {
            let _ = writeln!(
                out,
                "\nSince the docs were written from it: {} new or changed, {} removed.",
                board.changed.len(),
                board.removed.len()
            );
        }
    } else if board.planned {
        if board.changed.is_empty() && board.removed.is_empty() {
            out.push_str("\nNothing changed since tasks were last made from it.\n");
        } else {
            let _ = writeln!(
                out,
                "\nSince tasks were last made from it: {} new or changed, {} removed{}.",
                board.changed.len(),
                board.removed.len(),
                if board.removed.is_empty() {
                    String::new()
                } else {
                    format!(" ({})", board.removed.join(", "))
                }
            );
        }
    } else {
        out.push_str("\nNo tasks have been made from it yet.\n");
    }
    for issue in &board.issues {
        let _ = writeln!(out, "Problem: {issue}");
    }
    out
}

#[cfg(test)]
mod tests;

/// The file item `id` draws (a mockup page, a drawing, a picture) and its size on the board.
pub fn item_file(
    project: &mosim_project::Project,
    dir: &Path,
    id: &str,
) -> Result<(PathBuf, [f64; 2])> {
    check_id(id)?;
    let board = load(project.root(), dir);
    let item = board
        .items
        .iter()
        .find(|i| i.id == id)
        .ok_or_else(|| Error::NotFound(format!("board item {id}")))?;
    let src = item.src.as_deref().ok_or_else(|| {
        Error::Invalid(format!(
            "`{id}` has no file to draw (Mosim draws it: `mosim board status <board> --frame <its frame>` shows it sharp)"
        ))
    })?;
    let file = fsutil::join_inside(dir, src)?;
    if !file.is_file() {
        return Err(Error::NotFound(src.to_owned()));
    }
    Ok((file, item.size.unwrap_or([390.0, 844.0])))
}

/// The screen size a page in a board's folder is made at (`<board>/mockups/shop.html`): its
/// mockup's `size`, else that of a storyboard or compare showing it, else a portrait phone.
#[must_use]
pub fn page_size(file: &Path) -> [f64; 2] {
    let found = (|| {
        let dir = file.parent()?.parent()?;
        let src = fsutil::relative_slash(dir, file)?;
        let (items, _) = raw_items(dir);
        let by_src = items
            .values()
            .find(|i| i.src.as_deref() == Some(src.as_str()));
        if let Some(item) = by_src {
            return Some(item.size.unwrap_or(views::SCREEN));
        }
        let shows = |p: &Option<String>| p.as_deref() == Some(src.as_str());
        items
            .values()
            .find(|i| {
                i.panels.iter().any(|p| shows(&p.picture))
                    || i.options.iter().any(|o| shows(&o.picture))
            })
            .map(|i| i.size.unwrap_or(views::SCREEN))
    })();
    found.unwrap_or(views::SCREEN)
}

/// Adds a picture or clip file (a game grab, an art result, a reference) to the board as an
/// image, drawing or clip item made by `by`; returns the item.
pub fn add_picture(
    dir: &Path,
    id: &str,
    file: &Path,
    title: Option<&str>,
    shows: Option<&str>,
    by: &str,
) -> Result<Item> {
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let bytes = std::fs::read(file)
        .map_err(|e| Error::Invalid(format!("can't read {}: {e}", file.display())))?;
    let src = save_media(dir, id, &ext, &bytes)?;
    let item = Item {
        id: id.to_owned(),
        kind: match ext.as_str() {
            "svg" => ItemType::Sketch,
            "mp4" => ItemType::Clip,
            _ => ItemType::Image,
        },
        title: title.map(str::to_owned),
        src: Some(src),
        by: Some(by.to_owned()),
        shows: shows.map(str::to_owned),
        ..Item::default()
    };
    write_item(dir, &item)?;
    Ok(item)
}
