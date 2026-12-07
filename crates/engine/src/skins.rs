//! Reskin (plan doc 28): a new look, story or pace for a game that already works.
//!
//! - [`inventory`]: what's in the game's skin, from what Mosim already indexes (0 tokens), and
//!   what a reskin won't reach (colours and words written straight in code).
//! - A new skin is one folder, `.mosim/skins/<id>/`. It is decided in [`STEPS`]: the style on
//!   the whole game first, then one part at a time (world, characters, feel…). `skin.md` is the
//!   skin's doc: frontmatter, the user's sentence, then one `## <step>` section per step with
//!   what was decided (the agent writes it; a pick adds its line). Each step's picks are in its
//!   folder (`look/` for the style, beside its Look card; `world/`, `characters/`…; options the
//!   agent leaves that aren't art requests in its `options/`), `before/`
//!   has the Before shots and `before.json`. Art requests, sessions and the release stay where
//!   they always live.
//! - [`make_release`] turns an approved skin into one release with `skin: <id>`.
//! - [`check`] is the skin check (0 tokens): it reports, never blocks.
//! - [`seen`]: what the player sees, by section, and what a skin does to each (`changes.json`).

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_index::skin::{Hardcoded, HardcodedKind, is_hex_colour};
use mosim_index::{AssetKind, Index};
use mosim_project::devices::resolve_devices;
use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::releases::edit::{self, NewRelease, set_frontmatter, set_section};
use crate::releases::{Release, ReleaseKind};
use crate::show::capture;
use crate::util::{parse_frontmatter, slug, today};

pub mod seen;

const IMAGE_EXTS: [&str; 5] = ["png", "jpg", "jpeg", "webp", "gif"];
/// A sound can be picked too (the Sounds step).
const AUDIO_EXTS: [&str; 4] = ["mp3", "ogg", "wav", "m4a"];

/// The steps of a new skin, in order, with their `skin.md` heading: the style on the whole game
/// first, then one part of the game at a time.
pub const STEPS: [(&str, &str); 9] = [
    ("style", "Style"),
    ("world", "World"),
    ("characters", "Characters"),
    ("props", "Props"),
    ("screens", "Screens"),
    ("feel", "Feel"),
    ("words", "Story"),
    ("sounds", "Sounds"),
    ("pace", "Pace"),
];

fn heading(step: &str) -> Result<&'static str> {
    STEPS
        .iter()
        .find(|(s, _)| *s == step)
        .map(|(_, h)| *h)
        .ok_or_else(|| Error::Invalid(format!("unknown step {step:?}")))
}

/// The `skin.md` heading of what the user adds when finishing.
const NOTES: &str = "Notes";

/// A step's folder in the skin: the style's picks sit in `look/`, beside its Look card.
fn step_folder(step: &str) -> &str {
    if step == "style" { "look" } else { step }
}

/// The line a pick adds to its step's section in `skin.md`.
fn pick_line(path: &str) -> String {
    format!("- Picked: `{path}`")
}

// ---------------------------------------------------------------------------------------------
// What's in the game

/// One count inside a group (`ui 64`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkinPart {
    pub name: String,
    pub count: u32,
}

/// One row of What's in the game: Art, Characters, Kit, Words, Sounds, Story, Pace, Screens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkinGroup {
    /// `art`, `characters`, `kit`, `words`, `sounds`, `story`, `pace`, `screens`.
    pub id: String,
    pub label: String,
    /// `212 images · 9 folders`; empty when the game has none.
    pub summary: String,
    /// The biggest parts first.
    pub parts: Vec<SkinPart>,
}

/// What's in the game's skin, and what a reskin won't reach.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkinInventory {
    pub groups: Vec<SkinGroup>,
    /// Colours and words written straight in code.
    pub hardcoded: Vec<Hardcoded>,
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

fn parts_of(map: BTreeMap<String, usize>) -> Vec<SkinPart> {
    let mut parts: Vec<SkinPart> = map
        .into_iter()
        .map(|(name, n)| SkinPart {
            name,
            count: count(n),
        })
        .collect();
    parts.sort_by(|a, b| b.count.cmp(&a.count).then(a.name.cmp(&b.name)));
    parts
}

fn object_keys(value: &Value) -> Vec<String> {
    value
        .as_object()
        .map(|o| o.keys().filter(|k| !k.starts_with('$')).cloned().collect())
        .unwrap_or_default()
}

fn read_json_value(path: &Path) -> Value {
    fsutil::read_json::<Value>(path).unwrap_or(Value::Null)
}

fn is_image(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| IMAGE_EXTS.contains(&e.to_ascii_lowercase().as_str()))
}

fn is_pickable(path: &Path) -> bool {
    is_image(path)
        || path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| AUDIO_EXTS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Pictures and sounds a step picked, project-relative and sorted (its folder, not nested).
fn picks_under(project: &Project, dir: &Path) -> Vec<String> {
    let mut out: Vec<String> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && is_pickable(p))
        .filter_map(|p| project.relative(&p))
        .collect();
    out.sort();
    out
}

/// Image files under `dir` (recursive), project-relative and sorted.
fn images_under(project: &Project, dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for entry in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if is_image(&path) {
                if let Some(rel) = project.relative(&path) {
                    out.push(rel);
                }
            }
        }
    }
    out.sort();
    out
}

/// Files under `dir` (recursive) whose name ends with `suffix`.
fn files_ending(dir: &Path, suffix: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for entry in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(suffix))
            {
                out.push(path);
            }
        }
    }
    out.sort();
    out
}

/// The game's images: indexed image assets in its images folder (all of them when it names none).
fn game_images(project: &Project, index: &Index) -> Result<Vec<mosim_index::Asset>> {
    let dir = project
        .config
        .assets
        .images
        .as_deref()
        .map(|d| format!("{}/", d.trim_matches('/')))
        .filter(|d| d != "/");
    Ok(index
        .assets()?
        .into_iter()
        .filter(|a| a.kind == AssetKind::Image)
        .filter(|a| !a.path.starts_with(".mosim/"))
        .filter(|a| dir.as_deref().is_none_or(|d| a.path.starts_with(d)))
        .collect())
}

/// The folder an image is in, under the images folder (`ui`, `icons`), or `(top)`.
fn image_folder(project: &Project, path: &str) -> String {
    let base = project
        .config
        .assets
        .images
        .as_deref()
        .map(|d| d.trim_matches('/').to_owned())
        .unwrap_or_default();
    let rel = if base.is_empty() {
        path
    } else {
        path.strip_prefix(&base)
            .map_or(path, |p| p.trim_start_matches('/'))
    };
    rel.rsplit_once('/')
        .map_or_else(|| "(top)".to_owned(), |(f, _)| f.to_owned())
}

/// Every string under a `text` key of a screen (the game's own or the content folder's), with
/// the screen's ref.
fn layout_words(project: &Project) -> Vec<(String, String)> {
    let screens = crate::content_files::list(project, mosim_project::content::ContentKind::Layout);
    let mut out = Vec::new();
    for (id, path) in screens {
        let mut screen = crate::content_files::read(project, &path);
        // A screen's sample states aren't words the player reads.
        if let Some(obj) = screen.as_object_mut() {
            obj.remove("states");
        }
        let mut found = Vec::new();
        collect_text(&screen, &mut found);
        out.extend(found.into_iter().map(|t| (t, format!("ui:{id}"))));
    }
    out
}

