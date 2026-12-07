//! What the player sees (doc 28): the game sorted into sections that every game has (screens,
//! popups, HUD, game pieces, world, effects, words, sounds), one tile per kind
//! of thing, with a picture.
//!
//! Most of it comes from what Mosim already keeps (layouts, actors, scenes, characters, the kit,
//! audio, feel, icons, Studio) at 0 tokens. What Mosim can't tell by itself (is this layout a
//! popup? is this folder enemies?) the agent writes once in `.mosim/skins/game.json`, in the
//! game's own words:
//!
//! ```json
//! { "items": [
//!   { "id": "ui:shop", "section": "popups" },
//!   { "id": "folder:assets/enemies", "section": "pieces", "group": "Enemies" },
//!   { "id": "slime", "section": "pieces", "group": "Enemies", "name": "Slime",
//!     "images": ["assets/enemies/slime.png"] }
//! ] }
//! ```
//!
//! An entry with the id of a tile Mosim found sorts or renames it; any other id adds a tile.
//! `"section": "hidden"` leaves out what the player never sees.

use std::collections::BTreeMap;

use mosim_index::Index;
use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::{
    game_images, images_under, kit_palette, layout_words, object_keys, read_json_value, skins_dir,
};
use crate::error::Result;

/// The sections, in the order the tab shows them. `unsorted` holds what isn't sorted yet.
pub const SECTIONS: [(&str, &str); 9] = [
    ("screens", "Screens"),
    ("popups", "Popups"),
    ("hud", "HUD"),
    ("pieces", "Pieces"),
    ("world", "World"),
    ("effects", "Effects"),
    ("words", "Text"),
    ("sounds", "Sounds"),
    ("unsorted", "Unsorted"),
];

/// How many pictures a tile shows.
const PICTURES: usize = 4;
/// How many shots a tile keeps.
const SHOTS: usize = 8;

/// One kind of thing the player sees: a screen, a family of pieces, a folder of art, the palette.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SeenItem {
    /// `ui:shop`, `scene:forest`, `actor:chest`, `character:fox`, `folder:assets/enemies`,
    /// `kit:palette`, `sounds:music`… or an id the agent gave it.
    pub id: String,
    pub section: String,
    /// The game's own word for a family inside a section (`Enemies`, `Cards`); empty when none.
    pub group: String,
    pub name: String,
    /// How many files, lines or moments it stands for.
    pub count: u32,
    /// Project-relative pictures (the first few).
    pub images: Vec<String>,
    /// Colours to show as swatches (the palette).
    pub colors: Vec<String>,
    /// Project-relative captures of it in the running game: its Scenario, its screen's states.
    pub shots: Vec<String>,
    /// The screen or Scenario a Before shot of it is taken from (`ui:shop`).
    pub shot: Option<String>,
    /// Which part of Mosim opens it: `art`, `characters`, `kit`, `words`, `sounds`, `screens`,
    /// `actors`, `scenes`, `feel`, `studio`.
    pub opens: Option<String>,
}

/// One section with its tiles.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SeenSection {
    pub id: String,
    pub label: String,
    pub items: Vec<SeenItem>,
}

/// What the player sees, by section (empty sections left out).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct GameSeen {
    pub sections: Vec<SeenSection>,
    /// Whether the agent has sorted the game (`.mosim/skins/game.json` exists).
    pub sorted: bool,
}

/// One entry of `game.json`.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct MapEntry {
    id: String,
    section: Option<String>,
    group: Option<String>,
    name: Option<String>,
    images: Vec<String>,
    count: Option<u32>,
    shot: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct GameMap {
    items: Vec<MapEntry>,
}

/// `.mosim/skins/game.json`.
#[must_use]
pub fn map_path(project: &Project) -> std::path::PathBuf {
    skins_dir(project).join("game.json")
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// `assets/ui/icons` → `ui/icons`: the last two folders, enough to tell them apart.
fn short_name(path: &str) -> String {
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    parts[parts.len().saturating_sub(2)..].join("/")
}

/// The UI gallery's rendered thumbnail for a layout, actor or scene, when there is one.
fn thumb(project: &Project, names: &[String], prefixes: &[String]) -> Option<String> {
    let dir = crate::thumbs::dir(project);
    prefixes.iter().find_map(|prefix| {
        names
            .iter()
            .find(|n| n.starts_with(prefix.as_str()))
            .and_then(|n| project.relative(&dir.join(n)))
    })
}

fn thumb_names(project: &Project) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(crate::thumbs::dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .filter(|n| {
            std::path::Path::new(n)
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("png"))
        })
        .collect();
    names.sort();
    names
}

