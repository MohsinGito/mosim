//! What the study session is told (it learns other games into `.mosim/reference/`; doc 24), and
//! the data checks Design's docs job gets when it says `STATUS: done`: only what the tabs parse
//! (generated data and feel files).

use std::fmt::Write as _;

use mosim_project::Project;

use crate::bank::{self, AREAS};
use crate::sources::{self, SourceKind};
use crate::state::{self, FileStatus};

/// Most of the user's words quoted in a task; a longer text is clipped with its file named.
const IDEA_CHARS: usize = 4000;
/// Finding lines quoted per source.
const FINDING_LINES: usize = 8;

/// The user's own words: what they typed on Bring, oldest first.
fn idea_text(project: &Project, all: &[sources::Source]) -> Vec<String> {
    all.iter()
        .filter(|s| s.kind == SourceKind::Idea)
        .filter_map(|idea| {
            let text = std::fs::read_to_string(project.root().join(idea.files.first()?)).ok()?;
            let text = text.trim();
            if text.is_empty() {
                return None;
            }
            Some(if text.chars().count() > IDEA_CHARS {
                format!(
                    "{}\n(the rest is in `{}`)",
                    sources::clip(text, IDEA_CHARS),
                    idea.files[0]
                )
            } else {
                text.to_owned()
            })
        })
        .collect()
}

/// The user's own words from Bring, oldest first, as one text (Design's board task quotes it).
#[must_use]
pub fn user_words(project: &Project) -> String {
    idea_text(project, &sources::list(project)).join("\n\n")
}

/// What Design's board task quotes from Study: the user's words, then what they picked from
/// each game (copy exactly, ideas only, leave out).
#[must_use]
pub fn design_words(project: &Project) -> String {
    let words = user_words(project);
    let picks = crate::study::picks_text(project);
    if picks.is_empty() {
        return words;
    }
    format!("{words}\n\nFrom the games they studied, they picked:\n{picks}")
        .trim()
        .to_owned()
}

/// One block per source: what it is, where it is in `.mosim/` and what it gave.
fn list_sources(project: &Project, out: &mut String, all: &[sources::Source]) {
    use sources::SourceKind as K;
    for s in all.iter().filter(|s| s.kind != K::Idea) {
        let dir = sources::reference_dir(project).join(&s.id);
        let mut what = Vec::new();
        match (&s.path, s.kind) {
            (Some(path), _) => what.push(format!("at `{path}` (outside the project)")),
            (None, K::Link) => what.push(format!("`{}`", s.origin)),
            (None, _) => match s.files.first() {
                Some(f) => what.push(format!("in `{f}`")),
                None => what.push(format!("in `.mosim/reference/{}/`", s.id)),
            },
        }
        if let Some(size) = sources::disk_size(project, s) {
            what.push(format!(
                "{} files, {}, {} docs",
                size.files,
                sources::human_bytes(size.bytes),
                size.docs
            ));
        }
        if !s.decoded() && !matches!(s.kind, K::Image | K::Folder) {
            what.push("not decoded yet (`mosim ref decode`)".to_owned());
        }
        if !s.digests.is_empty() {
            what.push(format!("{} digests", s.digests.len()));
        }
        if crate::tables::db_path(&dir).is_file() {
            what.push("tables (`mosim ref table`)".to_owned());
        }
        if !s.media.is_empty() {
            what.push("contact sheets in `media/`".to_owned());
        }
        let _ = writeln!(
            out,
            "- **{}** (`{}`, {:?}): {}",
            s.name,
            s.id,
            s.kind,
            what.join("; ")
        );
        for f in &s.findings {
            let lines: Vec<&String> = f.lines.iter().take(FINDING_LINES).collect();
            if lines.is_empty() {
                continue;
            }
            let more = f.lines.len().saturating_sub(FINDING_LINES);
            let more = if more > 0 {
                format!(" (+{more} more)")
            } else {
                String::new()
            };
            let _ = writeln!(
                out,
                "  - {}: {}{more}",
                f.group,
                lines
                    .iter()
                    .map(|l| l.as_str())
                    .collect::<Vec<_>>()
                    .join("; ")
            );
        }
    }
}

