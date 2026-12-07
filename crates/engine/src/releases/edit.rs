//! Writes to releases: new tasks and releases, field edits, ticks, comments, features, the log
//! and the roadmap.
//!
//! Files stay hand-editable: frontmatter keys are replaced line by line (comments and key order
//! survive), and body sections are edited in place.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    Blocker, ChecklistItem, MadeState, Release, ReleaseKind, ReleaseStatus, Roadmap, Task,
    TaskStatus, find_task, format_item, load_release, load_roadmap, load_task, load_tasks,
    parse_item, release_dir, release_id, version_parts,
};
use crate::error::{Error, Result};
use crate::util::{now_ms, slug, split_frontmatter, today};

/// A task's kind is just its icon.
pub const KINDS: [&str; 7] = [
    "feature",
    "preproduction",
    "polish",
    "fix",
    "content",
    "art",
    "tech",
];

/// Refuses task ids that would leave `tasks/`.
pub fn check_task_id(id: &str) -> Result<()> {
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.' || c == '_')
        || id.starts_with('.')
    {
        return Err(Error::Invalid(format!("bad task id {id:?}")));
    }
    Ok(())
}

fn read_task(project: &Project, id: &str) -> Result<(PathBuf, String)> {
    let (_, path) = find_task(project, id)?;
    let text = std::fs::read_to_string(&path).map_err(|_| Error::NotFound(format!("task {id}")))?;
    Ok((path, text))
}

fn release_file(project: &Project, id: &str) -> Result<(PathBuf, String)> {
    let path = release_dir(project, id)?.join("release.md");
    let text =
        std::fs::read_to_string(&path).map_err(|_| Error::NotFound(format!("release {id}")))?;
    Ok((path, text))
}

fn write(path: &Path, text: &str) -> Result<()> {
    fsutil::write_atomic(path, text.as_bytes())?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Frontmatter and sections

/// A YAML scalar, quoted only when it has to be.
#[must_use]
pub fn yaml_scalar(s: &str) -> String {
    let plain = !s.is_empty()
        && !s.starts_with(|c: char| "-?:,[]{}#&*!|>'\"%@`~ ".contains(c))
        && !s.ends_with(' ')
        && !s.contains(": ")
        && !s.contains(" #")
        && !s.contains(['\n', '"', '[', ']', '{', '}', ','])
        && !matches!(
            s.to_ascii_lowercase().as_str(),
            "true" | "false" | "yes" | "no" | "null" | "~" | "on" | "off"
        )
        && s.parse::<f64>().is_err();
    if plain {
        s.to_owned()
    } else {
        serde_json::to_string(s).unwrap_or_default()
    }
}

/// An inline YAML list: `[a, b]`.
#[must_use]
pub fn yaml_list(items: &[String]) -> String {
    format!(
        "[{}]",
        items
            .iter()
            .map(|s| yaml_scalar(s))
            .collect::<Vec<_>>()
            .join(", ")
    )
}

/// Sets (`Some`) or removes (`None`) top-level frontmatter keys, keeping everything else.
#[must_use]
pub fn set_frontmatter(text: &str, fields: &[(&str, Option<String>)]) -> String {
    let (yaml, body) = split_frontmatter(text);
    let mut lines: Vec<String> = yaml.unwrap_or("").lines().map(str::to_owned).collect();
    for (key, value) in fields {
        let prefix = format!("{key}:");
        let at = lines.iter().position(|l| l.starts_with(&prefix));
        // A block list under the key (`touches:\n  - a`) goes with it.
        let span = at.map(|i| {
            let mut end = i + 1;
            while end < lines.len()
                && (lines[end].starts_with("  ") || lines[end].starts_with("- "))
            {
                end += 1;
            }
            (i, end)
        });
        match (span, value) {
            (Some((i, end)), Some(v)) => {
                // Keep `kind: feature   # feature | polish` hints, aligned where they were.
                let hash = lines[i]
                    .find(" #")
                    .filter(|&c| !lines[i][..c].contains('"'))
                    .map(|c| c + 1);
                let mut line = format!("{key}: {v}");
                if let Some(col) = hash {
                    let pad = col.saturating_sub(line.len()).max(1);
                    line = format!("{line}{}{}", " ".repeat(pad), &lines[i][col..]);
                }
                lines.splice(i..end, [line]);
            }
            (Some((i, end)), None) => {
                lines.drain(i..end);
            }
            (None, Some(v)) => lines.push(format!("{key}: {v}")),
            (None, None) => {}
        }
    }
    let mut out = String::from("---\n");
    for l in &lines {
        out.push_str(l);
        out.push('\n');
    }
    out.push_str("---\n");
    out.push_str(body);
    out
}

/// Byte range of the content under `## heading` (after the heading line, up to the next `## `).
fn section_range(body: &str, heading: &str) -> Option<(usize, usize)> {
    let marker = format!("## {heading}");
    let start = body
        .match_indices(&marker)
        .find(|(i, _)| *i == 0 || body.as_bytes()[i - 1] == b'\n')
        .map(|(i, _)| i)?;
    let after_heading = body[start..]
        .find('\n')
        .map_or(body.len(), |n| start + n + 1);
    let end = body[after_heading..]
        .find("\n## ")
        .map_or(body.len(), |n| after_heading + n + 1);
    let end = if body[after_heading..].starts_with("## ") {
        after_heading
    } else {
        end
    };
    Some((after_heading, end))
}

/// Replaces the body of `## heading` with `content` (adding the section at the end if missing).
#[must_use]
pub fn set_section(text: &str, heading: &str, content: &str) -> String {
    let content = content.trim();
    let block = |last: bool| match (content.is_empty(), last) {
        (true, _) => "\n".to_owned(),
        (false, true) => format!("{content}\n"),
        (false, false) => format!("{content}\n\n"),
    };
    if let Some((start, end)) = section_range(text, heading) {
        let last = end >= text.len();
        format!("{}{}{}", &text[..start], block(last), &text[end..])
    } else {
        let mut out = text.trim_end().to_owned();
        let _ = write!(out, "\n\n## {heading}\n{}", block(true));
        out
    }
}

/// The body of `## heading`, untrimmed lines.
fn section_text<'a>(text: &'a str, heading: &str) -> &'a str {
    section_range(text, heading).map_or("", |(s, e)| &text[s..e])
}

