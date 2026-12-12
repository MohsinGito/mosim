//! Where the user is in Mosim, in a line ("They're in Play › Level 2, with Spiky (`actor:spiky`)
//! selected."). The editor keeps it in `.mosim/local/here.json`; the prompt hook adds it to a
//! message when it changed since the last one sent. What they picked on a board is kept beside
//! it with the board's key: a session's board is only its own session's to hear about.

use std::fmt::Write as _;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Where the user is, as the editor knows it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct Here {
    /// The place: `Play › Level 2`.
    pub label: String,
    /// A view's own note (`Where: Releases › v0.2 (`…`). Open: task `t3`…`), used instead of the
    /// label: its first sentence is the place, the rest what is open there.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// What they picked there.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub selection: Option<Picked>,
    /// What they picked on a board (a release's plan board, or a session's): what they point at
    /// as they talk.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub board: Option<Pointing>,
}

/// Items the user picked on a board.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct Pointing {
    /// The board folder, from the project root (`.mosim/boards/<session>`).
    pub dir: String,
    /// The board's key for `mosim board` (a release id or a session id).
    pub key: String,
    pub items: Vec<PointedItem>,
}

/// One picked board item: its id and a few words that name it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct PointedItem {
    pub id: String,
    pub label: String,
}

/// Most picked items the line names one by one.
const POINTED_MAX: usize = 12;

/// Something the user picked: its ref (`actor:spiky@idle`), its name, and a few words about it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export)]
pub struct Picked {
    #[serde(rename = "ref")]
    pub reference: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub context: Option<String>,
}

/// Where the user is: the place and what they picked there, then the rest of the view's note.
#[must_use]
pub fn line(here: &Here) -> String {
    let source = here.note.as_deref().unwrap_or(&here.label).trim();
    let (first, rest) = split_first(source);
    let place = first.strip_prefix("Where:").map_or(first, str::trim_start);
    let place = place.strip_suffix('.').unwrap_or(place);
    let mut out = format!("They're in {place}");
    if let Some(p) = here.selection.as_ref().filter(|p| !p.reference.is_empty()) {
        let reference = p.reference.split('@').next().unwrap_or_default();
        let _ = write!(out, ", with {} (`{reference}`) selected", p.label);
        if let Some(context) = p.context.as_deref().filter(|c| !c.is_empty()) {
            let _ = write!(out, ": {context}");
        }
    }
    out.push('.');
    if !rest.is_empty() {
        let _ = write!(out, " {rest}");
    }
    out
}

/// What they point at on a board, in a sentence; `None` with nothing picked.
#[must_use]
pub fn board_line(b: &Pointing) -> Option<String> {
    if b.items.is_empty() {
        return None;
    }
    let named: Vec<String> = b
        .items
        .iter()
        .take(POINTED_MAX)
        .map(|i| {
            let label = i.label.trim();
            if label.is_empty() {
                format!("`{}`", i.id)
            } else {
                format!("`{}` ({label})", i.id)
            }
        })
        .collect();
    let more = b.items.len().saturating_sub(POINTED_MAX);
    Some(format!(
        "On the board `{}/` (`mosim board status {}`) they're pointing at {}{}: what they say is about {}.",
        b.dir,
        b.key,
        named.join(", "),
        if more > 0 {
            format!(" and {more} more")
        } else {
            String::new()
        },
        if b.items.len() == 1 { "it" } else { "these" }
    ))
}

/// The first sentence (up to and with the first full stop that has a space after it) and what
/// follows it.
fn split_first(text: &str) -> (&str, &str) {
    let bytes = text.as_bytes();
    let end = (0..bytes.len().saturating_sub(1))
        .find(|&i| bytes[i] == b'.' && (bytes[i + 1] as char).is_whitespace())
        .map_or(text.len(), |i| i + 1);
    (text[..end].trim(), text[end..].trim())
}

/// What the prompt hook adds: the line when it differs from the last one sent and the prompt
/// doesn't already say it.
#[must_use]
pub fn addition(line: Option<&str>, sent: Option<&str>, prompt: &str) -> Option<String> {
    let line = line?.trim();
    if line.is_empty() || sent.is_some_and(|s| s.trim() == line) || prompt.contains(line) {
        return None;
    }
    Some(line.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_the_place_then_what_is_open_there() {
        let here = Here {
            label: "Releases › v0.2".into(),
            note: Some(
                "Where: Releases › v0.2 (`.mosim/releases/v0-2/release.md`). Open: task `t3`."
                    .into(),
            ),
            ..Here::default()
        };
        assert_eq!(
            line(&here),
            "They're in Releases › v0.2 (`.mosim/releases/v0-2/release.md`). Open: task `t3`."
        );
        let picked = Here {
            label: "Play › Level 2".into(),
            selection: Some(Picked {
                reference: "actor:spiky@idle".into(),
                label: "Spiky".into(),
                context: None,
            }),
            ..Here::default()
        };
        assert_eq!(
            line(&picked),
            "They're in Play › Level 2, with Spiky (`actor:spiky`) selected."
        );
    }

    #[test]
    fn adds_the_line_once_and_never_when_said() {
        let l = "They're in Play.";
        assert_eq!(addition(Some(l), None, "make it red").as_deref(), Some(l));
        assert_eq!(addition(Some(l), Some(l), "again"), None);
        assert_eq!(
            addition(Some(l), Some("They're in Feel."), "go").as_deref(),
            Some(l)
        );
        assert_eq!(addition(Some(l), None, "Hi. They're in Play. Do it"), None);
        assert_eq!(addition(None, None, "x"), None);
        assert_eq!(addition(Some("  "), None, "x"), None);
    }
}