fn collect_text(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            for (key, v) in map {
                match v {
                    Value::String(s) if key == "text" && s.chars().any(char::is_alphabetic) => {
                        out.push(s.clone());
                    }
                    _ => collect_text(v, out),
                }
            }
        }
        Value::Array(items) => items.iter().for_each(|v| collect_text(v, out)),
        _ => {}
    }
}

/// The kit's colours as lowercase `#hex`, by token name.
fn kit_palette(project: &Project) -> BTreeMap<String, String> {
    let tokens = crate::kit::load_tokens(project).unwrap_or(Value::Null);
    tokens
        .get("color")
        .and_then(Value::as_object)
        .map(|o| {
            o.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_ascii_lowercase())))
                .filter(|(_, v)| is_hex_colour(v))
                .collect()
        })
        .unwrap_or_default()
}

/// What's in the game: one row per group, built from the index and the files Mosim reads.
#[allow(clippy::too_many_lines)] // one block per group
pub fn inventory(project: &Project, index: &Index) -> Result<SkinInventory> {
    let content = project.content_dir();
    let hardcoded = index.hardcoded()?;
    let mut groups = Vec::new();

    // Art: the game's images by folder, and the art requests behind them.
    let images = game_images(project, index)?;
    let mut folders: BTreeMap<String, usize> = BTreeMap::new();
    for image in &images {
        *folders
            .entry(image_folder(project, &image.path))
            .or_default() += 1;
    }
    let requests = crate::art::list(project).len();
    let mut summary = Vec::new();
    if !images.is_empty() {
        summary.push(plural(images.len(), "image", "images"));
        summary.push(plural(folders.len(), "folder", "folders"));
    }
    if requests > 0 {
        summary.push(plural(requests, "art request", "art requests"));
    }
    groups.push(SkinGroup {
        id: "art".into(),
        label: "Art".into(),
        summary: summary.join(" · "),
        parts: parts_of(folders),
    });

    // Characters: each one with the pictures in its folder (master, parts, look sheets).
    let characters = crate::characters::list(project);
    let mut pictures: BTreeMap<String, usize> = BTreeMap::new();
    for c in &characters {
        let dir = project.meta_dir().join("characters").join(&c.id);
        pictures.insert(c.id.clone(), images_under(project, &dir).len());
    }
    let total: usize = pictures.values().sum();
    groups.push(SkinGroup {
        id: "characters".into(),
        label: "Characters".into(),
        summary: if characters.is_empty() {
            String::new()
        } else {
            format!(
                "{} · {}",
                characters.len(),
                plural(total, "picture", "pictures")
            )
        },
        parts: parts_of(pictures),
    });

    // Kit: palette, fonts, text styles, slices.
    let tokens = crate::kit::load_tokens(project).unwrap_or(Value::Null);
    let palette = tokens.get("color").map_or(0, |v| object_keys(v).len());
    let fonts = tokens.get("font").map_or(0, |v| object_keys(v).len());
    let styles = tokens.get("text").map_or(0, |v| object_keys(v).len());
    let slices = crate::content_files::slices(project).len();
    let kit: Vec<(&str, usize)> = vec![
        ("palette", palette),
        ("fonts", fonts),
        ("text styles", styles),
        ("slices", slices),
    ];
    groups.push(SkinGroup {
        id: "kit".into(),
        label: "Kit".into(),
        summary: kit
            .iter()
            .filter(|(_, n)| *n > 0)
            .map(|(k, n)| format!("{k} {n}"))
            .collect::<Vec<_>>()
            .join(" · "),
        parts: Vec::new(),
    });

    // Words: text in layouts, and text the code gives Text objects.
    let in_layouts = layout_words(project);
    let in_code = hardcoded
        .iter()
        .filter(|h| h.kind == HardcodedKind::Word)
        .count();
    let mut words: BTreeMap<String, usize> = BTreeMap::new();
    if !in_layouts.is_empty() {
        words.insert("layouts".into(), in_layouts.len());
    }
    if in_code > 0 {
        words.insert("code".into(), in_code);
    }
    let lines = in_layouts.len() + in_code;
    groups.push(SkinGroup {
        id: "words".into(),
        label: "Words".into(),
        summary: if lines == 0 {
            String::new()
        } else {
            plural(lines, "line", "lines")
        },
        parts: parts_of(words),
    });

    // Sounds: moments and their clips, music apart.
    let events = read_json_value(&content.join("audio/events.json"));
    let mut buses: BTreeMap<String, usize> = BTreeMap::new();
    let mut clips = 0;
    if let Some(map) = events.as_object() {
        for event in map
            .iter()
            .filter(|(k, _)| !k.starts_with('$'))
            .map(|(_, v)| v)
        {
            let bus = event
                .get("bus")
                .and_then(Value::as_str)
                .unwrap_or("other")
                .to_owned();
            *buses.entry(bus).or_default() += 1;
            clips += event
                .get("clips")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
        }
    }
    let moments: usize = buses.values().sum();
    groups.push(SkinGroup {
        id: "sounds".into(),
        label: "Sounds".into(),
        summary: if moments == 0 {
            String::new()
        } else {
            format!(
                "{} · {}",
                plural(moments, "moment", "moments"),
                plural(clips, "clip", "clips")
            )
        },
        parts: parts_of(buses),
    });

    // Story: the world doc, the board's characters and places, the writing card.
    let world = project.docs_dir().join("world.md").is_file();
    // The design board's groups by name: who you meet, and where it happens.
    let board = crate::design::load_board(project);
    let of = |words: &[&str]| {
        let groups: Vec<String> = board
            .items
            .iter()
            .filter(|i| i.kind == crate::board::ItemType::Group)
            .filter(|i| {
                let t = i.title.as_deref().unwrap_or_default().to_lowercase();
                words.iter().any(|w| t.contains(w))
            })
            .map(|i| i.id.clone())
            .collect();
        if groups.is_empty() {
            return 0;
        }
        crate::board::read::sub_plan(&board, &groups)
            .iter()
            .filter(|i| {
                !matches!(
                    i.kind,
                    crate::board::ItemType::Group
                        | crate::board::ItemType::Arrow
                        | crate::board::ItemType::Question
                )
            })
            .count()
    };
    let (cast, places) = (
        of(&["who you meet", "character", "cast"]),
        of(&["where it happens", "place", "environment", "world"]),
    );
    let writing = project.direction_dir().join("writing.md").is_file();
    let mut story = Vec::new();
    if world {
        story.push("world".to_owned());
    }
    if cast > 0 {
        story.push(plural(cast, "character", "characters"));
    }
    if places > 0 {
        story.push(plural(places, "place", "places"));
    }
    if writing && !story.is_empty() {
        story.push("writing card".to_owned());
    }
    groups.push(SkinGroup {
        id: "story".into(),
        label: "Story".into(),
        summary: story.join(" · "),
        parts: Vec::new(),
    });

    // Pace: knobs and presets (doc 18), economy curves (doc 17).
    let configs = crate::configs::load_all(project);
    let knobs: usize = configs.iter().map(|c| c.knobs.len()).sum();
    let presets: usize = configs.iter().map(|c| c.presets.len()).sum();
    let curves = files_ending(&content.join("economy/curves"), ".csv").len();
    let mut pace = Vec::new();
    if knobs > 0 {
        pace.push(plural(knobs, "knob", "knobs"));
    }
    if presets > 0 {
        pace.push(plural(presets, "preset", "presets"));
    }
    if curves > 0 {
        pace.push(plural(curves, "curve", "curves"));
    }
    groups.push(SkinGroup {
        id: "pace".into(),
        label: "Pace".into(),
        summary: pace.join(" · "),
        parts: parts_of(
            configs
                .iter()
                .filter(|c| !c.knobs.is_empty())
                .map(|c| (c.name.clone(), c.knobs.len()))
                .collect(),
        ),
    });

    // Screens: layouts with their states, and Scenarios.
    let screens = index.items(&["ui"])?;
    let states: usize = screens.iter().map(|s| s.states.len()).sum();
    let scenarios = index.items(&["scenario"])?.len();
    let mut shown = Vec::new();
    if !screens.is_empty() {
        shown.push(plural(screens.len(), "screen", "screens"));
    }
    if states > 0 {
        shown.push(plural(states, "state", "states"));
    }
    if scenarios > 0 {
        shown.push(plural(scenarios, "Scenario", "Scenarios"));
    }
    groups.push(SkinGroup {
        id: "screens".into(),
        label: "Screens".into(),
        summary: shown.join(" · "),
        parts: Vec::new(),
    });

    Ok(SkinInventory { groups, hardcoded })
}