fn format_number(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{n:.0}")
    } else {
        let s = format!("{n:.4}");
        s.trim_end_matches('0').trim_end_matches('.').to_owned()
    }
}

fn opt(v: &str) -> Option<String> {
    let v = v.trim();
    (!v.is_empty()).then(|| yaml_scalar(v))
}

fn check_kind(kind: &str) -> Result<()> {
    if KINDS.contains(&kind) {
        Ok(())
    } else {
        Err(Error::Invalid(format!(
            "kind must be one of {}",
            KINDS.join(", ")
        )))
    }
}

/// A free id from `title`: its slug, then `-2`, `-3`… when taken.
fn free_id(title: &str, fallback: &str, taken: impl Fn(&str) -> bool) -> String {
    let base: String = slug(title).chars().take(40).collect();
    let base = base.trim_end_matches('-').to_owned();
    let base = if base.is_empty() {
        fallback.to_owned()
    } else {
        base
    };
    let mut id = base.clone();
    let mut n = 2;
    while taken(&id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

// ---------------------------------------------------------------------------------------------
// Tasks

/// A new task. Agents write most tasks as files; this is the UI's and the CLI's way.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct NewTask {
    pub title: String,
    /// The release it goes in; the current one when unset.
    pub release: Option<String>,
    pub kind: Option<String>,
    pub feature: Option<String>,
    #[ts(as = "Option<Vec<String>>", optional)]
    pub after: Vec<String>,
    pub why: Option<String>,
    #[ts(as = "Option<Vec<String>>", optional)]
    pub touches: Vec<String>,
    #[ts(as = "Option<Vec<ChecklistItem>>", optional)]
    pub checklist: Vec<ChecklistItem>,
}

/// Guesses a task's kind (its icon) from its title.
#[must_use]
pub fn guess_kind(title: &str) -> &'static str {
    let t = format!(" {} ", title.to_lowercase());
    let has = |words: &[&str]| words.iter().any(|w| t.contains(w));
    if has(&["pre-production", "preproduction", "mockup", "mock-up"]) {
        "preproduction"
    } else if has(&[
        " fix",
        "bug",
        "crash",
        "broken",
        "wrong",
        "doesn't",
        "not working",
        "freeze",
        "error",
    ]) {
        "fix"
    } else if has(&[
        "polish", "juice", "tweak", "cleanup", "clean up", "tidy", "lint", "bigger", "smaller",
        "align", "spacing", "nicer", "feel of", "smoother",
    ]) {
        "polish"
    } else if has(&[
        " art",
        "sprite",
        "icon",
        "illustration",
        "background",
        "portrait",
        "animation",
        "texture",
        "model ",
    ]) {
        "art"
    } else if has(&[
        "level", "quest", "dialogue", "copy", "content", "items", "recipes", "chapter", "event ",
        "events",
    ]) {
        "content"
    } else if has(&[
        "refactor",
        "perf",
        "build",
        " ci",
        "migrat",
        "analytics",
        "tracking",
        "save system",
        "server",
        "backend",
        "upgrade",
        "test",
    ]) {
        "tech"
    } else {
        "feature"
    }
}

/// The text of a new task file.
fn task_text(id: &str, title: &str, kind: &str, new: &NewTask, order: Option<f64>) -> String {
    let mut fm = format!(
        "---\nid: {id}\ntitle: {}\nkind: {kind}\n",
        yaml_scalar(title)
    );
    if let Some(f) = new.feature.as_deref().filter(|f| !f.trim().is_empty()) {
        let _ = writeln!(fm, "feature: {}", yaml_scalar(f.trim()));
    }
    if !new.after.is_empty() {
        let _ = writeln!(fm, "after: {}", yaml_list(&new.after));
    }
    let _ = writeln!(fm, "status: {}", TaskStatus::Todo.as_str());
    if !new.touches.is_empty() {
        let _ = writeln!(fm, "touches: {}", yaml_list(&new.touches));
    }
    if let Some(o) = order {
        let _ = writeln!(fm, "order: {}", format_number(o));
    }
    fm.push_str("---\n");
    let why = new.why.as_deref().unwrap_or("").trim();
    let why = if why.is_empty() {
        String::new()
    } else {
        format!("{why}\n")
    };
    let items: Vec<String> = new
        .checklist
        .iter()
        .filter(|i| !i.text.trim().is_empty())
        .map(format_item)
        .collect();
    let items = if items.is_empty() {
        String::new()
    } else {
        format!("{}\n", items.join("\n"))
    };
    format!("{fm}## Why\n{why}\n## Checklist\n{items}\n## Notes\n")
}

