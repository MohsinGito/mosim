//! What Mosim's own stage needs to draw a scene, actor or screen without the game's dev server:
//! every content file by the name the runtime reads it under, and the folders assets load from.

use std::collections::BTreeMap;
use std::path::Path;

use mosim_project::{Engine, Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// The content bundle's files and where its assets are, for `contentFromFiles` on the stage.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StageContent {
    pub engine: Engine,
    /// By the name the runtime uses: inside the content folder relative to it
    /// (`ui/title.layout.json`), the game's own files from its root (`/src/hero.actor.json`).
    #[ts(type = "Record<string, unknown>")]
    pub files: BTreeMap<String, Value>,
    pub design: StageDesign,
    pub assets: StageAssets,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StageDesign {
    pub width: f64,
    pub height: f64,
    pub r#match: f64,
}

/// Project-relative asset folders, each ending in `/` (empty: the project root).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StageAssets {
    pub images: String,
    pub audio: String,
    pub models: String,
}

/// Reads the project's content for the stage.
#[must_use]
pub fn content(project: &Project) -> StageContent {
    let mut files = BTreeMap::new();
    let dir = project.content_dir();
    walk(&dir, &mut files);
    for rel in crate::content_files::owned(project) {
        if let Ok(v) = fsutil::read_json::<Value>(&project.root().join(&rel)) {
            files.insert(format!("/{rel}"), v);
        }
    }
    let c = &project.config;
    let folder = |f: &Option<String>| {
        f.as_deref()
            .map(|s| s.trim_matches('/'))
            .filter(|s| !s.is_empty())
            .map_or_else(String::new, |s| format!("{s}/"))
    };
    StageContent {
        engine: c.engine,
        files,
        design: StageDesign {
            width: c.design.width,
            height: c.design.height,
            r#match: c.design.r#match,
        },
        assets: StageAssets {
            images: folder(&c.assets.images),
            audio: folder(&c.assets.audio),
            models: folder(&c.assets.models),
        },
    }
}

/// Every JSON file (and economy CSV) under the content folder, as the runtime's Vite plugin
/// reads it.
fn walk(root: &Path, out: &mut BTreeMap<String, Value>) {
    for path in fsutil::files_under(root, |_| false) {
        let Some(rel) = path
            .strip_prefix(root)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
        else {
            continue;
        };
        // As the runtime reads them: names as written (`.json`, never `.JSON`).
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default();
        if rel.ends_with(".schema.json") {
            continue;
        }
        if ext == "json" {
            if let Ok(v) = fsutil::read_json::<Value>(&path) {
                out.insert(rel, v);
            }
        } else if rel.starts_with("economy/")
            && ext == "csv"
            && let Ok(text) = std::fs::read_to_string(&path)
        {
            out.insert(rel, Value::String(text));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_content_folder_and_owned_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(".mosim/content/ui")).unwrap();
        std::fs::write(
            root.join(".mosim/project.json"),
            r#"{"name":"t","engine":"phaser","content":".mosim/content","assets":{"images":"public/assets"}}"#,
        )
        .unwrap();
        std::fs::write(
            root.join(".mosim/content/ui/a.layout.json"),
            "{\"root\":{}}",
        )
        .unwrap();
        std::fs::write(root.join(".mosim/content/x.schema.json"), "{}").unwrap();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/hero.actor.json"), "{\"root\":{}}").unwrap();
        let project = Project::open(root).unwrap();
        let c = content(&project);
        assert!(c.files.contains_key("ui/a.layout.json"));
        assert!(c.files.contains_key("/src/hero.actor.json"));
        assert!(!c.files.contains_key("x.schema.json"));
        assert_eq!(c.assets.images, "public/assets/");
        assert_eq!(c.engine, Engine::Phaser);
    }
}
