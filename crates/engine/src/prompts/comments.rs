//! A comment the user drew in Mosim (docs 32–33). Its tag (`[Comment 3]`) is typed at the prompt;
//! what it is about goes out of sight with the message that still has the tag.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// What a comment is about, as the editor found it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct CommentAbout {
    /// The user's words.
    pub words: String,
    /// What it was drawn on: `Scene view of scene:level`.
    pub surface: String,
    /// What is under the box, when known: `Buy in scene:level`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub what: Option<String>,
    /// More lines: where the box is, what made what's under it. A line starting with a space is
    /// kept as is (a sub-item).
    pub detail: Vec<String>,
    /// A reference, not a comment: what the user points at (picked board items), with no words
    /// of its own. Its tag is `[Ref n]`; their message says what it's about.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(as = "Option<bool>", optional)]
    pub reference: bool,
}

/// Heads the list of things a message or comment points at (`mention::describe_under`).
pub const MENTIONS_HEADER: &str = "- Where these live:";

/// The tag typed at the prompt.
#[must_use]
pub fn tag(n: u32) -> String {
    format!("[Comment {n}]")
}

/// The tag typed at the prompt for a reference.
#[must_use]
pub fn ref_tag(n: u32) -> String {
    format!("[Ref {n}]")
}

/// Comment `n` for the agent.
#[must_use]
pub fn context(n: u32, about: &CommentAbout) -> String {
    if about.reference {
        let what = about
            .what
            .as_deref()
            .filter(|w| !w.is_empty())
            .unwrap_or("this");
        let mut lines = vec![format!(
            "Ref {n}: they point at {what} on {}: their message says what about it.",
            about.surface
        )];
        lines.extend(about.detail.iter().map(|d| {
            if d.starts_with(' ') {
                d.clone()
            } else {
                format!("- {d}")
            }
        }));
        return lines.join("\n");
    }
    let words = about
        .words
        .trim()
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" / ");
    let what = about
        .what
        .as_deref()
        .filter(|w| !w.is_empty())
        .map_or_else(String::new, |w| format!(": {w}"));
    let mut lines = vec![
        format!("Comment {n}: \"{words}\""),
        format!("- Drawn on {}{what}.", about.surface),
    ];
    lines.extend(about.detail.iter().map(|d| {
        if d.starts_with(' ') {
            d.clone()
        } else {
            format!("- {d}")
        }
    }));
    lines.join("\n")
}

/// The line naming the file of what the game reported as the comment was drawn.
#[must_use]
pub fn frame_line(path: &str) -> String {
    format!(
        "- The game was paused as they drew it. Everything it reported at that moment (each object, where it is on screen, the code or file that made it, live values, recent logs) is in `{path}`; search it for what you need."
    )
}

/// What a comment's picture shows, by its name.
#[must_use]
pub fn picture_words(name: &str) -> &'static str {
    match name {
        "shot" => "what they saw with their box in red, and a close-up of the box beside it",
        "view" => "the whole view, their box drawn in red",
        "close" => "close-up of their box",
        _ => "what they saw",
    }
}

/// The line naming a comment's pictures: `(path, name)` each, in order.
#[must_use]
pub fn pictures_line(pictures: &[(String, String)]) -> Option<String> {
    let parts: Vec<String> = pictures
        .iter()
        .map(|(path, name)| format!("`{path}` ({})", picture_words(name)))
        .collect();
    (!parts.is_empty()).then(|| {
        format!(
            "- Picture of what they saw (open it first): {}",
            parts.join(", ")
        )
    })
}