/// Creates a task file in its release. The id comes from the title and is unique across releases.
pub fn create_task(project: &Project, release: &str, new: &NewTask) -> Result<Task> {
    let title = new.title.trim();
    if title.is_empty() {
        return Err(Error::Invalid("a task needs a title".to_owned()));
    }
    let dir = release_dir(project, release)?;
    if !dir.join("release.md").is_file() {
        return Err(Error::NotFound(format!("release {release}")));
    }
    let kind = new.kind.as_deref().unwrap_or_else(|| guess_kind(title));
    check_kind(kind)?;
    let all = load_tasks(project);
    let id = free_id(title, "task", |id| all.iter().any(|t| t.id == id));
    refuse_loop(&all, &id, &new.after)?;
    let order = all
        .iter()
        .filter(|t| t.release == release)
        .filter_map(|t| t.order)
        .fold(None, |m: Option<f64>, o| Some(m.map_or(o, |m| m.max(o))))
        .map(|m| m + 1.0);
    let path = dir.join("tasks").join(format!("{id}.md"));
    write(&path, &task_text(&id, title, kind, new, order))?;
    load_task(project, &id)
}

/// Task order may not loop (doc 25 Part F): refuses and names it.
fn refuse_loop(all: &[Task], id: &str, after: &[String]) -> Result<()> {
    match super::dag::would_loop(all, id, after) {
        Some(path) => Err(Error::Invalid(format!(
            "That would make tasks wait for each other: {}",
            super::dag::describe(all, &path)
        ))),
        None => Ok(()),
    }
}

/// Fields the UI (and the pipeline) may change. `None` leaves a field alone; an empty string
/// clears an optional one.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct TaskPatch {
    pub title: Option<String>,
    pub kind: Option<String>,
    pub feature: Option<String>,
    pub after: Option<Vec<String>>,
    pub status: Option<TaskStatus>,
    pub order: Option<f64>,
    pub step: Option<String>,
    pub done_off: Option<Vec<String>>,
    pub touches: Option<Vec<String>>,
    pub why: Option<String>,
    /// Moves the task to another release.
    pub release: Option<String>,
}

/// Applies a patch to task `id`.
pub fn update(project: &Project, id: &str, patch: &TaskPatch) -> Result<Task> {
    let (file, text) = read_task(project, id)?;
    let mut fields: Vec<(&str, Option<String>)> = Vec::new();
    if let Some(t) = &patch.title {
        let t = t.trim();
        if t.is_empty() {
            return Err(Error::Invalid("a task needs a title".to_owned()));
        }
        fields.push(("title", Some(yaml_scalar(t))));
    }
    if let Some(k) = &patch.kind {
        check_kind(k)?;
        fields.push(("kind", Some(k.clone())));
    }
    if let Some(f) = &patch.feature {
        fields.push(("feature", opt(f)));
    }
    if let Some(a) = &patch.after {
        refuse_loop(&load_tasks(project), id, a)?;
        fields.push(("after", (!a.is_empty()).then(|| yaml_list(a))));
    }
    if let Some(s) = patch.status {
        fields.push(("status", Some(s.as_str().to_owned())));
        if matches!(s, TaskStatus::Todo | TaskStatus::Done) {
            fields.push(("step", None));
            fields.push(("needs-you", None));
            fields.push(("escalated", None));
        } else if s == TaskStatus::Review {
            // A step is where a Building task is; Review has none (Mosim may set `regressions`
            // after, through `step`).
            fields.push(("step", None));
        }
    }
    if let Some(o) = patch.order {
        fields.push(("order", Some(format_number(o))));
    }
    if let Some(s) = &patch.step {
        fields.push(("step", opt(s)));
    }
    if let Some(off) = &patch.done_off {
        fields.push(("done_off", (!off.is_empty()).then(|| yaml_list(off))));
    }
    if let Some(t) = &patch.touches {
        fields.push(("touches", (!t.is_empty()).then(|| yaml_list(t))));
    }
    let mut text = set_frontmatter(&text, &fields);
    if let Some(why) = &patch.why {
        text = set_section(&text, "Why", why);
    }
    write(&file, &text)?;
    if let Some(to) = patch.release.as_deref().filter(|r| !r.is_empty()) {
        move_task(project, id, to)?;
    }
    load_task(project, id)
}

/// Moves a task's file to release `to`.
fn move_task(project: &Project, id: &str, to: &str) -> Result<()> {
    let (from, path) = find_task(project, id)?;
    if from == to {
        return Ok(());
    }
    let dir = release_dir(project, to)?;
    if !dir.join("release.md").is_file() {
        return Err(Error::NotFound(format!("release {to}")));
    }
    let dest = dir.join("tasks").join(format!("{id}.md"));
    std::fs::create_dir_all(dir.join("tasks")).map_err(|e| mosim_project::Error::io(&dir, e))?;
    std::fs::rename(&path, &dest).map_err(|e| mosim_project::Error::io(&path, e))?;
    Ok(())
}

/// Sets a task's spend and sessions from the session records (Mosim-owned).
pub fn set_spend(project: &Project, id: &str, cost: f64, sessions: &[String]) -> Result<Task> {
    let (path, text) = read_task(project, id)?;
    let text = set_frontmatter(
        &text,
        &[
            ("cost", (cost > 0.0).then(|| format!("{cost:.2}"))),
            (
                "sessions",
                (!sessions.is_empty()).then(|| yaml_list(sessions)),
            ),
        ],
    );
    write(&path, &text)?;
    load_task(project, id)
}

/// Marks a task as needing the user after its checks still failed (or clears it).
pub fn set_needs_you(project: &Project, id: &str, needs_you: bool) -> Result<Task> {
    let (path, text) = read_task(project, id)?;
    // `escalated` is the old name: cleared so it can't set the flag again.
    let text = set_frontmatter(
        &text,
        &[
            ("needs-you", needs_you.then(|| "true".to_owned())),
            ("escalated", None),
        ],
    );
    write(&path, &text)?;
    load_task(project, id)
}

// ---------------------------------------------------------------------------------------------
// Ticks