// ---------------------------------------------------------------------------------------------
// Skins

/// Whether the skin is drawn on this game or on a copy of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum SkinTarget {
    #[default]
    This,
    Copy,
}

impl SkinTarget {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::This => "this",
            Self::Copy => "copy",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum SkinStatus {
    /// The user decides the look; the agents draw.
    #[default]
    Draft,
    /// Approved: ready to become a release.
    Approved,
    /// Its release is planned or being built.
    Building,
    /// Shipped: its look became the game's.
    Shipped,
}

impl SkinStatus {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Approved => "approved",
            Self::Building => "building",
            Self::Shipped => "shipped",
        }
    }
}

/// Where a step stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum CardState {
    /// Nothing decided yet.
    Open,
    /// Left as it is in the game.
    Keep,
    /// The user decided it.
    Approved,
}

/// One step of a new skin: the style, or one part of the game.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkinCard {
    /// A [`STEPS`] id: `style`, `world`, `characters`, `feel`…
    pub id: String,
    pub title: String,
    pub state: CardState,
    /// What the user picked (project-relative pictures or sounds in the step's folder).
    pub picks: Vec<String>,
    /// Options the agent left to pick from that aren't art requests (sounds, a feel clip…):
    /// files in the step's `options/` folder.
    pub options: Vec<String>,
    /// What was decided, in words: the step's section of `skin.md`.
    pub note: String,
}

/// An image in the game when the skin started.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BeforeImage {
    pub path: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// First 16 hex digits of the file's SHA-256: tells a redraw from the same file.
    pub hash: String,
}

/// A line of words in the game when the skin started.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BeforeWord {
    pub text: String,
    /// `ui:shop` or `src/shop.ts:12`.
    pub at: String,
}

/// One Before shot: a screen in its default state, or a Scenario.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BeforeShot {
    /// `ui:shop` or `scenario:boss`.
    pub r#ref: String,
    /// Project-relative PNG, when it was taken.
    pub file: Option<String>,
    pub error: Option<String>,
}

/// `before/before.json`: the game as it was when the skin started.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct Before {
    pub taken: String,
    pub images: Vec<BeforeImage>,
    pub words: Vec<BeforeWord>,
    /// The kit's colours then, lowercase `#hex`.
    pub palette: Vec<String>,
    pub shots: Vec<BeforeShot>,
}

/// One skin, read from its folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Skin {
    pub id: String,
    pub title: String,
    pub target: SkinTarget,
    pub status: SkinStatus,
    /// The release that builds it (`v0-7`).
    pub release: Option<String>,
    /// The user's sentence.
    pub sentence: String,
    /// What the user adds when finishing, for the planner: the `## Notes` section of `skin.md`.
    pub notes: String,
    /// A Configs preset the Pace card picked.
    pub preset: Option<String>,
    pub cards: Vec<SkinCard>,
    /// What the skin does to each thing the player sees ([`seen`] ids), from `changes.json`.
    /// Anything not listed is restyled.
    pub changes: BTreeMap<String, SkinChange>,
    pub before: Option<Before>,
    /// For a copy: the project it was copied from.
    pub copied_from: Option<String>,
    pub created: Option<String>,
    /// Project-relative `skin.md`.
    pub path: String,
}

impl Skin {
    #[must_use]
    pub fn card(&self, id: &str) -> Option<&SkinCard> {
        self.cards.iter().find(|c| c.id == id)
    }

    /// Finishing the skin needs its style decided.
    #[must_use]
    pub fn can_approve(&self) -> bool {
        self.card("style")
            .is_some_and(|c| c.state == CardState::Approved)
    }
}

/// What a skin does to one thing the player sees.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum SkinChange {
    /// Stays as it is.
    Keep,
    /// Same shape, size and place; new look.
    #[default]
    Restyle,
    /// Something new in its place.
    Replace,
}

impl SkinChange {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Keep => "keep",
            Self::Restyle => "restyle",
            Self::Replace => "replace",
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct SkinFrontmatter {
    id: Option<String>,
    title: Option<String>,
    target: SkinTarget,
    status: SkinStatus,
    release: Option<String>,
    keep: Vec<String>,
    approved: Vec<String>,
    preset: Option<String>,
    copied_from: Option<String>,
    created: Option<String>,
}

/// A new skin from the Reskin tab.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct NewSkin {
    pub title: String,
    pub sentence: String,
    pub target: SkinTarget,
}

/// `.mosim/skins/`.
#[must_use]
pub fn skins_dir(project: &Project) -> PathBuf {
    project.meta_dir().join("skins")
}

fn skin_dir(project: &Project, id: &str) -> Result<PathBuf> {
    if !mosim_project::content::is_valid_id(id) {
        return Err(Error::Invalid(format!("{id:?} is not a valid skin id")));
    }
    Ok(skins_dir(project).join(id))
}

fn read_text(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap_or_default()
}

/// The body under `## heading`, trimmed.
fn section<'a>(body: &'a str, heading: &str) -> &'a str {
    crate::releases::section(body, heading).trim()
}

/// A step's section; the Story step's is read from its old heading in skins made before it.
fn note_of<'a>(body: &'a str, heading: &str) -> &'a str {
    match section(body, heading) {
        "" if heading == "Story" => section(body, "Text and story"),
        note => note,
    }
}

