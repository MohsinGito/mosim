//! Mosim's own JSON outside the content folder: characters being made in the Animation tab
//! (`.mosim/characters/<id>/character.json`), their moves (`moves/<name>.move.json`), and the
//! directions' recipes (`.mosim/direction/recipes/<card>/<id>.recipe.json`).

use std::path::Path;

use serde_json::Value;

use crate::facts::{FileFacts, ItemFact, RefFact};
use crate::model::RefSource;

/// What a studio file is, by its project-relative path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StudioFile {
    Character(String),
    /// `(character, move)`.
    Move(String, String),
    /// `(card, recipe)`.
    Recipe(String, String),
}

#[must_use]
pub fn classify(rel: &str) -> Option<StudioFile> {
    if let Some(rest) = rel.strip_prefix(".mosim/direction/recipes/") {
        let (card, file) = rest.split_once('/')?;
        let id = file.strip_suffix(".recipe.json")?;
        return (!id.contains('/')).then(|| StudioFile::Recipe(card.to_owned(), id.to_owned()));
    }
    let rest = rel.strip_prefix(".mosim/characters/")?;
    let mut parts = rest.split('/');
    match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some(id), Some("character.json"), None, None) => {
            Some(StudioFile::Character(id.to_owned()))
        }
        (Some(id), Some("moves"), Some(file), None) => file
            .strip_suffix(".move.json")
            .map(|name| StudioFile::Move(id.to_owned(), name.to_owned())),
        _ => None,
    }
}

/// A character's item (read from its small `character.json`), or a move's (from its name).
#[must_use]
pub fn analyze(file: &StudioFile, path: &Path) -> FileFacts {
    let mut facts = FileFacts::default();
    match file {
        StudioFile::Character(id) => {
            let json: Value = std::fs::read_to_string(path)
                .ok()
                .and_then(|t| serde_json::from_str(&t).ok())
                .unwrap_or_default();
            let text = |key: &str| json.get(key).and_then(Value::as_str).map(str::to_owned);
            facts.items.push(ItemFact {
                kind: "character",
                id: id.clone(),
                line: Some(1),
                category: text("dim"),
                title: text("name"),
            });
        }
        StudioFile::Move(character, name) => facts.items.push(ItemFact {
            kind: "move",
            id: format!("{character}/{name}"),
            line: Some(1),
            category: None,
            title: None,
        }),
        StudioFile::Recipe(card, id) => {
            let json: Value = std::fs::read_to_string(path)
                .ok()
                .and_then(|t| serde_json::from_str(&t).ok())
                .unwrap_or_default();
            let text = |key: &str| json.get(key).and_then(Value::as_str).map(str::to_owned);
            let me = format!("{card}/{id}");
            facts.items.push(ItemFact {
                kind: "recipe",
                id: me.clone(),
                line: Some(1),
                category: text("effort"),
                title: text("name"),
            });
            // The recipes in other directions it is made of.
            for used in json
                .get("uses")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                if let Some(other) = used.as_str() {
                    facts.refs.push(RefFact {
                        kind: "recipe",
                        id: other.trim_start_matches("recipe:").to_owned(),
                        from_ref: Some(format!("recipe:{me}")),
                        line: None,
                        col: None,
                        source: RefSource::Content,
                        snippet: None,
                    });
                }
            }
        }
    }
    facts
}