/// The result of `mosim task tick` (and of ticking an exit or gate line).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TickOutcome {
    /// 1-based item number.
    pub item: u32,
    pub text: String,
}

/// Line indices (into the whole file) of the items under `## heading`.
fn item_lines(text: &str, heading: &str) -> Vec<usize> {
    let Some((start, end)) = section_range(text, heading) else {
        return Vec::new();
    };
    let first_line = text[..start].matches('\n').count();
    text[start..end]
        .lines()
        .enumerate()
        .filter(|(_, l)| parse_item(l).is_some())
        .map(|(i, _)| first_line + i)
        .collect()
}

/// Ticks item `n` (1-based) of `## heading` in `path`, noting `evidence` (what was made); unticks
/// it when `done` is false.
fn tick_in(
    path: &Path,
    what: &str,
    heading: &str,
    n: u32,
    done: bool,
    evidence: &str,
) -> Result<TickOutcome> {
    let text = std::fs::read_to_string(path).map_err(|_| Error::NotFound(what.to_owned()))?;
    let lines = item_lines(&text, heading);
    let Some(&line_no) = usize::try_from(n)
        .ok()
        .and_then(|n| n.checked_sub(1))
        .and_then(|i| lines.get(i))
    else {
        return Err(Error::Invalid(format!(
            "{what} has {} item{}; there is no item {n}",
            lines.len(),
            if lines.len() == 1 { "" } else { "s" }
        )));
    };
    let mut all: Vec<&str> = text.split('\n').collect();
    let item = parse_item(all[line_no]).expect("item line");
    let evidence = evidence.trim();
    {
        let updated = ChecklistItem {
            done,
            evidence: if done {
                (!evidence.is_empty()).then(|| evidence.to_owned())
            } else {
                None
            },
            ..item.clone()
        };
        let indent: String = all[line_no]
            .chars()
            .take_while(|c| c.is_whitespace())
            .collect();
        let line = format!("{indent}{}", format_item(&updated));
        all[line_no] = &line;
        let out = all.join("\n");
        write(path, &out)?;
    }
    Ok(TickOutcome {
        item: n,
        text: item.text,
    })
}

/// Ticks checklist item `n` (1-based) of task `id`, noting `evidence`; unticks it when `done` is
/// false.
pub fn tick(
    project: &Project,
    id: &str,
    n: u32,
    done: bool,
    evidence: &str,
) -> Result<TickOutcome> {
    let (_, path) = find_task(project, id)?;
    let out = tick_in(&path, &format!("task {id}"), "Checklist", n, done, evidence)?;
    // Unticked: what was made goes back to waiting for the user.
    if !done {
        update_made(&path, n, |s| s.approved = false)?;
    }
    Ok(out)
}

/// The request a session works for: `ask:<task>/<n>` on it, or on the session that started it
/// (`mosim art start` from a request's agent).
#[must_use]
pub fn session_request(project: &Project, session: &str) -> Option<(String, u32)> {
    let record = crate::sessions::load(project, session).ok()?;
    let ask = |item: Option<&str>| {
        let (task, n) = item?.strip_prefix("ask:")?.rsplit_once('/')?;
        Some((task.to_owned(), n.parse::<u32>().ok()?))
    };
    ask(record.item.as_deref()).or_else(|| {
        let parent = crate::sessions::load(project, record.spawned_by.as_deref()?).ok()?;
        ask(parent.item.as_deref())
    })
}

/// What a project-relative file an agent writes belongs to, as a request's made ref:
/// `.mosim/art/ui/gem/results/v1/a.png` → `art:ui/gem`, `.mosim/characters/hero/…` →
/// `character:hero`.
#[must_use]
pub fn made_ref(project: &Project, rel: &str) -> Option<String> {
    let meta = project.relative(&project.meta_dir())?;
    let rest = rel.strip_prefix(&meta)?.strip_prefix('/')?;
    if let Some(rest) = rest.strip_prefix("characters/") {
        let (id, _) = rest.split_once('/')?;
        return Some(format!("character:{id}"));
    }
    let rest = rest.strip_prefix("art/")?;
    let id = ["/results/", "/reference/"]
        .iter()
        .find_map(|cut| rest.split_once(cut).map(|(id, _)| id))
        .or_else(|| rest.strip_suffix("/request.md"))?;
    Some(format!("art:{id}"))
}

fn update_made(task_path: &Path, n: u32, change: impl FnOnce(&mut MadeState)) -> Result<()> {
    let file = super::made_path(task_path, n as usize);
    let mut state = fsutil::read_json::<MadeState>(&file).unwrap_or_default();
    change(&mut state);
    fsutil::write_json(&file, &state)?;
    Ok(())
}

/// Adds `made` (`art:hero`, `character:hero`) to what request `n` of task `id` made: it stays in
/// the request, out of its tab, until approved. `false` when it was already there.
pub fn add_made(project: &Project, id: &str, n: u32, made: &str) -> Result<bool> {
    let (_, path) = find_task(project, id)?;
    let file = super::made_path(&path, n as usize);
    let state = fsutil::read_json::<MadeState>(&file).unwrap_or_default();
    if state.made.iter().any(|m| m == made) {
        return Ok(false);
    }
    update_made(&path, n, |s| s.made.push(made.to_owned()))?;
    Ok(true)
}

