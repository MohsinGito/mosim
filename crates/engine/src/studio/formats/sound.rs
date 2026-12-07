//! Sound and voice: music, effects and voiceover, made on the Sound page and mixed into the
//! videos that use them.

use super::{FormatEditor, StudioFormat};

pub fn format() -> StudioFormat {
    StudioFormat {
        id: "sound".into(),
        name: "Sound & voice".into(),
        summary: "Music, voiceover".into(),
        editor: FormatEditor::Sound,
        picture: None,
        shapes: Vec::new(),
        destinations: Vec::new(),
        networks: Vec::new(),
        source: None,
    }
}
