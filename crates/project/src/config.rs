//! `.mosim/project.json`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The game engine a project uses. Picks the runtime adapter and the code scanner hints.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Engine {
    Phaser,
    Three,
    #[default]
    Other,
}

impl Engine {
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Phaser => "Phaser",
            Self::Three => "Three.js",
            Self::Other => "Other",
        }
    }
}

/// A command Mosim can run for the game (a dev server, a backend).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RunCommand {
    pub cmd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub port: Option<u16>,
    /// Full URL when it isn't `http://localhost:<port>`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub url: Option<String>,
}

/// The reference resolution UI is authored at, and how it scales (doc 04, canvas scaling).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Design {
    pub width: f64,
    pub height: f64,
    /// 0 follows width, 1 follows height, 0.5 blends.
    #[serde(default = "default_match")]
    pub r#match: f64,
}

fn default_match() -> f64 {
    0.5
}

impl Default for Design {
    fn default() -> Self {
        Self {
            width: 720.0,
            height: 1280.0,
            r#match: default_match(),
        }
    }
}

impl Design {
    /// UI scale on a screen of `w`×`h` pixels: `(w/width)^(1-match) * (h/height)^match`.
    #[must_use]
    pub fn scale(&self, w: f64, h: f64) -> f64 {
        let m = self.r#match.clamp(0.0, 1.0);
        (w / self.width).powf(1.0 - m) * (h / self.height).powf(m)
    }
}

/// Where the game keeps its own asset files.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AssetFolders {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub images: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub audio: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub models: Option<String>,
    /// Packed sprite sheets made from the images folder (`mosim art pack`). Unset: a
    /// `SpriteSheets` folder beside the images folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sheets: Option<String>,
}

/// `.mosim/project.json`. Unknown keys are kept, so saving never drops a game's own settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProjectConfig {
    pub name: String,
    #[serde(default)]
    pub engine: Engine,
    /// Content folder, relative to the game root. New projects use [`CONTENT_DIR`]; a
    /// `project.json` without the key is an older project, whose content is in `mosim/`.
    #[serde(default = "legacy_content")]
    pub content: String,
    #[serde(default)]
    pub run: BTreeMap<String, RunCommand>,
    /// The game's gate: typecheck, tests, build. Run in order; the first failure stops it.
    #[serde(default)]
    pub gate: Vec<String>,
    #[serde(default)]
    pub design: Design,
    #[serde(default = "default_devices")]
    pub devices: Vec<String>,
    #[serde(default)]
    pub assets: AssetFolders,
    /// Extra docs agents may read (the game's own `CLAUDE.md`, etc.).
    #[serde(default)]
    pub docs: Vec<String>,
    #[serde(flatten)]
    #[ts(skip)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

/// Where a new project's shipped content goes: inside `.mosim/`, so Mosim adds one folder.
pub const CONTENT_DIR: &str = ".mosim/content";

fn legacy_content() -> String {
    "mosim".to_owned()
}

/// The default device list: two phones, a tall Android, a tablet and a desktop.
#[must_use]
pub fn default_devices() -> Vec<String> {
    [
        "iphone-se",
        "iphone-15",
        "pixel-8",
        "ipad-mini",
        "desktop-1080",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect()
}

impl ProjectConfig {
    #[must_use]
    pub fn new(name: impl Into<String>, engine: Engine) -> Self {
        Self {
            name: name.into(),
            engine,
            content: CONTENT_DIR.to_owned(),
            run: BTreeMap::new(),
            gate: Vec::new(),
            design: Design::default(),
            devices: default_devices(),
            assets: AssetFolders::default(),
            docs: Vec::new(),
            extra: serde_json::Map::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_doc_example_and_keeps_unknown_keys() {
        let json = r#"{
          "name": "Wren Hollow", "engine": "phaser", "content": "mosim",
          "run": { "client": { "cmd": "bun run dev", "port": 5202 } },
          "gate": ["bun run typecheck"],
          "design": { "width": 720, "height": 1280, "match": 0.5 },
          "devices": ["iphone-se"],
          "custom": { "keep": true }
        }"#;
        let config: ProjectConfig = serde_json::from_str(json).unwrap();
        assert_eq!(config.engine, Engine::Phaser);
        assert_eq!(config.run["client"].port, Some(5202));
        let back = serde_json::to_value(&config).unwrap();
        assert_eq!(back["custom"]["keep"], true);
    }
}