/// The user approves request `n` of task `id`: it's done (ticked, unchecked when it wasn't), and
/// what it made lands in its tab.
pub fn approve(project: &Project, id: &str, n: u32) -> Result<Task> {
    let task = load_task(project, id)?;
    let i = usize::try_from(n)
        .ok()
        .and_then(|n| n.checked_sub(1))
        .filter(|&i| i < task.checklist.len())
        .ok_or_else(|| Error::Invalid(format!("task {id} has no item {n}")))?;
    let (_, path) = find_task(project, id)?;
    if !task.checklist[i].done {
        let mut items = task.checklist.clone();
        let item = &mut items[i];
        item.done = true;
        if item.evidence.is_none() && !item.made.is_empty() {
            item.evidence = Some(item.made.join(", "));
        }
        set_checklist(project, id, &items)?;
    }
    update_made(&path, n, |s| s.approved = true)?;
    load_task(project, id)
}

/// Ticks exit line `n` (1-based) of release `id`.
pub fn tick_exit(
    project: &Project,
    id: &str,
    n: u32,
    done: bool,
    evidence: &str,
) -> Result<TickOutcome> {
    let path = release_dir(project, id)?.join("release.md");
    tick_in(
        &path,
        &format!("release {id}"),
        "Exit lines",
        n,
        done,
        evidence,
    )
}

/// Replaces the checklist (the planner writes it; the UI edits it).
pub fn set_checklist(project: &Project, id: &str, items: &[ChecklistItem]) -> Result<Task> {
    let (path, text) = read_task(project, id)?;
    let lines: Vec<String> = items
        .iter()
        .filter(|i| !i.text.trim().is_empty())
        .map(format_item)
        .collect();
    write(&path, &set_section(&text, "Checklist", &lines.join("\n")))?;
    load_task(project, id)
}

// ---------------------------------------------------------------------------------------------
// Comments, accept, delete

/// Adds a comment under `## Comments`.
pub fn comment(project: &Project, id: &str, author: &str, text: &str) -> Result<Task> {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() {
        return Err(Error::Invalid("empty comment".to_owned()));
    }
    let (path, file) = read_task(project, id)?;
    let existing = section_text(&file, "Comments").trim().to_owned();
    let author = if author.trim().is_empty() {
        "you"
    } else {
        author.trim()
    };
    let entry = format!("- {} · {author}: {line}", today());
    let content = if existing.is_empty() {
        entry
    } else {
        format!("{existing}\n{entry}")
    };
    write(&path, &set_section(&file, "Comments", &content))?;
    load_task(project, id)
}

/// Takes off comment `n` (1-based, as the task lists them) from `## Comments`.
pub fn uncomment(project: &Project, id: &str, n: u32) -> Result<Task> {
    let (path, file) = read_task(project, id)?;
    let mut seen = 0;
    let mut found = false;
    let kept: Vec<&str> = section_text(&file, "Comments")
        .lines()
        .filter(|l| {
            if super::comment_line(l).is_none() {
                return true;
            }
            seen += 1;
            let gone = seen == n;
            found |= gone;
            !gone
        })
        .collect();
    if !found {
        return Err(Error::Invalid(format!("no comment {n}")));
    }
    write(
        &path,
        &set_section(&file, "Comments", kept.join("\n").trim()),
    )?;
    load_task(project, id)
}

/// Records what blocks part of task `id` (`fix`: what the user does; `suggest`: the agent's
/// answer, for a decision). The same text twice is one blocker, its fix and suggestion updated.
pub fn block(
    project: &Project,
    id: &str,
    text: &str,
    fix: Option<&str>,
    suggest: Option<&str>,
) -> Result<Task> {
    let one = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let text = one(text);
    if text.is_empty() {
        return Err(Error::Invalid("say what is missing".to_owned()));
    }
    let fix = fix.map(one).filter(|f| !f.is_empty());
    let suggest = suggest.map(one).filter(|s| !s.is_empty());
    let (path, file) = read_task(project, id)?;
    let mut list = load_task(project, id)?.blocked;
    list.retain(|b| b.text != text);
    list.push(Blocker { text, fix, suggest });
    let lines: Vec<String> = list.iter().map(Blocker::line).collect();
    write(&path, &set_section(&file, "Blocked", &lines.join("\n")))?;
    load_task(project, id)
}

/// Clears task `id`'s blockers (the user fixed them).
pub fn unblock(project: &Project, id: &str) -> Result<Task> {
    let (path, file) = read_task(project, id)?;
    if section_text(&file, "Blocked").trim().is_empty() {
        return load_task(project, id);
    }
    write(&path, &set_section(&file, "Blocked", ""))?;
    load_task(project, id)
}

/// Accepts a Review task, or a blocked Building one ("approve anyway"): it moves to Done and its
/// release's log gains a line (`note`: what changed, where, gotchas; plus what was left open).
/// With `commit`, Mosim commits the work (never pushes).
pub fn accept(
    project: &Project,
    id: &str,
    commit: bool,
    note: &str,
) -> Result<(Task, Option<String>)> {
    let task = load_task(project, id)?;
    let blocked = task.status == TaskStatus::Building && !task.blocked.is_empty();
    if task.status != TaskStatus::Review && !blocked {
        return Err(Error::Invalid(format!(
            "{} is in {}; only Review or blocked tasks can be accepted",
            task.title,
            task.status.as_str()
        )));
    }
    let open: Vec<String> = task.blocked.iter().map(|b| b.text.clone()).collect();
    let task = update(
        project,
        id,
        &TaskPatch {
            status: Some(TaskStatus::Done),
            ..TaskPatch::default()
        },
    )?;
    // Accepting the task approves what each of its requests made (a Pre-production task's mockups).
    let (_, path) = find_task(project, id)?;
    for (i, item) in task.checklist.iter().enumerate() {
        if item.section.is_some() && !item.approved {
            update_made(&path, u32::try_from(i + 1).unwrap_or(u32::MAX), |s| {
                s.approved = true;
            })?;
        }
    }
    let task = load_task(project, id)?;
    // The whole note, on one line: the next task's brief reads it, so it is never cut short.
    let note = note.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut line = if note.is_empty() {
        task.title.clone()
    } else {
        note
    };
    if !open.is_empty() {
        let _ = write!(line, " · approved with open: {}", open.join("; "));
    }
    append_log(project, &task.release, &format!("{} · {line}", task.id))?;
    let committed = if commit {
        git_commit(project, &task)?
    } else {
        None
    };
    Ok((task, committed))
}

