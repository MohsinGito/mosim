//! Playable ad: a small, trimmed copy of the game packed as one file per ad network. Each network
//! (`studio::playable::networks`) carries its own file rules and their source.

use super::{FormatEditor, StudioFormat};

pub fn format() -> StudioFormat {
    StudioFormat {
        id: "playable-ad".into(),
        name: "Playable ad".into(),
        summary: "Cut from your game".into(),
        editor: FormatEditor::Playable,
        picture: None,
        shapes: Vec::new(),
        destinations: Vec::new(),
        networks: crate::studio::playable::networks::all()
            .into_iter()
            .map(|n| n.id)
            .collect(),
        source: None,
    }
}