/// A character's pictures: its master first.
fn character_pictures(project: &Project, id: &str) -> Vec<String> {
    let mut pics = images_under(project, &project.meta_dir().join("characters").join(id));
    pics.sort_by_key(|p| !p.rsplit('/').next().unwrap_or_default().contains("master"));
    pics.truncate(PICTURES);
    pics
}

fn item(id: String, section: &str, name: String) -> SeenItem {
    SeenItem {
        id,
        section: section.to_owned(),
        name,
        count: 1,
        ..SeenItem::default()
    }
}

/// What Mosim finds by itself (0 tokens).
#[allow(clippy::too_many_lines)] // one block per system
fn found(project: &Project, index: &Index) -> Result<Vec<SeenItem>> {
    let content = project.content_dir();
    let thumbs = thumb_names(project);
    let mut out = Vec::new();

    // Layouts: screens until the agent says which are popups or HUD.
    for s in index.items(&["ui"])? {
        let id = &s.item.id;
        let mut it = item(
            format!("ui:{id}"),
            "screens",
            s.item.title.clone().unwrap_or_else(|| id.clone()),
        );
        it.count = count(s.states.len().max(1));
        // Each rendered state is a shot of the screen, the default first.
        let default = format!("{id}@default.");
        let mut states: Vec<&String> = thumbs
            .iter()
            .filter(|n| n.starts_with(&format!("{id}@")))
            .collect();
        states.sort_by_key(|n| !n.starts_with(&default));
        it.shots = states
            .into_iter()
            .filter_map(|n| project.relative(&crate::thumbs::dir(project).join(n)))
            .take(SHOTS)
            .collect();
        it.shot = Some(format!("ui:{id}"));
        it.opens = Some("screens".into());
        out.push(it);
    }

    // Scenes are the world; actors are game pieces (kit pieces belong to the screens using them).
    for s in index.items(&["scene"])? {
        let id = &s.item.id;
        let mut it = item(
            format!("scene:{id}"),
            "world",
            s.item.title.clone().unwrap_or_else(|| id.clone()),
        );
        it.images = thumb(project, &thumbs, &[format!("scene~{id}@")])
            .into_iter()
            .collect();
        it.opens = Some("scenes".into());
        out.push(it);
    }
    for s in index.items(&["actor"])? {
        let id = &s.item.id;
        if id.starts_with("kit/") {
            continue;
        }
        let mut it = item(
            format!("actor:{id}"),
            "pieces",
            s.item.title.clone().unwrap_or_else(|| id.clone()),
        );
        it.images = thumb(project, &thumbs, &[format!("actor~{id}@")])
            .into_iter()
            .collect();
        it.opens = Some("actors".into());
        out.push(it);
    }

    // Characters, with their master picture.
    for c in crate::characters::list(project) {
        let mut it = item(format!("character:{}", c.id), "pieces", c.id.clone());
        it.group = "Characters".into();
        it.images = character_pictures(project, &c.id);
        it.count = count(
            images_under(project, &project.meta_dir().join("characters").join(&c.id))
                .len()
                .max(1),
        );
        it.opens = Some("characters".into());
        out.push(it);
    }

    // The game's art, one tile per folder, until the agent sorts the folders.
    let mut folders: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for image in game_images(project, index)? {
        let folder = image
            .path
            .rsplit_once('/')
            .map_or_else(String::new, |(f, _)| f.to_owned());
        folders.entry(folder).or_default().push(image.path);
    }
    for (folder, images) in folders {
        let name = if folder.is_empty() {
            "Loose images".to_owned()
        } else {
            short_name(&folder)
        };
        let mut it = item(format!("folder:{folder}"), "unsorted", name);
        it.count = count(images.len());
        it.images = images.into_iter().take(PICTURES).collect();
        it.opens = Some("art".into());
        out.push(it);
    }

    // Words and fonts: the kit's palette and fonts, and every line of text.
    let palette = kit_palette(project);
    if !palette.is_empty() {
        let mut it = item("kit:palette".into(), "words", "Colours".into());
        it.count = count(palette.len());
        it.colors = palette.into_values().collect();
        it.opens = Some("kit".into());
        out.push(it);
    }
    let tokens = crate::kit::load_tokens(project).unwrap_or(Value::Null);
    let fonts = tokens.get("font").map_or_else(Vec::new, object_keys);
    if !fonts.is_empty() {
        let mut it = item("kit:fonts".into(), "words", "Fonts".into());
        it.count = count(fonts.len());
        it.opens = Some("kit".into());
        out.push(it);
    }
    let words = layout_words(project).len()
        + index
            .hardcoded()?
            .iter()
            .filter(|h| h.kind == mosim_index::skin::HardcodedKind::Word)
            .count();
    if words > 0 {
        let mut it = item("words".into(), "words", "Text".into());
        it.count = count(words);
        it.opens = Some("words".into());
        out.push(it);
    }

    // Sounds, one tile per bus (music, UI, game…).
    let events = read_json_value(&content.join("audio/events.json"));
    let mut buses: BTreeMap<String, usize> = BTreeMap::new();
    if let Some(map) = events.as_object() {
        for (_, event) in map.iter().filter(|(k, _)| !k.starts_with('$')) {
            let bus = event.get("bus").and_then(Value::as_str).unwrap_or("other");
            *buses.entry(bus.to_owned()).or_default() += 1;
        }
    }
    for (bus, n) in buses {
        let mut it = item(format!("sounds:{bus}"), "sounds", bus.clone());
        it.count = count(n);
        it.opens = Some("sounds".into());
        out.push(it);
    }

    // Effects: the game's moments of feel (hits, sparkles, shakes).
    let feel = crate::content_files::list(project, mosim_project::content::ContentKind::Feel).len();
    if feel > 0 {
        let mut it = item("feel".into(), "effects", "Feel moments".into());
        it.count = count(feel);
        it.opens = Some("feel".into());
        out.push(it);
    }

    Ok(out)
}

