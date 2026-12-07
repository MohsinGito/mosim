//! Design (plan `docs/plans/design-direction-redesign.md`): the user sees the game before anyone
//! writes it down.
//!
//! The design board is a board like any other ([`crate::board`], key `design`, in
//! `.mosim/design/board/`): the agent draws the game on it as a map with notes, mockups, pictures,
//! arrows and named groups, and the user points, comments and taps choices as on every board.
//! "This is my game" starts the docs job, which writes the docs and the Direction from the board;
//! the board's `planned.json` then remembers what they were written from, so later changes show as
//! "N changes" ([`approve`]).
//!
//! [`mark`] holds the v0.1 mark (in the brief doc) against what Retention measured.

pub mod mark;

use std::fmt::Write as _;
use std::path::PathBuf;

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::board;
use crate::error::Result;
use crate::sessions::{self, SessionStatus};

pub use mark::{MarkLine, MarkMetric, MarkReport};

/// The design section (`sections/design/`) and its two jobs.
pub const SECTION: &str = "design";
pub const BOARD_JOB: &str = "board";
pub const DOCS_JOB: &str = "docs";

/// Where Design's files are (`.mosim/design/`).
#[must_use]
pub fn dir(project: &Project) -> PathBuf {
    project.meta_dir().join("design")
}

/// The design board's folder (`.mosim/design/board/`).
#[must_use]
pub fn board_dir(project: &Project) -> PathBuf {
    project.root().join(board::DESIGN_BOARD)
}

/// The design board as it is now.
#[must_use]
pub fn load_board(project: &Project) -> board::Board {
    board::load(project.root(), &board_dir(project))
}

/// "This is my game": the docs are written from the board as it is now, so what changes after
/// this shows as changes.
pub fn approve(project: &Project) -> Result<()> {
    std::fs::create_dir_all(board_dir(project))
        .map_err(|e| crate::error::Error::Invalid(e.to_string()))?;
    board::mark_planned(&board_dir(project))
}

// ---------------------------------------------------------------------------------------------
// The topic

/// A design session (board or docs): the newest of its job, and what every one cost.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DesignJob {
    pub session: String,
    pub status: SessionStatus,
    pub cost: f64,
    pub started: f64,
}

/// Topic `project/<id>/design`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct DesignState {
    /// The design board; its `changed` and `removed` are since the docs were written.
    pub board: board::Board,
    /// The user said "This is my game": the docs were written from the board.
    pub approved: bool,
    /// Items new, changed or removed since then.
    pub changes: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board_job: Option<DesignJob>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub docs_job: Option<DesignJob>,
    /// Spent by every design session.
    pub total: f64,
    /// The docs that have a board of their own (their pictures), by doc id.
    pub parts: Vec<DesignPart>,
}

/// One doc's board (`design:<doc>`): how much is on it and the picture its tile shows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct DesignPart {
    /// The doc's id (`features/pets`).
    pub doc: String,
    /// Things on its board (arrows and groups aside).
    pub items: u32,
    /// Its first picture, sketch or mockup, from the project root.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
}