/// Appends `- <today> · <line>` to the release's `log.md`.
pub fn append_log(project: &Project, release: &str, line: &str) -> Result<()> {
    let path = release_dir(project, release)?.join("log.md");
    let mut text =
        std::fs::read_to_string(&path).unwrap_or_else(|_| format!("# {release} log\n\n"));
    if !text.ends_with('\n') {
        text.push('\n');
    }
    let _ = writeln!(
        text,
        "- {} · {}",
        today(),
        line.split_whitespace().collect::<Vec<_>>().join(" ")
    );
    write(&path, &text)
}

/// `git add -A && git commit` with the task's title. `None` when there is nothing to commit or
/// the game isn't a git repository.
fn git_commit(project: &Project, task: &Task) -> Result<Option<String>> {
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .args(args)
            .current_dir(project.root())
            .output()
    };
    let Ok(inside) = git(&["rev-parse", "--is-inside-work-tree"]) else {
        return Ok(None);
    };
    if !inside.status.success() {
        return Ok(None);
    }
    let status = git(&["status", "--porcelain"]).map_err(|e| Error::Invalid(e.to_string()))?;
    if status.stdout.is_empty() {
        return Ok(None);
    }
    let add = git(&["add", "-A"]).map_err(|e| Error::Invalid(e.to_string()))?;
    if !add.status.success() {
        return Err(Error::Invalid(
            String::from_utf8_lossy(&add.stderr).trim().to_owned(),
        ));
    }
    let message = format!(
        "{}\n\nMosim task {} ({})",
        task.title, task.id, task.release
    );
    let out = git(&["commit", "-q", "-m", &message]).map_err(|e| Error::Invalid(e.to_string()))?;
    if !out.status.success() {
        return Err(Error::Invalid(format!(
            "git commit failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    let head = git(&["rev-parse", "--short", "HEAD"]).map_err(|e| Error::Invalid(e.to_string()))?;
    Ok(Some(
        String::from_utf8_lossy(&head.stdout).trim().to_owned(),
    ))
}

/// Deletes a To do task (others hold work and history).
pub fn delete(project: &Project, id: &str) -> Result<()> {
    let task = load_task(project, id)?;
    if task.status != TaskStatus::Todo {
        return Err(Error::Invalid("only To do tasks can be deleted".to_owned()));
    }
    let (_, path) = find_task(project, id)?;
    std::fs::remove_file(&path).map_err(|e| mosim_project::Error::io(&path, e))?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Releases

/// A new release: "v0.6 Events" (version then name), or the next version when it has none.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct NewRelease {
    /// `v0.6 Events`, `0.6 Events` or just `Events`.
    pub text: String,
    pub goal: Option<String>,
    pub phase: Option<String>,
    pub kind: Option<ReleaseKind>,
    /// Put it right after this release on the roadmap (else at the end).
    pub after: Option<String>,
    /// The reskin it builds (doc 28).
    pub skin: Option<String>,
}

/// `v0.6 Events` → (`Some("0.6")`, `Events`).
#[must_use]
pub fn split_version(text: &str) -> (Option<String>, String) {
    let text = text.trim();
    let (first, rest) = text.split_once(' ').unwrap_or((text, ""));
    let v = first.trim_start_matches(['v', 'V']);
    if version_parts(v).is_some() && v.contains('.') {
        (Some(v.to_owned()), rest.trim().to_owned())
    } else {
        (None, text.to_owned())
    }
}

/// The next minor version after every release (`0.5` → `0.6`; `0.1` when there are none).
#[must_use]
pub fn next_version(releases: &[Release]) -> String {
    let max = releases
        .iter()
        .filter_map(|r| version_parts(&r.version))
        .max();
    match max {
        Some(p) => format!("{}.{}", p[0], p[1] + 1),
        None => "0.1".to_owned(),
    }
}

/// The text of a new `release.md`.
fn release_text(id: &str, version: &str, name: &str, new: &NewRelease) -> String {
    let mut fm = format!(
        "---\nid: {id}\nversion: {}\nname: {}\n",
        yaml_scalar(version),
        yaml_scalar(name)
    );
    if let Some(p) = new.phase.as_deref().filter(|p| !p.trim().is_empty()) {
        let _ = writeln!(fm, "phase: {}", yaml_scalar(p.trim()));
    }
    let _ = writeln!(fm, "kind: {}", new.kind.unwrap_or_default().as_str());
    let _ = writeln!(fm, "status: {}", ReleaseStatus::Planned.as_str());
    if let Some(s) = new.skin.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = writeln!(fm, "skin: {}", yaml_scalar(s.trim()));
    }
    fm.push_str("---\n");
    let goal = new.goal.as_deref().unwrap_or("").trim();
    let goal = if goal.is_empty() {
        String::new()
    } else {
        format!("{goal}\n")
    };
    format!("{fm}## Goal\n{goal}\n## Exit lines\n\n## Features\n\n## Notes\n")
}

/// Creates a release (folder, `release.md`) and puts it on the roadmap.
pub fn create_release(project: &Project, new: &NewRelease) -> Result<Release> {
    let roadmap = load_roadmap(project)?;
    let releases = super::load_releases(project, &roadmap);
    let (version, name) = split_version(&new.text);
    let version = version.unwrap_or_else(|| next_version(&releases));
    let id =
        release_id(&version).ok_or_else(|| Error::Invalid(format!("bad version {version:?}")))?;
    let dir = release_dir(project, &id)?;
    if dir.join("release.md").exists() {
        return Err(Error::Invalid(format!("release v{version} already exists")));
    }
    let name = if name.trim().is_empty() {
        format!("v{version}")
    } else {
        name
    };
    write(
        &dir.join("release.md"),
        &release_text(&id, &version, &name, new),
    )?;
    let mut roadmap = roadmap;
    // Releases on disk the roadmap didn't list keep their place before the new one.
    for r in &releases {
        if !roadmap.releases.contains(&r.id) {
            roadmap.releases.push(r.id.clone());
        }
    }
    let at = new
        .after
        .as_deref()
        .and_then(|a| roadmap.releases.iter().position(|r| r == a))
        .map_or(roadmap.releases.len(), |i| i + 1);
    roadmap.releases.insert(at, id.clone());
    save_roadmap(project, &roadmap)?;
    load_release(project, &id)
}

/// Fields of a release the UI (and the pipeline) may change.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct ReleasePatch {
    pub name: Option<String>,
    /// Shown version (`0.3.0` once shipping); the id stays.
    pub version: Option<String>,
    pub phase: Option<String>,
    pub kind: Option<ReleaseKind>,
    pub status: Option<ReleaseStatus>,
    pub goal: Option<String>,
    pub notes: Option<String>,
    pub exit: Option<Vec<ChecklistItem>>,
}

/// Applies a patch to release `id`.
pub fn update_release(project: &Project, id: &str, patch: &ReleasePatch) -> Result<Release> {
    let (file, text) = release_file(project, id)?;
    let mut fields: Vec<(&str, Option<String>)> = Vec::new();
    if let Some(n) = &patch.name {
        let n = n.trim();
        if n.is_empty() {
            return Err(Error::Invalid("a release needs a name".to_owned()));
        }
        fields.push(("name", Some(yaml_scalar(n))));
    }
    if let Some(v) = &patch.version {
        if version_parts(v).is_none() {
            return Err(Error::Invalid(format!("bad version {v:?}")));
        }
        fields.push((
            "version",
            Some(yaml_scalar(v.trim().trim_start_matches('v'))),
        ));
    }
    if let Some(p) = &patch.phase {
        fields.push(("phase", opt(p)));
    }
    if let Some(k) = patch.kind {
        fields.push(("kind", Some(k.as_str().to_owned())));
    }
    if let Some(s) = patch.status {
        fields.push(("status", Some(s.as_str().to_owned())));
        fields.push(("shipped", (s == ReleaseStatus::Shipped).then(today)));
    }
    let mut text = set_frontmatter(&text, &fields);
    if let Some(g) = &patch.goal {
        text = set_section(&text, "Goal", g);
    }
    if let Some(n) = &patch.notes {
        text = set_section(&text, "Notes", n);
    }
    if let Some(items) = &patch.exit {
        let lines: Vec<String> = items
            .iter()
            .filter(|i| !i.text.trim().is_empty())
            .map(format_item)
            .collect();
        text = set_section(&text, "Exit lines", &lines.join("\n"));
    }
    write(&file, &text)?;
    load_release(project, id)
}

/// The `### id · title` block of a feature.
fn feature_block(id: &str, title: &str, why: &str, docs: &[String]) -> String {
    let mut out = format!("### {id} · {title}\n");
    if !why.trim().is_empty() {
        let _ = writeln!(out, "why: {}", why.trim());
    }
    if !docs.is_empty() {
        let _ = writeln!(out, "docs: {}", docs.join(", "));
    }
    out
}

/// The `### ` blocks under `## Features`, as (id, raw block).
fn feature_blocks(text: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for line in section_text(text, "Features").lines() {
        if let Some(head) = line.trim().strip_prefix("### ") {
            let id = head.split(" · ").next().unwrap_or(head).trim().to_owned();
            out.push((id, format!("{line}\n")));
        } else if let Some((_, block)) = out.last_mut() {
            block.push_str(line);
            block.push('\n');
        }
    }
    out
}

fn write_features(text: &str, blocks: &[(String, String)]) -> String {
    let content = blocks
        .iter()
        .map(|(_, b)| b.trim_end().to_owned())
        .collect::<Vec<_>>()
        .join("\n\n");
    set_section(text, "Features", &content)
}

/// Adds a feature to a release from one sentence. Its id comes from the title.
pub fn add_feature(project: &Project, release: &str, title: &str, why: &str) -> Result<Release> {
    let title = title.trim();
    if title.is_empty() {
        return Err(Error::Invalid("a feature needs a title".to_owned()));
    }
    let (path, text) = release_file(project, release)?;
    let mut blocks = feature_blocks(&text);
    let id = free_id(title, "feature", |id| blocks.iter().any(|(b, _)| b == id));
    blocks.push((id.clone(), feature_block(&id, title, why, &[])));
    write(&path, &write_features(&text, &blocks))?;
    load_release(project, release)
}

/// Adds a comment to a feature: a `- <today> · <author>: <text>` line at the end of its block.
pub fn comment_feature(
    project: &Project,
    release: &str,
    feature: &str,
    author: &str,
    text: &str,
) -> Result<Release> {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() {
        return Err(Error::Invalid("empty comment".to_owned()));
    }
    let author = if author.trim().is_empty() {
        "you"
    } else {
        author.trim()
    };
    let (path, text) = release_file(project, release)?;
    let mut blocks = feature_blocks(&text);
    let Some((_, block)) = blocks.iter_mut().find(|(id, _)| id == feature) else {
        return Err(Error::NotFound(format!("feature {feature} in {release}")));
    };
    *block = format!("{}\n- {} · {author}: {line}\n", block.trim_end(), today());
    write(&path, &write_features(&text, &blocks))?;
    load_release(project, release)
}

/// A hotfix of a shipped release: `x.y.z+1`, right after it, for fix tasks only.
pub fn hotfix(project: &Project, of: &str) -> Result<Release> {
    let base = load_release(project, of)?;
    if base.status != ReleaseStatus::Shipped {
        return Err(Error::Invalid(
            "only a shipped release gets a hotfix".to_owned(),
        ));
    }
    let roadmap = load_roadmap(project)?;
    let releases = super::load_releases(project, &roadmap);
    let parts = version_parts(&base.version)
        .ok_or_else(|| Error::Invalid(format!("bad version {:?}", base.version)))?;
    let mut patch = parts.get(2).copied().unwrap_or(0) + 1;
    let version = loop {
        let v = format!("{}.{}.{patch}", parts[0], parts[1]);
        if !releases
            .iter()
            .any(|r| version_parts(&r.version) == version_parts(&v))
        {
            break v;
        }
        patch += 1;
    };
    create_release(
        project,
        &NewRelease {
            text: format!("{version} Hotfix"),
            goal: Some(format!("Fix what v{} shipped with.", base.version)),
            phase: base.phase.clone(),
            kind: Some(ReleaseKind::Client),
            after: Some(base.id),
            skin: None,
        },
    )
}

// ---------------------------------------------------------------------------------------------
// Roadmap

/// Saves the roadmap (`$schema` first).
pub fn save_roadmap(project: &Project, roadmap: &Roadmap) -> Result<Roadmap> {
    for (i, p) in roadmap.phases.iter().enumerate() {
        if p.id.trim().is_empty() || p.name.trim().is_empty() {
            return Err(Error::Invalid(format!(
                "phase {} needs an id and a name",
                i + 1
            )));
        }
        if roadmap.phases[..i].iter().any(|q| q.id == p.id) {
            return Err(Error::Invalid(format!("phase {} is listed twice", p.id)));
        }
    }
    let mut value = serde_json::Map::new();
    value.insert(
        "$schema".to_owned(),
        serde_json::Value::String(mosim_project::schema::schema_url("roadmap")),
    );
    if let serde_json::Value::Object(rest) =
        serde_json::to_value(roadmap).map_err(|e| Error::Invalid(e.to_string()))?
    {
        value.extend(rest);
    }
    let path = project.roadmap_path();
    fsutil::write_atomic(
        &path,
        fsutil::format_json(&serde_json::Value::Object(value)).as_bytes(),
    )?;
    Ok(roadmap.clone())
}

/// The user accepted the plan: stamps it so later doc changes show "Docs changed since the plan".
pub fn accept_roadmap(project: &Project) -> Result<Roadmap> {
    let mut roadmap = load_roadmap(project)?;
    #[allow(clippy::cast_precision_loss)]
    {
        roadmap.accepted = Some(now_ms() as f64);
    }
    save_roadmap(project, &roadmap)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_comment_can_be_deleted() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::create_dir_all(root.join(".mosim/releases/v0-1/tasks")).unwrap();
        std::fs::write(root.join(".mosim/project.json"), r#"{"name":"t"}"#).unwrap();
        std::fs::write(
            root.join(".mosim/releases/v0-1/release.md"),
            "---\nid: v0-1\nname: One\n---\n",
        )
        .unwrap();
        std::fs::write(
            root.join(".mosim/releases/v0-1/tasks/a.md"),
            "---\nid: a\ntitle: A\nstatus: todo\n---\n\n## Why\n\nx\n",
        )
        .unwrap();
        let project = Project::open(root).unwrap();
        comment(&project, "a", "you", "first").unwrap();
        comment(&project, "a", "you", "second").unwrap();
        let task = uncomment(&project, "a", 1).unwrap();
        let texts: Vec<&str> = task.comments.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(texts, ["second"]);
        assert!(uncomment(&project, "a", 5).is_err());
        assert_eq!(uncomment(&project, "a", 1).unwrap().comments.len(), 0);
    }

    #[test]
    fn frontmatter_edits_keep_the_rest() {
        let text = "---\nid: a\nkind: feature            # feature | polish\nstatus: idea\ntouches:\n  - ui:a\n---\n## Why\nx\n";
        let out = set_frontmatter(
            text,
            &[
                ("kind", Some("polish".into())),
                ("status", Some("next".into())),
                ("touches", Some("[ui:b]".into())),
                ("order", Some("2".into())),
            ],
        );
        assert_eq!(
            out,
            "---\nid: a\nkind: polish             # feature | polish\nstatus: next\ntouches: [ui:b]\norder: 2\n---\n## Why\nx\n"
        );
        let out = set_frontmatter(&out, &[("order", None)]);
        assert!(!out.contains("order"));
    }

    #[test]
    fn feature_blocks_round_trip() {
        let text = "---\nid: v0-3\n---\n## Goal\ng\n\n## Features\n### daily · Daily\nwhy: back\n\n### streaks · Streaks\nwhy: habit\n\n## Notes\nn\n";
        let mut blocks = feature_blocks(text);
        assert_eq!(blocks.len(), 2);
        let (_, daily) = blocks.remove(0);
        assert!(daily.contains("why: back"));
        let out = write_features(text, &blocks);
        assert!(out.contains("## Features\n### streaks · Streaks\nwhy: habit\n\n## Notes"));
        assert!(!out.contains("daily"));
    }
}