fn read_skin(project: &Project, id: &str) -> Result<Skin> {
    let dir = skin_dir(project, id)?;
    let file = dir.join("skin.md");
    let text = fsutil::read_to_string(&file)?;
    let (fm, body) = parse_frontmatter::<SkinFrontmatter>(&text)
        .map_err(|e| Error::Invalid(format!("{}: {e}", file.display())))?;
    let sentence = body
        .split("\n## ")
        .next()
        .unwrap_or_default()
        .trim()
        .to_owned();
    let cards = STEPS
        .iter()
        .map(|&(step, title)| {
            let folder = dir.join(step_folder(step));
            let picks = picks_under(project, &folder);
            let options = picks_under(project, &folder.join("options"));
            let state = if fm.approved.iter().any(|a| a == step) {
                CardState::Approved
            } else if fm.keep.iter().any(|k| k == step) {
                CardState::Keep
            } else {
                CardState::Open
            };
            SkinCard {
                id: step.to_owned(),
                title: title.to_owned(),
                state,
                picks,
                options,
                note: note_of(body, title).to_owned(),
            }
        })
        .collect();
    let before = fsutil::read_json::<Before>(&dir.join("before/before.json")).ok();
    let changes = fsutil::read_json(&dir.join("changes.json")).unwrap_or_default();
    Ok(Skin {
        id: fm.id.clone().unwrap_or_else(|| id.to_owned()),
        title: fm.title.clone().unwrap_or_else(|| id.to_owned()),
        target: fm.target,
        status: fm.status,
        release: fm.release.filter(|r| !r.trim().is_empty()),
        sentence,
        notes: section(body, NOTES).to_owned(),
        preset: fm.preset.filter(|p| !p.trim().is_empty()),
        cards,
        changes,
        before,
        copied_from: fm.copied_from,
        created: fm.created,
        path: project.relative(&file).unwrap_or_default(),
    })
}

/// Every skin, by id. Folders without a readable `skin.md` are skipped.
#[must_use]
pub fn list(project: &Project) -> Vec<Skin> {
    let mut ids: Vec<String> = std::fs::read_dir(skins_dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().join("skin.md").is_file())
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .collect();
    ids.sort();
    ids.iter()
        .filter_map(|id| match read_skin(project, id) {
            Ok(s) => Some(s),
            Err(err) => {
                tracing::warn!(%err, id, "skipping skin");
                None
            }
        })
        .collect()
}

/// One skin by id.
pub fn get(project: &Project, id: &str) -> Result<Skin> {
    if !skin_dir(project, id)?.join("skin.md").is_file() {
        return Err(Error::NotFound(format!("skin {id}")));
    }
    read_skin(project, id)
}

fn skin_text(id: &str, new: &NewSkin, copied_from: Option<&str>) -> String {
    let mut out = format!(
        "---\nid: {id}\ntitle: {}\ntarget: {}\nstatus: {}\n",
        edit::yaml_scalar(new.title.trim()),
        new.target.as_str(),
        SkinStatus::Draft.as_str(),
    );
    if let Some(from) = copied_from {
        let _ = writeln!(out, "copied_from: {}", edit::yaml_scalar(from));
    }
    let _ = writeln!(out, "created: {}", today());
    out.push_str("---\n");
    let _ = writeln!(out, "{}\n", new.sentence.trim());
    for (_, heading) in STEPS {
        let _ = writeln!(out, "## {heading}\n");
    }
    out
}

/// The id a new skin gets from its title (`Space pirates` → `space-pirates`).
#[must_use]
pub fn id_for(title: &str) -> String {
    let id: String = slug(title).chars().take(40).collect();
    id.trim_end_matches('-').to_owned()
}

/// Writes a new skin's folder (`skin.md`). Fails if the id is taken.
pub fn create(project: &Project, new: &NewSkin) -> Result<Skin> {
    create_in(project, new, None)
}

fn create_in(project: &Project, new: &NewSkin, copied_from: Option<&str>) -> Result<Skin> {
    if new.title.trim().is_empty() {
        return Err(Error::Invalid("a skin needs a name".to_owned()));
    }
    let id = id_for(&new.title);
    let dir = skin_dir(project, &id)?;
    if dir.join("skin.md").exists() {
        return Err(Error::Invalid(format!("skin {id} already exists")));
    }
    fsutil::write_atomic(
        &dir.join("skin.md"),
        skin_text(&id, new, copied_from).as_bytes(),
    )?;
    read_skin(project, &id)
}

fn update_skin(project: &Project, id: &str, f: impl FnOnce(String) -> String) -> Result<Skin> {
    let file = skin_dir(project, id)?.join("skin.md");
    let text = fsutil::read_to_string(&file)?;
    fsutil::write_atomic(&file, f(text).as_bytes())?;
    read_skin(project, id)
}

fn yaml_list(items: &BTreeSet<String>) -> Option<String> {
    (!items.is_empty())
        .then(|| format!("[{}]", items.iter().cloned().collect::<Vec<_>>().join(", ")))
}

fn set_list(text: &str, key: &str, step: &str, on: bool) -> String {
    let (fm, _) = parse_frontmatter::<SkinFrontmatter>(text).unwrap_or_default();
    let list = if key == "keep" { fm.keep } else { fm.approved };
    let mut set: BTreeSet<String> = list.into_iter().collect();
    if on {
        set.insert(step.to_owned());
    } else {
        set.remove(step);
    }
    set_frontmatter(text, &[(key, yaml_list(&set))])
}

/// Leaves a part as it is in the game (`keep`), or opens it again. The style can't be kept.
pub fn keep_card(project: &Project, id: &str, step: &str, keep: bool) -> Result<Skin> {
    heading(step)?;
    if step == "style" {
        return Err(Error::Invalid(
            "the style is the skin; it can't be kept".to_owned(),
        ));
    }
    update_skin(project, id, |text| {
        let text = set_list(&text, "keep", step, keep);
        if keep {
            set_list(&text, "approved", step, false)
        } else {
            text
        }
    })
}
/// Sets what the skin does to things the player sees (`changes.json`; restyle, the default,
/// isn't written).
pub fn set_changes(
    project: &Project,
    id: &str,
    items: &[String],
    change: SkinChange,
) -> Result<Skin> {
    let file = skin_dir(project, id)?.join("changes.json");
    if !file.with_file_name("skin.md").is_file() {
        return Err(Error::NotFound(format!("skin {id}")));
    }
    let mut changes: BTreeMap<String, SkinChange> = fsutil::read_json(&file).unwrap_or_default();
    for item in items {
        if change == SkinChange::Restyle {
            changes.remove(item);
        } else {
            changes.insert(item.clone(), change);
        }
    }
    fsutil::write_json(&file, &changes)?;
    read_skin(project, id)
}

/// The user decides a step (or takes it back). Deciding needs something to decide: a pick or
/// a note.
pub fn decide(project: &Project, id: &str, step: &str, approved: bool) -> Result<Skin> {
    heading(step)?;
    let skin = get(project, id)?;
    let card = skin.card(step);
    if approved && card.is_some_and(|c| c.picks.is_empty() && c.note.is_empty()) {
        return Err(Error::Invalid(format!(
            "nothing to decide for {step} yet: pick something or write what it should be"
        )));
    }
    update_skin(project, id, |text| {
        let text = set_list(&text, "approved", step, approved);
        if approved {
            set_list(&text, "keep", step, false)
        } else {
            text
        }
    })
}

/// Writes what was decided for a step (its section of `skin.md`), and for Pace the Configs
/// preset it picked.
pub fn save_note(
    project: &Project,
    id: &str,
    step: &str,
    note: &str,
    preset: Option<&str>,
) -> Result<Skin> {
    let heading = heading(step)?;
    update_skin(project, id, |text| {
        let mut text = set_section(&text, heading, note.trim());
        if step == "pace" {
            let preset = preset.map(str::trim).filter(|p| !p.is_empty());
            text = set_frontmatter(&text, &[("preset", preset.map(edit::yaml_scalar))]);
        }
        text
    })
}