/// What the player sees: what Mosim finds, sorted and named by the agent's `game.json`.
pub fn seen(project: &Project, index: &Index) -> Result<GameSeen> {
    let mut items = found(project, index)?;
    let path = map_path(project);
    let sorted = path.is_file();
    let map = if sorted {
        fsutil::read_json::<GameMap>(&path).unwrap_or_else(|err| {
            tracing::warn!(%err, "can't read .mosim/skins/game.json");
            GameMap::default()
        })
    } else {
        GameMap::default()
    };
    for entry in map.items.into_iter().filter(|e| !e.id.is_empty()) {
        let at = if let Some(at) = items.iter().position(|i| i.id == entry.id) {
            at
        } else {
            items.push(item(entry.id.clone(), "unsorted", entry.id.clone()));
            items.len() - 1
        };
        let it = &mut items[at];
        if let Some(section) = entry.section {
            it.section = section;
        }
        if let Some(group) = entry.group {
            it.group = group;
        }
        if let Some(name) = entry.name {
            it.name = name;
        }
        if !entry.images.is_empty() {
            it.count = it.count.max(count(entry.images.len()));
            it.images = entry.images.into_iter().take(PICTURES).collect();
        }
        if let Some(n) = entry.count {
            it.count = n;
        }
        if entry.shot.is_some() {
            it.shot = entry.shot;
        }
    }
    // A tile shot from a Scenario has the Scenario's picture as its first shot.
    let pictures = crate::scenarios::pictures(project, index)?;
    for it in &mut items {
        let shot = it.shot.as_deref().unwrap_or(&it.id);
        if let Some(pic) = pictures.get(shot.strip_prefix("scenario:").unwrap_or(shot)) {
            it.shots.retain(|i| i != pic);
            it.shots.insert(0, pic.clone());
            it.shots.truncate(SHOTS);
        }
    }
    let mut sections: Vec<SeenSection> = SECTIONS
        .iter()
        .map(|(id, label)| SeenSection {
            id: (*id).to_owned(),
            label: (*label).to_owned(),
            items: Vec::new(),
        })
        .collect();
    for it in items {
        if it.section == "hidden" {
            continue;
        }
        let at = sections
            .iter()
            .position(|s| s.id == it.section)
            .unwrap_or(sections.len() - 1);
        sections[at].items.push(it);
    }
    for s in &mut sections {
        s.items
            .sort_by(|a, b| a.group.cmp(&b.group).then(a.name.cmp(&b.name)));
    }
    sections.retain(|s| !s.items.is_empty());
    Ok(GameSeen { sections, sorted })
}
