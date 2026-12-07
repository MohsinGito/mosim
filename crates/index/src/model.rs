//! Query results. Every type here is exported to TypeScript for the UI.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// How the index classifies a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum FileClass {
    /// A JSON file under the content folder.
    Content,
    /// Game source code (TS/JS).
    Code,
    /// Image, audio or model file.
    Asset,
    /// Markdown Mosim reads: cards, docs, direction, folder READMEs.
    Doc,
    /// Mosim's own JSON outside the content folder: characters being made and their moves.
    Studio,
}

impl FileClass {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Content => "content",
            Self::Code => "code",
            Self::Asset => "asset",
            Self::Doc => "doc",
            Self::Studio => "studio",
        }
    }

    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "content" => Self::Content,
            "code" => Self::Code,
            "asset" => Self::Asset,
            "doc" => Self::Doc,
            "studio" => Self::Studio,
            _ => return None,
        })
    }
}

/// A definition: something that exists and can be referenced (`ui:shop`, `moment:crit`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Item {
    /// `kind:id`.
    pub r#ref: String,
    pub kind: String,
    pub id: String,
    /// Project-relative file that defines it.
    pub path: String,
    pub line: Option<u32>,
    pub category: Option<String>,
    pub title: Option<String>,
}

/// An item with how often it is referenced, and its states for layouts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ItemSummary {
    #[serde(flatten)]
    pub item: Item,
    pub uses: u32,
    pub code_uses: u32,
    pub states: Vec<String>,
    /// The Scenario a game's own content file names to show it in the game (`see`).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub see: Option<String>,
}

/// Where a reference was made from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum RefSource {
    /// A runtime call in game code: `ui.open('shop')`.
    Code,
    /// A content file pointing at another (`style: "title"`).
    Content,
    /// A release task's `touches`, or a golden.
    Doc,
    /// A plain engine call naming a key (`this.sound.play("jump")`, doc 29). Code can load keys
    /// in ways a scan can't see, so one with no definition is a warning, never a missing ref.
    Key,
}

impl RefSource {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Code => "code",
            Self::Content => "content",
            Self::Doc => "doc",
            Self::Key => "key",
        }
    }

    #[must_use]
    pub fn parse(s: &str) -> Self {
        match s {
            "code" => Self::Code,
            "doc" => Self::Doc,
            "key" => Self::Key,
            _ => Self::Content,
        }
    }
}

/// One use of a reference, with <file:line>.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Usage {
    pub to_ref: String,
    pub path: String,
    pub line: Option<u32>,
    pub col: Option<u32>,
    pub source: RefSource,
    /// The item the reference sits in, for content refs (`ui:shop` uses `style:title`).
    pub from_ref: Option<String>,
    /// The line of code, trimmed, for code refs.
    pub snippet: Option<String>,
}

/// A device capability the game's code uses: one call site (doc 16, Capabilities).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CapabilityUse {
    /// `vibrate`, `camera`, `microphone`, `location`, `notifications`, `tracking`, `network`,
    /// `wake-lock`.
    pub cap: String,
    pub path: String,
    pub line: u32,
    pub snippet: Option<String>,
}

/// An asset file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Asset {
    pub path: String,
    pub kind: AssetKind,
    pub bytes: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum AssetKind {
    Image,
    Audio,
    Model,
    Font,
}

impl AssetKind {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Audio => "audio",
            Self::Model => "model",
            Self::Font => "font",
        }
    }

    #[must_use]
    pub fn parse(s: &str) -> Self {
        match s {
            "audio" => Self::Audio,
            "model" => Self::Model,
            "font" => Self::Font,
            _ => Self::Image,
        }
    }
}

/// An exported symbol in game code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Symbol {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub line: u32,
}

/// What a search by name finds.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WhereResult {
    pub query: String,
    pub items: Vec<Item>,
    pub usages: Vec<Usage>,
    pub symbols: Vec<Symbol>,
    pub assets: Vec<Asset>,
    pub files: Vec<String>,
}

impl WhereResult {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
            && self.usages.is_empty()
            && self.symbols.is_empty()
            && self.assets.is_empty()
            && self.files.is_empty()
    }
}

/// A reference with no definition.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MissingRef {
    pub r#ref: String,
    pub kind: String,
    pub id: String,
    pub uses: Vec<Usage>,
}

/// A runtime call whose id is built at run time (`` moment(`hit.${kind}`) ``), as a glob
/// (`hit.*`; `*` alone when nothing about it is literal).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DynamicRef {
    pub r#ref: String,
    pub kind: String,
    pub pattern: String,
    /// Definitions the pattern matches: these count as used; 0 means it can't play anything.
    pub matches: u32,
    pub uses: Vec<Usage>,
}

/// References with no definition, definitions nothing uses, layouts with no states.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MissingReport {
    /// Referenced but never defined.
    pub missing: Vec<MissingRef>,
    /// Defined but never referenced.
    pub unused: Vec<Item>,
    /// Layouts with no `.states.json` (every layout needs at least `default`).
    pub layouts_without_states: Vec<String>,
    /// Calls whose id is built at run time.
    #[serde(default)]
    pub dynamic: Vec<DynamicRef>,
}

impl MissingReport {
    #[must_use]
    pub fn count(&self) -> usize {
        self.missing.len() + self.layouts_without_states.len()
    }
}

/// One file in a folder map.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MapFile {
    pub path: String,
    pub role: Option<String>,
    pub exports: Vec<String>,
}

/// One folder in a folder map.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MapFolder {
    pub path: String,
    pub role: Option<String>,
    pub files: Vec<MapFile>,
}

/// A folder's map: folder roles and each file's role and exports.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MapReport {
    pub dir: String,
    pub folders: Vec<MapFolder>,
}

/// Counts for the status bar and the Roadmap health panel.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IndexStats {
    pub files: u32,
    pub code_files: u32,
    pub content_files: u32,
    pub assets: u32,
    pub items: u32,
    pub usages: u32,
    pub symbols: u32,
    /// Duration of the last refresh, in milliseconds.
    pub last_refresh_ms: u32,
}

/// What a refresh changed, so callers can tell which views to update.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ChangeSet {
    pub changed: Vec<String>,
    pub removed: Vec<String>,
}

impl ChangeSet {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.changed.is_empty() && self.removed.is_empty()
    }

    /// All touched paths.
    pub fn paths(&self) -> impl Iterator<Item = &str> {
        self.changed.iter().chain(&self.removed).map(String::as_str)
    }
}