/// The user picks a picture (or, for Sounds, a sound) for a step: it is copied into the step's
/// folder as `<name>.<ext>` (the file's own name when unset; the style's is its `anchor`, one
/// only), its line goes into the step's section of `skin.md`, and the step is decided.
pub fn pick(
    project: &Project,
    id: &str,
    step: &str,
    file: &str,
    name: Option<&str>,
) -> Result<Skin> {
    let heading = heading(step)?;
    let dir = skin_dir(project, id)?;
    if !dir.join("skin.md").is_file() {
        return Err(Error::NotFound(format!("skin {id}")));
    }
    let from = project.resolve(file)?;
    let ok = if step == "sounds" {
        is_pickable(&from)
    } else {
        is_image(&from)
    };
    if !from.is_file() || !ok {
        return Err(Error::Invalid(format!(
            "{file} is not a picture or sound to pick"
        )));
    }
    let ext = from
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let base = if step == "style" {
        "anchor".to_owned()
    } else {
        name.map(slug)
            .filter(|n| !n.is_empty())
            .or_else(|| {
                from.file_stem()
                    .and_then(|s| s.to_str())
                    .map(slug)
                    .filter(|n| !n.is_empty())
            })
            .unwrap_or_else(|| "pick".to_owned())
    };
    let folder = dir.join(step_folder(step));
    let mut replaced = Vec::new();
    if step == "style" {
        // One anchor: picking another replaces it.
        for old in picks_under(project, &folder) {
            if let Ok(path) = project.resolve(&old) {
                let _ = std::fs::remove_file(path);
            }
            replaced.push(old);
        }
    }
    let to = folder.join(format!("{base}.{ext}"));
    let bytes = std::fs::read(&from).map_err(|e| mosim_project::Error::io(&from, e))?;
    fsutil::write_atomic(&to, &bytes)?;
    let rel = project.relative(&to).unwrap_or_default();
    update_skin(project, id, |text| {
        let body = crate::releases::section(&text, heading).to_owned();
        let mut lines: Vec<&str> = body
            .lines()
            .filter(|l| !replaced.iter().any(|r| *l == pick_line(r)))
            .collect();
        let line = pick_line(&rel);
        if !lines.contains(&line.as_str()) {
            while lines.last().is_some_and(|l| l.trim().is_empty()) {
                lines.pop();
            }
            lines.push(&line);
        }
        let text = set_section(&text, heading, lines.join("\n").trim());
        let text = set_list(&text, "approved", step, true);
        set_list(&text, "keep", step, false)
    })
}

/// Takes a pick back out of the skin: its file and its line in `skin.md`. A step left with
/// nothing picked or written isn't decided any more.
pub fn unpick(project: &Project, id: &str, file: &str) -> Result<Skin> {
    let dir = skin_dir(project, id)?;
    let path = project.resolve(file)?;
    let step = STEPS
        .iter()
        .find(|(s, _)| path.parent() == Some(dir.join(step_folder(s)).as_path()))
        .map(|(s, h)| (*s, *h));
    let Some((step, heading)) = step.filter(|_| is_pickable(&path)) else {
        return Err(Error::Invalid(format!("{file} is not a pick of skin {id}")));
    };
    std::fs::remove_file(&path).map_err(|e| mosim_project::Error::io(&path, e))?;
    let rel = project.relative(&path).unwrap_or_default();
    let skin = update_skin(project, id, |text| {
        let body = crate::releases::section(&text, heading).to_owned();
        let kept: Vec<&str> = body.lines().filter(|l| *l != pick_line(&rel)).collect();
        set_section(&text, heading, kept.join("\n").trim())
    })?;
    if skin
        .card(step)
        .is_some_and(|c| c.picks.is_empty() && c.note.is_empty())
    {
        return update_skin(project, id, |text| set_list(&text, "approved", step, false));
    }
    Ok(skin)
}

/// Finish deciding the skin: needs its style decided. Parts left open follow the style.
pub fn approve(project: &Project, id: &str) -> Result<Skin> {
    let skin = get(project, id)?;
    if !skin.can_approve() {
        return Err(Error::Invalid(
            "decide the style first (pick it on the whole game)".to_owned(),
        ));
    }
    set_status(project, id, SkinStatus::Approved)
}

/// Writes what the user adds when finishing (the `## Notes` section of `skin.md`).
pub fn save_notes(project: &Project, id: &str, notes: &str) -> Result<Skin> {
    get(project, id)?;
    update_skin(project, id, |text| set_section(&text, NOTES, notes.trim()))
}

/// Once the skin is decided, clears the options that weren't picked: its art requests (picks
/// are copies in the skin's folder) and each step's `options/`. The storyboard stays. Returns
/// how many went.
pub fn clear_options(project: &Project, id: &str) -> Result<usize> {
    let dir = skin_dir(project, id)?;
    if !dir.join("skin.md").is_file() {
        return Err(Error::NotFound(format!("skin {id}")));
    }
    let mut cleared = 0;
    let prefix = format!("skins/{id}/");
    let tag = format!("skin:{id}");
    for req in crate::art::list(project) {
        let ours = req.id.starts_with(&prefix) || req.slot.r#for.as_deref() == Some(tag.as_str());
        if !ours || req.id.contains("/words/storyboard/") {
            continue;
        }
        match crate::art::delete(project, &req.id) {
            Ok(()) => cleared += 1,
            Err(err) => tracing::warn!(%err, request = %req.id, "skin option left"),
        }
    }
    for (step, _) in STEPS {
        let options = dir.join(step_folder(step)).join("options");
        if options.is_dir() {
            cleared += picks_under(project, &options).len();
            std::fs::remove_dir_all(&options).map_err(|e| mosim_project::Error::io(&options, e))?;
        }
    }
    Ok(cleared)
}

pub fn set_status(project: &Project, id: &str, status: SkinStatus) -> Result<Skin> {
    update_skin(project, id, |text| {
        set_frontmatter(&text, &[("status", Some(status.as_str().to_owned()))])
    })
}

// ---------------------------------------------------------------------------------------------
// Before

fn hash_file(path: &Path) -> String {
    std::fs::read(path)
        .map(|bytes| {
            let digest = Sha256::digest(&bytes);
            digest.iter().take(8).fold(String::new(), |mut s, b| {
                let _ = write!(s, "{b:02x}");
                s
            })
        })
        .unwrap_or_default()
}

/// The game's images, words and palette now.
fn snapshot(project: &Project, index: &Index) -> Result<Before> {
    let images = game_images(project, index)?
        .into_iter()
        .map(|a| BeforeImage {
            hash: hash_file(&project.root().join(&a.path)),
            path: a.path,
            width: a.width,
            height: a.height,
        })
        .collect();
    let mut words: Vec<BeforeWord> = layout_words(project)
        .into_iter()
        .map(|(text, at)| BeforeWord { text, at })
        .collect();
    words.extend(
        index
            .hardcoded()?
            .into_iter()
            .filter(|h| h.kind == HardcodedKind::Word)
            .map(|h| BeforeWord {
                text: h.text,
                at: format!("{}:{}", h.path, h.line),
            }),
    );
    let mut palette: Vec<String> = kit_palette(project).into_values().collect();
    palette.sort();
    palette.dedup();
    Ok(Before {
        taken: today(),
        images,
        words,
        palette,
        shots: Vec::new(),
    })
}

