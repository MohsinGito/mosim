//! What breaks a board: bad files and missing sources, listed by `mosim board check`.

use std::path::Path;

use mosim_project::fsutil;

use super::{Board, ItemType, NOTE_COLORS};

/// One problem on a board.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    pub item: Option<String>,
    pub text: String,
    /// Shown to the user only.
    pub warning: bool,
}

/// Checks a board folder.
#[must_use]
pub fn check(dir: &Path, board: &Board) -> Vec<Problem> {
    let mut out: Vec<Problem> = board
        .issues
        .iter()
        .map(|i| Problem {
            item: None,
            text: i.clone(),
            warning: false,
        })
        .collect();
    let ids: Vec<&str> = board.items.iter().map(|i| i.id.as_str()).collect();
    let mut err = |item: &str, text: String| {
        out.push(Problem {
            item: Some(item.to_owned()),
            text,
            warning: false,
        });
    };
    for item in &board.items {
        let id = item.id.as_str();
        let needs_src = matches!(
            item.kind,
            ItemType::Mockup
                | ItemType::Image
                | ItemType::Sketch
                | ItemType::Voice
                | ItemType::Clip
        );
        match (&item.src, needs_src) {
            (None, true) => err(id, "has no `src` (the file it shows)".into()),
            (Some(src), _) => match fsutil::join_inside(dir, src) {
                Err(_) => err(id, format!("`src` {src:?} points outside the board")),
                Ok(path) if !path.is_file() => err(id, format!("`src` {src:?} doesn't exist")),
                Ok(_) => {}
            },
            (None, false) => {}
        }
        match item.kind {
            ItemType::Arrow => {
                if let Some(r) = item
                    .relation
                    .as_deref()
                    .filter(|r| !super::ARROW_RELATIONS.contains(r))
                {
                    err(
                        id,
                        format!(
                            "`relation` {r:?} isn't one of {} (put other words in `label`)",
                            super::ARROW_RELATIONS.join(", ")
                        ),
                    );
                }
                for end in [&item.from, &item.to] {
                    match end {
                        None => err(id, "an arrow needs `from` and `to`".into()),
                        Some(e) if !ids.contains(&e.as_str()) => {
                            err(id, format!("points at `{e}`, which isn't on the board"));
                        }
                        Some(_) => {}
                    }
                }
            }
            ItemType::Question => {
                if item.text.as_deref().is_none_or(|t| t.trim().is_empty()) {
                    err(id, "a question needs `text`".into());
                }
                if let Some(a) = item.about.as_deref().filter(|a| !ids.contains(a)) {
                    err(id, format!("is about `{a}`, which isn't on the board"));
                }
            }
            ItemType::Note | ItemType::Text
                if item.text.as_deref().is_none_or(|t| t.trim().is_empty())
                    && item.title.is_none() =>
            {
                err(id, "says nothing (`text` is empty)".into());
            }
            _ => {}
        }
        if let Some(c) = item.color.as_deref().filter(|c| !NOTE_COLORS.contains(c)) {
            err(
                id,
                format!("colour {c:?} isn't one of {}", NOTE_COLORS.join(", ")),
            );
        }
    }
    out
}

/// What makes an SVG unsafe to show (it may carry script): a dropped file is refused for it.
#[must_use]
pub fn svg_problems(text: &str) -> Vec<String> {
    let lower = text.to_lowercase();
    let mut out = Vec::new();
    let Some(open) = lower.find("<svg") else {
        return vec!["not an SVG: it has no `<svg>` element".into()];
    };
    let head = &lower[open..lower[open..].find('>').map_or(lower.len(), |e| open + e)];
    if !head.contains("viewbox") {
        out.push("the `<svg>` has no `viewBox`".into());
    }
    for (needle, what) in [
        ("<script", "a `<script>`"),
        ("<foreignobject", "a `<foreignObject>`"),
        ("<iframe", "an `<iframe>`"),
        ("javascript:", "a `javascript:` link"),
    ] {
        if lower.contains(needle) {
            out.push(format!("has {what}"));
        }
    }
    if has_event_attr(&lower) {
        out.push("has an `on…` event attribute".into());
    }
    for attr in ["href=\"", "href='"] {
        for (at, _) in lower.match_indices(attr) {
            let value = &lower[at + attr.len()..];
            if !value.starts_with('#') {
                out.push("links outside the file (`href` must be `#id`)".into());
                break;
            }
        }
    }
    if lower.contains("url(http") || lower.contains("url('http") || lower.contains("url(\"http") {
        out.push("loads something from outside the file (`url(http…)`)".into());
    }
    out.dedup();
    out
}

/// An ` on…=` attribute (onload, onclick…).
fn has_event_attr(lower: &str) -> bool {
    lower.match_indices(" on").any(|(at, _)| {
        let rest = &lower[at + 3..];
        let name: String = rest.chars().take_while(char::is_ascii_alphabetic).collect();
        !name.is_empty() && rest[name.len()..].trim_start().starts_with('=')
    })
}