/// The checklist: per area, the overview files the tabs read and how far each is, then the
/// topics a finished study covers. What `mosim ref checklist` prints.
#[must_use]
pub fn checklist_text(project: &Project) -> String {
    let mut out = String::new();
    for info in AREAS {
        let files = state::area_files(project, info);
        let shown: Vec<String> = files
            .iter()
            .map(|f| {
                let status = match f.status {
                    FileStatus::Missing => "missing",
                    FileStatus::Draft => "draft",
                    FileStatus::Done => "written",
                };
                format!("`{}` ({status})", f.path)
            })
            .collect();
        let _ = writeln!(out, "## {}\nFiles: {}", info.name, shown.join(", "));
        for q in bank::of_area(info.id) {
            let _ = writeln!(out, "- {}", q.ask);
        }
        out.push('\n');
    }
    out
}

/// The study's task: the user's words, what they brought and where it is now, and (`find`)
/// whether to find games like their idea first. How to work is the skill's (`mosim-intake`) and
/// the agent's.
#[must_use]
pub fn study_task(project: &Project, find: bool) -> String {
    let mut out = String::from(
        "Study the other games the user brought into `.mosim/reference/`: what each is, system by system, with numbers. You decide nothing about our game and write nothing in `docs/`, `direction/` or `content/`: Design is the next step, after you. Load the `mosim-intake` skill first.\n",
    );
    let brought = said_and_brought(project, &mut out);
    if find || brought == 0 {
        out.push_str("\n## Find games like it\n\nSearch the web for games like the user's idea and propose 3–5, each with a line on why and a store link. Ask which count, then fetch (`mosim ref fetch`) and study those. When nothing fits, say so: the user goes on to Design without references.\n");
    }
    out
}

/// The copy's task: the game the user brought becomes this game, under this project's name, and
/// Mosim is set up around it. How is the skill's (`mosim-intake`, Copy a game as ours).
#[must_use]
pub fn copy_task(project: &Project) -> String {
    let name = &project.config.name;
    let mut out = format!(
        "Copy the game the user brought into this project as our game, named {name}, and set Mosim up for it: it runs in Scene and Play, and its docs, Direction, roadmap, releases and content show in Mosim. This replaces the study and Design. Load the `mosim-intake` skill first (Copy a game as ours).\n",
    );
    said_and_brought(project, &mut out);
    out
}

/// The user's words and what they brought, as task sections; returns how many things (not words)
/// they brought.
fn said_and_brought(project: &Project, out: &mut String) -> usize {
    let all = sources::list(project);
    let words = idea_text(project, &all);
    if words.is_empty() {
        out.push_str("\n## What the user said\n\nNothing yet. Look at what they brought; if it isn't clear what they want from it, ask them.\n");
    } else {
        out.push_str("\n## What the user said\n\n");
        for w in words {
            for line in w.lines() {
                let _ = writeln!(out, "> {line}");
            }
            out.push('\n');
        }
    }
    let brought = all.iter().filter(|s| s.kind != SourceKind::Idea).count();
    out.push_str("\n## What they brought\n\n");
    if brought == 0 {
        out.push_str("Nothing but their words.\n");
    } else {
        list_sources(project, out, &all);
    }
    brought
}

/// A fresh study session's task for one job: what the user asked (a Study page button or their
/// words) and/or the games they just brought, with every game so far for context.
#[must_use]
pub fn job_task(project: &Project, brought: &[sources::Source], ask: Option<&str>) -> String {
    let mut out = String::from(
        "Do one job for the user in Study. The other games are in `.mosim/reference/`, one folder each. You decide nothing about our game and write nothing in `docs/`, `direction/` or `content/`: Design is the next step. Load the `mosim-intake` skill first.\n",
    );
    if let Some(ask) = ask {
        out.push_str("\n## The job\n\n");
        for line in ask.lines() {
            let _ = writeln!(out, "> {line}");
        }
    }
    if !brought.is_empty() {
        out.push_str("\n## Study what the user just brought\n\n");
        for w in idea_text(project, brought) {
            for line in w.lines() {
                let _ = writeln!(out, "> {line}");
            }
            out.push('\n');
        }
        list_sources(project, &mut out, brought);
    }
    let all = sources::list(project);
    if all.iter().any(|s| s.kind != SourceKind::Idea) {
        out.push_str("\n## Every game so far\n\n");
        list_sources(project, &mut out, &all);
    }
    out
}

/// Makes the data Design's docs job mapped (from the references' mappings) and the feel files
/// from a feel map. What it could not make comes back as notes (and in the log).
#[must_use]
pub fn data_problems(project: &Project) -> Vec<String> {
    let mut problems = Vec::new();
    if !crate::datalock::mappings(project).is_empty() {
        problems.extend(crate::datalock::apply(project, None).1);
    }
    problems.extend(crate::feelref::apply(project, false).1);
    for p in &problems {
        tracing::warn!(note = %p, "reference data not made");
    }
    problems
}