/// What to shoot for Before: every screen in its default state, then every Scenario.
fn before_refs(index: &Index) -> Result<Vec<String>> {
    let mut refs: Vec<String> = index
        .items(&["ui"])?
        .into_iter()
        .map(|s| s.item.r#ref)
        .collect();
    refs.extend(
        index
            .items(&["scenario"])?
            .into_iter()
            .map(|s| s.item.r#ref),
    );
    Ok(refs)
}

/// The page that shows a ref: a screen is staged, a Scenario is played from the game.
fn before_page(
    base: &str,
    r: &str,
    device: &mosim_project::Device,
    out: &std::path::Path,
) -> Result<capture::Page> {
    match r.strip_prefix("scenario:") {
        Some(id) => Ok(capture::Page {
            url: capture::game_url(base, &format!("mosim=game&scenario={}", url_encode(id))),
            width: device.width,
            height: device.height,
            dpr: device.dpr,
            wait_ms: 1500,
            shot: Some(out.to_path_buf()),
            ..capture::Page::default()
        }),
        None => crate::show::stage_page(base, r, device, out),
    }
}

fn url_encode(s: &str) -> String {
    s.bytes().fold(String::new(), |mut out, b| {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
        out
    })
}

/// The Before shot's file name for a ref (`ui:menu/shop` → `menu-shop.png`,
/// `scenario:boss` → `scenario-boss.png`).
#[must_use]
pub fn before_file(r: &str) -> String {
    match r.split_once(':') {
        Some(("scenario", id)) => format!("scenario-{}.png", slug(id)),
        Some((_, id)) => format!("{}.png", slug(id)),
        None => format!("{}.png", slug(r)),
    }
}

/// Takes the Before: the game's image, word and palette list (always), and a shot of every
/// screen and Scenario on the project's first device (when the dev server runs). A shot that
/// can't be taken says why in `before.json`.
pub fn take_before(project: &Project, index: &Index, id: &str) -> Result<Skin> {
    let (before, refs) = prepare_before(project, index)?;
    shoot_before(project, id, before, &refs)
}

/// The lists [`take_before`] reads from the index: the Before without shots, and what to shoot.
pub fn prepare_before(project: &Project, index: &Index) -> Result<(Before, Vec<String>)> {
    Ok((snapshot(project, index)?, before_refs(index)?))
}

/// Shoots `refs` into the skin's `before/` and writes `before.json` (no index needed).
pub fn shoot_before(
    project: &Project,
    id: &str,
    mut before: Before,
    refs: &[String],
) -> Result<Skin> {
    let dir = skin_dir(project, id)?.join("before");
    get(project, id)?;
    let device = resolve_devices(&project.config.devices).into_iter().next();
    let base = capture::game_base(project);
    match (device, base) {
        (Some(device), Ok(base)) if !refs.is_empty() => {
            let pages: Vec<(PathBuf, Result<capture::Page>)> = refs
                .iter()
                .map(|r| {
                    let out = dir.join(before_file(r));
                    let page = before_page(&base, r, &device, &out);
                    (out, page)
                })
                .collect();
            let runnable: Vec<capture::Page> = pages
                .iter()
                .filter_map(|(_, p)| p.as_ref().ok().cloned())
                .collect();
            let mut got = capture::run(&runnable, 1)?.into_iter();
            for (r, (out, page)) in refs.iter().zip(pages) {
                let result = match page {
                    Ok(_) => {
                        let g = got.next().unwrap_or_default();
                        if g.ok {
                            Ok(())
                        } else {
                            Err(g.error.unwrap_or_else(|| "failed".to_owned()))
                        }
                    }
                    Err(e) => Err(e.to_string()),
                };
                before.shots.push(BeforeShot {
                    r#ref: r.clone(),
                    file: result.is_ok().then(|| project.relative(&out)).flatten(),
                    error: result.err(),
                });
            }
        }
        (device, base) => {
            let why = match (device, base) {
                (_, Err(e)) => e.to_string(),
                (None, _) => "the project has no devices to shoot on".to_owned(),
                _ => String::new(),
            };
            before.shots = refs
                .iter()
                .map(|r| BeforeShot {
                    r#ref: r.clone(),
                    file: None,
                    error: (!why.is_empty()).then(|| why.clone()),
                })
                .collect();
        }
    }
    fsutil::write_json(&dir.join("before.json"), &before)?;
    read_skin(project, id)
}

// ---------------------------------------------------------------------------------------------
// The release

/// Make the reskin: one release named after the skin (`content` unless the planner needs code),
/// with `skin: <id>`. The skin goes to `building`. Its Plan session is the daemon's.
pub fn make_release(project: &Project, id: &str) -> Result<Release> {
    let skin = get(project, id)?;
    if let Some(r) = &skin.release {
        if crate::releases::release_dir(project, r).is_ok_and(|d| d.join("release.md").is_file()) {
            return crate::releases::load_release(project, r);
        }
    }
    if skin.status == SkinStatus::Draft {
        return Err(Error::Invalid("approve the skin first".to_owned()));
    }
    let release = edit::create_release(
        project,
        &NewRelease {
            text: format!("Reskin: {}", skin.title),
            goal: Some(skin.sentence.clone()),
            kind: Some(ReleaseKind::Content),
            skin: Some(skin.id.clone()),
            ..NewRelease::default()
        },
    )?;
    update_skin(project, id, |text| {
        set_frontmatter(
            &text,
            &[
                ("release", Some(release.id.clone())),
                ("status", Some(SkinStatus::Building.as_str().to_owned())),
            ],
        )
    })?;
    Ok(release)
}

/// When the skin ships, its Look card and anchor replace the game's Direction look. What was
/// there moves to the skin's `before/look/`, so nothing is lost.
pub fn adopt_look(project: &Project, id: &str) -> Result<Skin> {
    let dir = skin_dir(project, id)?;
    get(project, id)?;
    let card = project.direction_dir().join("look.md");
    let anchors = project.direction_dir().join("look");
    let keep = dir.join("before/look");
    if card.is_file() {
        let to = keep.join("look.md");
        std::fs::create_dir_all(&keep).map_err(|e| mosim_project::Error::io(&keep, e))?;
        std::fs::copy(&card, &to).map_err(|e| mosim_project::Error::io(&to, e))?;
    }
    for old in images_under(project, &anchors) {
        let from = project.resolve(&old)?;
        let rel = from.strip_prefix(&anchors).unwrap_or(&from).to_path_buf();
        let to = keep.join(&rel);
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent).map_err(|e| mosim_project::Error::io(parent, e))?;
        }
        std::fs::rename(&from, &to).map_err(|e| mosim_project::Error::io(&from, e))?;
    }
    let new_card = dir.join("look/look.md");
    if new_card.is_file() {
        std::fs::copy(&new_card, &card).map_err(|e| mosim_project::Error::io(&card, e))?;
    }
    for image in images_under(project, &dir.join("look")) {
        let from = project.resolve(&image)?;
        let name = from
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("anchor.png");
        let to = anchors.join(format!("{id}-{name}"));
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent).map_err(|e| mosim_project::Error::io(parent, e))?;
        }
        std::fs::copy(&from, &to).map_err(|e| mosim_project::Error::io(&to, e))?;
    }
    set_status(project, id, SkinStatus::Shipped)
}