/// Every design part with a board, by doc id.
#[must_use]
pub fn parts(project: &Project) -> Vec<DesignPart> {
    let Ok(entries) = std::fs::read_dir(project.root().join(board::PARTS_DIR)) else {
        return Vec::new();
    };
    let mut out: Vec<DesignPart> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| {
            let doc = e.file_name().to_str()?.replace("--", "/");
            let b = board::load(project.root(), &e.path());
            let shown: Vec<&board::Item> = b
                .items
                .iter()
                .filter(|i| !matches!(i.kind, board::ItemType::Arrow | board::ItemType::Group))
                .collect();
            let mut pics: Vec<&&board::Item> = shown
                .iter()
                .filter(|i| {
                    matches!(
                        i.kind,
                        board::ItemType::Image | board::ItemType::Sketch | board::ItemType::Mockup
                    ) && i.src.is_some()
                })
                .collect();
            // A picture the user marked "This is it" first, then top-left first.
            pics.sort_by(|a, b| {
                let key = |i: &board::Item| {
                    let [x, y] = i.at.unwrap_or([0.0, 0.0]);
                    (i.mark.as_deref() != Some("this"), y, x)
                };
                key(a)
                    .partial_cmp(&key(b))
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            let cover = pics
                .first()
                .and_then(|i| i.src.as_ref())
                .map(|src| format!("{}/{src}", b.dir));
            Some(DesignPart {
                doc,
                items: u32::try_from(shown.len()).unwrap_or(u32::MAX),
                cover,
            })
        })
        .filter(|p| p.items > 0)
        .collect();
    out.sort_by(|a, b| a.doc.cmp(&b.doc));
    out
}

fn job(records: &[sessions::SessionRecord], job: &str) -> Option<DesignJob> {
    let newest = records.iter().find(|r| r.job == job && !r.removed)?;
    Some(DesignJob {
        session: newest.id.clone(),
        status: newest.status,
        cost: records
            .iter()
            .filter(|r| r.job == job)
            .map(|r| r.cost)
            .sum(),
        started: newest.started,
    })
}

/// Builds the topic state.
#[must_use]
pub fn state(project: &Project) -> DesignState {
    let board = load_board(project);
    let records: Vec<sessions::SessionRecord> = sessions::list(project)
        .into_iter()
        .filter(|r| r.section == SECTION)
        .collect();
    let changes = if board.planned {
        u32::try_from(board.changed.len() + board.removed.len()).unwrap_or(u32::MAX)
    } else {
        0
    };
    DesignState {
        approved: board.planned,
        changes,
        board_job: job(&records, BOARD_JOB),
        docs_job: job(&records, DOCS_JOB),
        total: records.iter().map(|r| r.cost).sum(),
        parts: parts(project),
        board,
    }
}

// ---------------------------------------------------------------------------------------------
// What the sessions are told

/// The board job's task: the user's words come from Study; this is where things stand.
/// `art`: an art agent is set up, so the board's pictures are painted rather than drawn.
#[must_use]
pub fn board_task(project: &Project, words: &str, art: bool) -> String {
    let mut out = format!(
        "Draw this game on the design board (`{}/`, key `{}`) so the user can see the game before anyone writes it down. Load the `mosim-design` skill first: it says what the board is for, and its `board.md` guide how to draw the game on it.\n",
        board::DESIGN_BOARD,
        board::DESIGN
    );
    let words = words.trim();
    if !words.is_empty() {
        out.push_str("\n## What the user said\n\n");
        for line in words.lines() {
            let _ = writeln!(out, "> {line}");
        }
    }
    let refs = reference_ids(project);
    out.push_str("\n## References\n\n");
    if refs.is_empty() {
        out.push_str("None studied yet.\n");
    } else {
        for id in &refs {
            let _ = writeln!(out, "- `.mosim/reference/{id}/`");
        }
        out.push_str("\nThe user studied these to make a game like them, so the board's look starts from theirs, unless they asked for a different look.\n");
    }
    let docs = crate::docs::list(project).unwrap_or_default();
    if !docs.is_empty() {
        out.push_str("\n## The game's docs\n\nThe game already has docs: draw the board from them (they are our game, not a reference) so the user can check it. Each with its size and headings, so you can read just the parts you need (`sed -n '/^## Combat/,/^## /p' <file>`):\n");
        for d in docs.iter().take(40) {
            let _ = writeln!(out, "{}", doc_digest(project, d));
        }
    }
    out.push_str("\n## Art\n\n");
    out.push_str(if art {
        "An art agent is set up (the `mosim-art` skill): use it for the pictures the board needs.\n"
    } else {
        "No art agent is set up (Settings › Agents), so draw the pictures the board needs yourself.\n"
    });
    let board = load_board(project);
    if !board.items.is_empty() {
        out.push_str("\n## Where the board stands\n\n");
        out.push_str(&board::status(&board));
    }
    out.push_str("\nWhen there is something worth showing, end your turn: the user looks at the board in Mosim, and what they say comes back here.\n");
    out
}

/// One doc for a task: path, status, words and its `##` headings.
fn doc_digest(project: &Project, doc: &crate::docs::DocEntry) -> String {
    const MAX_HEADINGS: usize = 14;
    let text = std::fs::read_to_string(project.root().join(&doc.path)).unwrap_or_default();
    let heads: Vec<&str> = text
        .lines()
        .filter_map(|l| l.strip_prefix("## "))
        .map(str::trim)
        .collect();
    let mut line = format!("- `{}` ({}, {} words)", doc.path, doc.status, doc.words);
    if !heads.is_empty() {
        let more = heads.len().saturating_sub(MAX_HEADINGS);
        let _ = write!(
            line,
            ": {}",
            heads[..heads.len().min(MAX_HEADINGS)].join(" · ")
        );
        if more > 0 {
            let _ = write!(line, " · +{more}");
        }
    }
    line
}

/// The docs job's task: write `docs/` and the Direction from the board (all of it the
/// first time, what changed since after that). Built before [`approve`] marks the board.
#[must_use]
pub fn docs_task(project: &Project) -> String {
    let board = load_board(project);
    let update = board.planned;
    let mut out = if update {
        format!(
            "The user changed the design board (`{}/`) since the docs were written from it, and wants the docs to follow. Load the `mosim-design` skill first; its `docs.md` guide says how. Update the docs, the Direction and its recipes for what changed; leave the rest as it is.\n\n## What changed\n\n",
            board::DESIGN_BOARD
        )
    } else {
        format!(
            "The user said \"This is my game\" on the design board (`{}/`). Write the game's docs in `docs/`, then the Direction and its recipes, from it. Load the `mosim-design` skill first; its `docs.md` guide says how.\n\n## The board\n\n",
            board::DESIGN_BOARD
        )
    };
    let shown: Vec<&board::Item> = board
        .items
        .iter()
        .filter(|i| !update || board.changed.contains(&i.id))
        .collect();
    for item in &shown {
        out.push_str(&board::describe(&board, item));
        out.push('\n');
    }
    if update && !board.removed.is_empty() {
        let _ = writeln!(out, "- removed: {}", board.removed.join(", "));
    }
    let _ = writeln!(
        out,
        "\n`mosim board status {}` gives a picture of the whole board; `mosim show board:{}/<item>` draws a mockup.",
        board::DESIGN,
        board::DESIGN
    );
    let refs = reference_ids(project);
    if !refs.is_empty() {
        out.push_str("\n## References\n\n");
        for id in &refs {
            let _ = writeln!(out, "- `.mosim/reference/{id}/`");
        }
    }
    let _ = crate::direction::ensure_default_cards(project);
    let cards = crate::direction::load_cards(project).unwrap_or_default();
    if !cards.is_empty() {
        out.push_str("\n## The Direction cards\n\n");
        for c in &cards {
            let _ = writeln!(
                out,
                "- {}: full `{}`, card `{}` (under {} words)",
                c.title, c.full_path, c.path, c.limit
            );
        }
    }
    out.push_str(
        "\nThen run `mosim done`. `mosim check` shows what is broken in the data you wrote.\n",
    );
    out
}

/// Folders in `.mosim/reference/`.
fn reference_ids(project: &Project) -> Vec<String> {
    let mut out: Vec<String> = std::fs::read_dir(project.meta_dir().join("reference"))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| !n.starts_with('.'))
        .collect();
    out.sort();
    out
}

#[cfg(test)]
mod tests;