// ---------------------------------------------------------------------------------------------
// A copy

/// Folders a copy leaves out (from the root): builds, Mosim's machine-local state, git.
/// Installed packages (`node_modules`) are left out wherever they are.
const COPY_SKIP: [&str; 4] = ["dist", "build", ".git", ".mosim/local"];

fn copy_tree(from: &Path, to: &Path, root: &Path) -> Result<()> {
    std::fs::create_dir_all(to).map_err(|e| mosim_project::Error::io(to, e))?;
    for entry in std::fs::read_dir(from)
        .map_err(|e| mosim_project::Error::io(from, e))?
        .flatten()
    {
        let path = entry.path();
        let rel = fsutil::relative_slash(root, &path).unwrap_or_default();
        if COPY_SKIP.contains(&rel.as_str()) || entry.file_name() == "node_modules" {
            continue;
        }
        let dest = to.join(entry.file_name());
        let kind = entry
            .file_type()
            .map_err(|e| mosim_project::Error::io(&path, e))?;
        if kind.is_dir() {
            copy_tree(&path, &dest, root)?;
        } else if kind.is_file() {
            std::fs::copy(&path, &dest).map_err(|e| mosim_project::Error::io(&dest, e))?;
        }
    }
    Ok(())
}

/// Where a copy for skin `id` goes: beside the game, `<folder>-<id>` (numbered when taken).
#[must_use]
pub fn copy_path(project: &Project, id: &str) -> PathBuf {
    let root = project.root();
    let name = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("game")
        .to_owned();
    let parent = root.parent().unwrap_or(root);
    let mut path = parent.join(format!("{name}-{id}"));
    let mut n = 2;
    while path.exists() {
        path = parent.join(format!("{name}-{id}-{n}"));
        n += 1;
    }
    path
}

/// A new skin on a copy: copies the project folder beside it (no packages, builds, git or
/// local state), names the copy after the skin, and writes the skin there. The original is
/// left untouched. Returns the copy's root and its skin.
pub fn create_copy(project: &Project, new: &NewSkin) -> Result<(PathBuf, Skin)> {
    if new.title.trim().is_empty() {
        return Err(Error::Invalid("a skin needs a name".to_owned()));
    }
    let id = id_for(&new.title);
    skin_dir(project, &id)?;
    let to = copy_path(project, &id);
    copy_tree(project.root(), &to, project.root())?;
    let mut copy = Project::open(&to)?;
    let mut config = copy.config.clone();
    config.name = format!("{} · {}", config.name, new.title.trim());
    copy.save_config(config)?;
    // A skin the original had under this id stays the original's.
    let _ = std::fs::remove_dir_all(skins_dir(&copy).join(&id));
    let from = project.root().display().to_string();
    let skin = create_in(
        &copy,
        &NewSkin {
            target: SkinTarget::Copy,
            ..new.clone()
        },
        Some(&from),
    )?;
    Ok((to, skin))
}

// ---------------------------------------------------------------------------------------------
// The skin check

/// One line of the skin check.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkinIssue {
    /// `not-redrawn`, `resized`, `too-big`, `old-colour`, `same-words`.
    pub kind: String,
    pub text: String,
    pub path: Option<String>,
    pub line: Option<u32>,
}

impl SkinIssue {
    /// `path:line: text`, for the CLI.
    #[must_use]
    pub fn line(&self) -> String {
        match (&self.path, self.line) {
            (Some(p), Some(l)) => format!("{p}:{l}: {}", self.text),
            (Some(p), None) => format!("{p}: {}", self.text),
            _ => self.text.clone(),
        }
    }
}

fn issue(kind: &str, text: String, path: Option<String>, line: Option<u32>) -> SkinIssue {
    SkinIssue {
        kind: kind.to_owned(),
        text,
        path,
        line,
    }
}

/// `0xffd27a` → `#ffd27a`.
fn as_hex(s: &str) -> String {
    let s = s.to_ascii_lowercase();
    s.strip_prefix("0x").map_or(s.clone(), |h| format!("#{h}"))
}

/// The skin check: what Before had that a reskin should have changed. Reports, never blocks.
#[allow(clippy::too_many_lines)] // one block per kind of line
pub fn check(project: &Project, index: &Index, id: &str) -> Result<Vec<SkinIssue>> {
    let skin = get(project, id)?;
    let Some(before) = skin.before else {
        return Err(Error::Invalid(format!(
            "skin {id} has no Before yet; take it first (Reskin tab, or `mosim skin before {id}`)"
        )));
    };
    let mut out = Vec::new();

    // Images: not redrawn, or redrawn at another size.
    let now: BTreeMap<String, mosim_index::Asset> = game_images(project, index)?
        .into_iter()
        .map(|a| (a.path.clone(), a))
        .collect();
    for image in &before.images {
        let Some(current) = now.get(&image.path) else {
            continue;
        };
        if hash_file(&project.root().join(&image.path)) == image.hash {
            out.push(issue(
                "not-redrawn",
                "not redrawn yet".to_owned(),
                Some(image.path.clone()),
                None,
            ));
        } else if (image.width, image.height) != (current.width, current.height) {
            let size = |w: Option<u32>, h: Option<u32>| match (w, h) {
                (Some(w), Some(h)) => format!("{w}×{h}"),
                _ => "unknown".to_owned(),
            };
            out.push(issue(
                "resized",
                format!(
                    "size changed from {} to {} (sizes, pivots and hitboxes depend on it)",
                    size(image.width, image.height),
                    size(current.width, current.height)
                ),
                Some(image.path.clone()),
                None,
            ));
        }
    }

    // Images far larger than their art request's size (more than twice, past @2x screens).
    for request in crate::art::list(project) {
        let (Some(target), Some((w, h))) = (request.target.as_deref(), request.size) else {
            continue;
        };
        let images = project
            .config
            .assets
            .images
            .as_deref()
            .map_or(String::new(), |d| format!("{}/", d.trim_matches('/')));
        let path = format!("{images}{}", target.trim_start_matches('/'));
        if let Some(a) = now.get(&path) {
            if let (Some(aw), Some(ah)) = (a.width, a.height) {
                if aw > w * 2 || ah > h * 2 {
                    out.push(issue(
                        "too-big",
                        format!("{aw}×{ah}, but art:{} asks for {w}×{h}", request.id),
                        Some(path),
                        None,
                    ));
                }
            }
        }
    }

    // Old palette colours still in the kit, layouts or code.
    let old: BTreeSet<String> = before.palette.iter().cloned().collect();
    let palette = kit_palette(project);
    let new: BTreeSet<String> = palette.values().cloned().collect();
    // A colour the new kit keeps on purpose isn't "old".
    let stale: BTreeSet<&String> = old.difference(&new).collect();
    if !stale.is_empty() {
        let mut files: Vec<std::path::PathBuf> =
            files_ending(&project.content_dir().join("ui"), ".json");
        files.extend(
            crate::content_files::owned(project)
                .into_iter()
                .filter(|p| p.ends_with(".screen.json") || p.ends_with(".actor.json"))
                .map(|p| project.root().join(p)),
        );
        for file in files {
            let text = read_text(&file).to_ascii_lowercase();
            for (n, line) in text.lines().enumerate() {
                for colour in stale.iter().filter(|c| line.contains(c.as_str())) {
                    out.push(issue(
                        "old-colour",
                        format!("old colour {colour}"),
                        project.relative(&file),
                        u32::try_from(n + 1).ok(),
                    ));
                }
            }
        }
        for h in index
            .hardcoded()?
            .into_iter()
            .filter(|h| h.kind == HardcodedKind::Colour)
        {
            let hex = as_hex(&h.text);
            if stale.contains(&hex) {
                out.push(issue(
                    "old-colour",
                    format!("old colour {} in code", h.text),
                    Some(h.path),
                    Some(h.line),
                ));
            }
        }
    }
    // The kit itself: a token still holding an old colour (when the new kit dropped it).
    for (name, value) in &palette {
        if stale.contains(value) {
            out.push(issue(
                "old-colour",
                format!("theme colour {name} is still {value}"),
                crate::content_files::theme(project),
                None,
            ));
        }
    }

    // Words unchanged since Before, for the user to glance at (some are meant to stay).
    let words_now: BTreeSet<String> = snapshot(project, index)?
        .words
        .into_iter()
        .map(|w| w.text)
        .collect();
    let mut seen = BTreeSet::new();
    for word in &before.words {
        if words_now.contains(&word.text) && seen.insert(word.text.clone()) {
            out.push(issue(
                "same-words",
                format!("unchanged: \"{}\" ({})", word.text, word.at),
                None,
                None,
            ));
        }
    }
    Ok(out)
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

    #[test]
    fn creates_reads_and_approves_a_skin() {
        let (_dir, project) = project();
        let skin = create(
            &project,
            &NewSkin {
                title: "Frozen Winter".into(),
                sentence: "Same game, frozen winter world, cosier story.".into(),
                target: SkinTarget::This,
            },
        )
        .unwrap();
        assert_eq!(skin.id, "frozen-winter");
        assert_eq!(
            skin.sentence,
            "Same game, frozen winter world, cosier story."
        );
        assert_eq!(skin.status, SkinStatus::Draft);
        assert!(skin.cards.iter().all(|c| c.state == CardState::Open));
        assert_eq!(skin.cards.len(), STEPS.len());
        assert_eq!(skin.card("feel").unwrap().title, "Feel");
        assert!(!skin.can_approve());
        assert!(approve(&project, "frozen-winter").is_err());

        let skin = keep_card(&project, "frozen-winter", "sounds", true).unwrap();
        assert_eq!(skin.card("sounds").unwrap().state, CardState::Keep);
        assert!(keep_card(&project, "frozen-winter", "style", true).is_err());
        let skin = save_note(
            &project,
            "frozen-winter",
            "pace",
            "A little slower.",
            Some("winter"),
        )
        .unwrap();
        assert_eq!(skin.card("pace").unwrap().note, "A little slower.");
        assert_eq!(skin.preset.as_deref(), Some("winter"));
        // Nothing written or picked: nothing to decide.
        assert!(decide(&project, "frozen-winter", "words", true).is_err());
        save_note(&project, "frozen-winter", "words", "Names go frosty.", None).unwrap();
        let skin = decide(&project, "frozen-winter", "words", true).unwrap();
        assert_eq!(skin.card("words").unwrap().state, CardState::Approved);
        assert_eq!(
            skin.sentence,
            "Same game, frozen winter world, cosier story."
        );

        assert_eq!(list(&project).len(), 1);
        assert!(
            create(
                &project,
                &NewSkin {
                    title: "Frozen winter".into(),
                    ..NewSkin::default()
                }
            )
            .is_err()
        );
    }

    #[test]
    fn finishing_keeps_picks_and_notes_and_clears_options() {
        let (_dir, project) = project();
        create(
            &project,
            &NewSkin {
                title: "Frozen Winter".into(),
                sentence: "Frozen.".into(),
                target: SkinTarget::This,
            },
        )
        .unwrap();
        let new = |id: &str| {
            crate::art::create(
                &project,
                &crate::art::NewArtRequest {
                    id: id.into(),
                    title: id.into(),
                    prompt: "draw".into(),
                    ..Default::default()
                },
            )
            .unwrap()
        };
        let hero = new("skins/frozen-winter/characters/hero");
        new("skins/frozen-winter/words/storyboard/01");
        new("elsewhere/gem");
        let image = project
            .root()
            .join(&hero.path)
            .with_file_name("hero-v1.png");
        std::fs::write(&image, b"png").unwrap();
        let image = project.relative(&image).unwrap();
        pick(
            &project,
            "frozen-winter",
            "characters",
            &image,
            Some("hero"),
        )
        .unwrap();
        let theme = project
            .meta_dir()
            .join("skins/frozen-winter/sounds/options/theme.mp3");
        std::fs::create_dir_all(theme.parent().unwrap()).unwrap();
        std::fs::write(&theme, b"mp3").unwrap();

        let skin = save_notes(&project, "frozen-winter", "  Keep the hero's scarf red. ").unwrap();
        assert_eq!(skin.notes, "Keep the hero's scarf red.");
        assert_eq!(skin.sentence, "Frozen.");
        assert_eq!(clear_options(&project, "frozen-winter").unwrap(), 2);

        let ids: Vec<String> = crate::art::list(&project)
            .into_iter()
            .map(|r| r.id)
            .collect();
        assert!(!ids.iter().any(|i| i.ends_with("characters/hero")));
        assert!(ids.iter().any(|i| i.ends_with("storyboard/01")));
        assert!(ids.iter().any(|i| i == "elsewhere/gem"));
        let skin = get(&project, "frozen-winter").unwrap();
        let card = skin.card("characters").unwrap();
        assert_eq!(
            card.picks,
            vec![".mosim/skins/frozen-winter/characters/hero.png"]
        );
        assert_eq!(skin.card("sounds").unwrap().options, Vec::<String>::new());
        assert_eq!(skin.notes, "Keep the hero's scarf red.");
    }

    #[test]
    fn copies_a_project_and_leaves_the_original() {
        let (dir, project) = project();
        std::fs::create_dir_all(project.root().join("node_modules/x")).unwrap();
        std::fs::write(project.root().join("node_modules/x/a.js"), "x").unwrap();
        std::fs::create_dir_all(project.root().join("src")).unwrap();
        std::fs::write(project.root().join("src/main.ts"), "// game").unwrap();
        let (to, skin) = create_copy(
            &project,
            &NewSkin {
                title: "Winter".into(),
                sentence: "Snow.".into(),
                target: SkinTarget::Copy,
            },
        )
        .unwrap();
        assert!(to.join("src/main.ts").is_file());
        assert!(!to.join("node_modules").exists());
        assert_eq!(skin.target, SkinTarget::Copy);
        assert!(to.join(".mosim/skins/winter/skin.md").is_file());
        assert_eq!(list(&project).len(), 0);
        let copy = Project::open(&to).unwrap();
        assert!(copy.config.name.ends_with("· Winter"));
        let _ = std::fs::remove_dir_all(&to);
        drop(dir);
    }
}
