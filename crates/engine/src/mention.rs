//! What the user `@`-mentioned, for the agent: one short entry per item, enough to know what it is
//! and where to read more. Used by a new session's brief and by every later message in it.

use std::fmt::Write as _;
use std::path::Path;

use mosim_index::{Index, Item};
use mosim_project::{ContentRef, Project};
use serde_json::Value;

use crate::error::Result;
use crate::util::split_frontmatter;

/// Most characters of an item's words (a task's why, a doc's opening, a request's line) an
/// entry quotes.
const MAX_EXCERPT: usize = 400;

/// One mentioned item as the dock sends it: `label<TAB>ref` (the message names it `@label`), or
/// a bare ref.
#[must_use]
pub fn split(entry: &str) -> (Option<&str>, &str) {
    match entry.split_once('\t') {
        Some((label, r)) if !label.trim().is_empty() => (Some(label.trim()), r.trim()),
        Some((_, r)) => (None, r.trim()),
        None => (None, entry.trim()),
    }
}

/// The `Mentioned` block for `refs` (`kind:id[@state]`, or `label<TAB>ref`), empty when there are
/// none: one line per item, keyed by the `@label` the message uses, with where it is.
pub fn describe(project: &Project, index: &Index, refs: &[String]) -> Result<String> {
    describe_under(
        project,
        index,
        refs,
        "What they pointed at (each @name in their message, and where it is):",
    )
}

/// [`describe`] under its own first line (a comment's: where the things it is on live).
pub fn describe_under(
    project: &Project,
    index: &Index,
    refs: &[String],
    header: &str,
) -> Result<String> {
    let mut out = String::new();
    let mut seen = Vec::new();
    for (label, raw) in refs.iter().map(|r| split(r)) {
        if raw.is_empty() || seen.contains(&raw) {
            continue;
        }
        seen.push(raw);
        if out.is_empty() {
            out.push_str(header);
            out.push('\n');
        }
        // What a line starts with: the message's `@name`, else the ref.
        let head = label.map_or_else(|| raw.to_owned(), |l| format!("@{l}"));
        // A file, or a piece of a character being made, dragged in from its tab.
        if let Some(entry) = studio_entry(project, raw) {
            let _ = write!(out, "- {head}");
            out.push_str(&entry);
            continue;
        }
        let Ok(target) = raw.parse::<ContentRef>() else {
            let _ = writeln!(out, "- {head}");
            continue;
        };
        let Some(item) = index.item(&target.key())? else {
            let _ = writeln!(out, "- {head} ({raw}): not found (deleted or not made yet)");
            continue;
        };
        let _ = write!(out, "- {head}");
        if label.is_some() {
            let _ = write!(out, " = {raw}");
        }
        if let Some(title) = item.title.as_deref().filter(|t| *t != item.id) {
            let _ = write!(out, " \"{title}\"");
        }
        let line = item
            .line
            .filter(|l| *l > 1)
            .map(|l| format!(":{l}"))
            .unwrap_or_default();
        let _ = write!(out, " `{}{line}`", item.path);
        let mut notes = Vec::new();
        if let Some(category) = item.category.as_deref() {
            notes.push(category.to_owned());
        }
        if item.kind == "ui" {
            let states = index.states(&item.id)?;
            if !states.is_empty() {
                notes.push(format!("states: {}", states.join(", ")));
            }
        }
        let uses = index.uses(&target.key())?.len();
        if uses > 0 {
            notes.push(format!(
                "used in {uses} place{}",
                if uses == 1 { "" } else { "s" }
            ));
        }
        if !notes.is_empty() {
            let _ = write!(out, " ({})", notes.join("; "));
        }
        out.push('\n');
        if let Some(words) = excerpt(project, &item) {
            let _ = writeln!(out, "  {words}");
        }
        out.push_str(&studio_details(project, &item.kind, &item.id));
    }
    Ok(out)
}

/// Most entries a folder lists.
const MAX_LISTED: usize = 24;

/// `.mosim/characters/<id>`, project-relative.
fn character_dir(project: &Project, id: &str) -> String {
    project
        .relative(&project.meta_dir().join("characters").join(id))
        .unwrap_or_else(|| format!(".mosim/characters/{id}"))
}

/// A folder's files and subfolders (a subfolder with how many files), sorted, at most
/// [`MAX_LISTED`].
fn listing(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_owned();
            if name.starts_with('.') {
                return None;
            }
            Some(if e.path().is_dir() {
                let n = std::fs::read_dir(e.path()).map_or(0, Iterator::count);
                format!("{name}/ ({n})")
            } else {
                name
            })
        })
        .collect();
    names.sort();
    if names.len() > MAX_LISTED {
        let more = names.len() - MAX_LISTED;
        names.truncate(MAX_LISTED);
        names.push(format!("… {more} more"));
    }
    names
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// Where a character's or move's files are, beyond its item's own file.
fn studio_details(project: &Project, kind: &str, id: &str) -> String {
    let mut out = String::new();
    match kind {
        "character" => {
            let rel = character_dir(project, id);
            let dir = project.root().join(&rel);
            if dir.is_dir() {
                let _ = writeln!(out, "  folder `{rel}/`: {}", listing(&dir).join(", "));
            }
            let shipped = project
                .content_dir()
                .join("characters")
                .join(format!("{id}.character.json"));
            if let Some(rel) = shipped
                .is_file()
                .then(|| project.relative(&shipped))
                .flatten()
            {
                let _ = writeln!(out, "  in the game: `{rel}`");
            }
        }
        "move" => {
            if let Some((character, name)) = id.split_once('/') {
                let rel = format!(
                    "{}/moves/{name}.move.json",
                    character_dir(project, character)
                );
                if project.root().join(&rel).is_file() {
                    let _ = writeln!(
                        out,
                        "  move file `{rel}` (character `character:{character}`)"
                    );
                }
            }
        }
        _ => {}
    }
    out
}

/// A dragged-in thing the index doesn't hold: `file:<path>` (a file or folder),
/// `part:<character>/<piece>` and `outfit:<character>/<name>` (from the character's `body.json`),
/// `demo:<id>[/<move>]` (a demo character or one of its moves), `node:<file>#<pointer>` or
/// `node:<code line>` (a thing in the running game, from Play's outline), `action:<id>` (a button
/// in Play › Actions).
fn studio_entry(project: &Project, raw: &str) -> Option<String> {
    let (kind, rest) = raw.split_once(':')?;
    let mut out = String::new();
    match kind {
        "file" => {
            let path = Path::new(rest);
            let full = if path.is_absolute() {
                path.to_path_buf()
            } else {
                project.root().join(rest)
            };
            if full.is_dir() {
                let _ = writeln!(out, ": folder `{rest}/` — {}", listing(&full).join(", "));
            } else if let Ok(meta) = std::fs::metadata(&full) {
                let _ = writeln!(out, ": file `{rest}` ({} KB)", meta.len().div_ceil(1024));
            } else {
                let _ = writeln!(out, ": `{rest}` not found (deleted or not made yet)");
            }
        }
        "request" => return request_entry(project, rest),
        "study" => return Some(study_entry(project, rest)),
        "demo" => return Some(demo_entry(rest)),
        "node" => return Some(node_entry(project, rest)),
        "action" => return Some(action_entry(project, rest)),
        "part" | "outfit" => {
            let (character, name) = rest.split_once('/')?;
            let body_rel = format!("{}/body.json", character_dir(project, character));
            let body = read_json(&project.root().join(&body_rel));
            let list = if kind == "part" { "pieces" } else { "outfits" };
            let found = body
                .as_ref()
                .and_then(|b| b.get(list))
                .and_then(Value::as_array)
                .and_then(|a| {
                    a.iter()
                        .find(|p| p.get("name").and_then(Value::as_str) == Some(name))
                });
            let what = if kind == "part" { "part" } else { "outfit" };
            let _ = write!(
                out,
                ": the {what} `{name}` of `character:{character}`, in `{body_rel}` ({list})"
            );
            let Some(found) = found else {
                out.push_str(": not found there\n");
                return Some(out);
            };
            out.push('\n');
            let text = |k: &str| found.get(k).and_then(Value::as_str);
            let dir = character_dir(project, character);
            if kind == "part" {
                let mut notes = Vec::new();
                if let Some(image) = text("image") {
                    notes.push(format!("image `{dir}/{image}`"));
                }
                if let Some(joint) = text("joint") {
                    notes.push(format!("on joint {joint}"));
                }
                if let Some(to) = text("to") {
                    notes.push(format!("bends to {to}"));
                }
                if let Some(outfit) = text("outfit") {
                    notes.push(format!("outfit {outfit}"));
                }
                if found.get("hidden").and_then(Value::as_bool) == Some(true) {
                    notes.push("hidden".to_owned());
                }
                let _ = writeln!(out, "  {}", notes.join("; "));
            } else {
                let looks: Vec<String> = found
                    .get("looks")
                    .and_then(Value::as_object)
                    .into_iter()
                    .flatten()
                    .filter_map(|(piece, img)| Some(format!("{piece} → `{dir}/{}`", img.as_str()?)))
                    .collect();
                if !looks.is_empty() {
                    let _ = writeln!(out, "  looks: {}", looks.join(", "));
                }
                if let Some(notes) = text("notes") {
                    let _ = writeln!(out, "  {notes}");
                }
            }
        }
        _ => return None,
    }
    Some(out)
}

/// A button in Play › Actions (`action:<id>`): its file, picture, whether it needs the running game,
/// and what the user fills in.
fn action_entry(project: &Project, id: &str) -> String {
    let Some(a) = crate::actions::list(project)
        .actions
        .into_iter()
        .find(|a| a.id == id)
    else {
        return format!(
            ": the action `{id}`, not found in `.mosim/actions/` (deleted or renamed)\n"
        );
    };
    let mut out = format!(
        ": the action \"{}\" (Play › Actions, the mosim-test skill), file `{}`; {}",
        a.name,
        a.path,
        if a.needs_game {
            "runs inside the running game"
        } else {
            "runs in Node without the game (`needsGame = false`)"
        }
    );
    match &a.icon {
        Some(icon) => {
            let _ = write!(out, "; picture `{icon}`");
        }
        None => out.push_str("; no picture yet"),
    }
    out.push('\n');
    if let Some(d) = &a.description {
        let _ = writeln!(out, "  {d}");
    }
    let inputs: Vec<String> = a
        .inputs
        .as_ref()
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .map(|(key, f)| {
            let mut s = format!(
                "{key} ({}",
                f.get("type").and_then(Value::as_str).unwrap_or("?")
            );
            if let Some(opts) = f.get("options").and_then(Value::as_array) {
                let opts: Vec<String> = opts
                    .iter()
                    .map(|o| o.as_str().map_or_else(|| o.to_string(), str::to_owned))
                    .collect();
                let _ = write!(s, ": {}", opts.join(", "));
            }
            if let Some(d) = f.get("default") {
                let _ = write!(s, ", default {d}");
            }
            s.push(')');
            s
        })
        .collect();
    if !inputs.is_empty() {
        let _ = writeln!(out, "  inputs: {}", inputs.join("; "));
    }
    out
}

/// A thing in the running game (`node:<file>#<pointer>`, or `node:<code line>` when code made
/// it): where it is set. A file starting with `/` is the game's own; others are in its content.
fn node_entry(project: &Project, rest: &str) -> String {
    let Some((file, pointer)) = rest.split_once('#') else {
        return format!(": a thing in the game, made by code at `{rest}`\n");
    };
    let path = file.strip_prefix('/').map_or_else(
        || {
            let full = project.content_dir().join(file);
            project.relative(&full).unwrap_or_else(|| file.to_owned())
        },
        str::to_owned,
    );
    let at = if pointer.is_empty() {
        String::new()
    } else {
        format!(" at `{pointer}`")
    };
    format!(": a thing in the game, set in `{path}`{at}\n")
}

/// A demo (`demo:<id>`) or one of its moves (`demo:<id>/<move>`): what it is and where its pack
/// is on this machine. Demos stay out of games; their files are read or copied from the pack.
fn demo_entry(rest: &str) -> String {
    let (id, clip) = match rest.split_once('/') {
        Some((id, clip)) => (id, Some(clip)),
        None => (rest, None),
    };
    let Some(demo) = crate::demos::find(id) else {
        return format!(": demo `{id}` not found (removed from this machine)\n");
    };
    let dir = crate::demos::dir(id);
    let mut out = String::new();
    if let Some(clip) = clip {
        let _ = writeln!(
            out,
            ": the move `{clip}` of the demo character \"{}\" (`demo:{id}`; study only, not in the game)",
            demo.name
        );
        let Some(dir) = dir else {
            out.push_str("  built into Mosim; add the demo to the project to get its files\n");
            return out;
        };
        let character = dir.join("character");
        // The converter may rename a move; `import.json` maps the rig's name to its file.
        let file = read_json(&character.join("import.json"))
            .and_then(|n| n.get("moves")?.get(clip)?.as_str().map(str::to_owned))
            .unwrap_or_else(|| clip.to_owned());
        let path = character.join("moves").join(format!("{file}.move.json"));
        if path.is_file() {
            let _ = writeln!(out, "  move file `{}`", path.display());
        }
        let _ = writeln!(
            out,
            "  in the Spine skeleton `{}` as animation `{clip}`",
            dir.join("rig.json.gz").display()
        );
    } else {
        let _ = writeln!(
            out,
            ": demo character \"{}\" ({} moves; study only, not in the game): {}",
            demo.name, demo.stats.moves, demo.about
        );
        let Some(dir) = dir else {
            out.push_str("  built into Mosim; add the demo to the project to get its files\n");
            return out;
        };
        let _ = writeln!(
            out,
            "  pack `{}/`: {}",
            dir.display(),
            listing(&dir).join(", ")
        );
        let character = dir.join("character");
        if character.is_dir() {
            let _ = writeln!(
                out,
                "  as a Mosim character `{}/`: {}",
                character.display(),
                listing(&character).join(", ")
            );
        }
    }
    out
}

/// Something from Study, in a studied game's folder `.mosim/reference/<source>/`: the game
/// (`study:<source>`), one area of its X-ray (`study:<source>/<area>`), a system
/// (`study:<source>/system/<id>`), a feel moment (`study:<source>/feel/<name>`) or a decoded table
/// (`study:<source>/table/<name>`). What the study learned about it, and where to read more.
fn study_entry(project: &Project, rest: &str) -> String {
    let (id, what) = rest.split_once('/').unwrap_or((rest, ""));
    let rel = format!(".mosim/reference/{id}");
    let dir = project.root().join(&rel);
    let Some(source) = read_json(&dir.join("source.json")) else {
        return format!(": the studied game `{id}`, not found in `{rel}/` (deleted)\n");
    };
    let game = text(&source, "name").unwrap_or_else(|| id.to_owned());
    let xray = read_json(&dir.join("xray.json")).and_then(|x| x.get("areas").cloned());
    match what.split_once('/') {
        None if what.is_empty() => study_game(&dir, &rel, &game, &source, xray.as_ref()),
        None => study_area(&rel, &game, what, xray.as_ref().and_then(|x| x.get(what))),
        Some(("system", sys)) => study_system(&dir, &rel, &game, sys),
        Some(("feel", name)) => {
            let mut out = format!(
                ": the feel moment \"{name}\" of the studied game \"{game}\" (Study › Feel), measured from its own files in `{rel}/`\n"
            );
            if let Some(m) = by_id(read_json(&dir.join("feel-map.json")), "moments", name) {
                let _ = writeln!(out, "  in `{rel}/feel-map.json`: {m}");
            }
            out
        }
        Some(("table", table)) => format!(
            ": the table `{table}` decoded from the studied game \"{game}\" (Study › Numbers), in `{rel}/tables.db` (SQLite)\n"
        ),
        Some(_) => format!(": `{what}` of the studied game \"{game}\", in `{rel}/`\n"),
    }
}

/// A string field of a JSON object.
fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// The entry of `doc[list]` whose `id` is `id`.
fn by_id(doc: Option<Value>, list: &str, id: &str) -> Option<Value> {
    doc?.get(list)?
        .as_array()?
        .iter()
        .find(|e| text(e, "id").as_deref() == Some(id))
        .cloned()
}

/// A studied game: its folder, where it came from, and one line per area its X-ray learned.
fn study_game(dir: &Path, rel: &str, game: &str, source: &Value, xray: Option<&Value>) -> String {
    let mut out = format!(
        ": the studied game \"{game}\" (Study), folder `{rel}/` — {}\n",
        listing(dir).join(", ")
    );
    let from: Vec<String> = [text(source, "origin"), text(source, "engine")]
        .into_iter()
        .flatten()
        .filter(|s| !s.is_empty())
        .collect();
    if !from.is_empty() {
        let _ = writeln!(out, "  from {}", from.join("; "));
    }
    for (name, a) in xray.and_then(Value::as_object).into_iter().flatten() {
        if let Some(summary) = text(a, "summary").filter(|s| !s.is_empty()) {
            let _ = writeln!(out, "  {name}: {summary}");
        }
    }
    let _ = writeln!(out, "  its X-ray with facts and sources: `{rel}/xray.json`");
    out
}

/// One area of a studied game's X-ray: its summary, each fact with its source, what wasn't found.
fn study_area(rel: &str, game: &str, what: &str, area: Option<&Value>) -> String {
    let mut out = format!(
        ": the {what} of the studied game \"{game}\" (Study › X-ray), in `{rel}/xray.json` (areas.{what})\n"
    );
    let Some(a) = area else {
        let _ = writeln!(out, "  not studied yet; what tools found is in `{rel}/`");
        return out;
    };
    if let Some(summary) = text(a, "summary").filter(|s| !s.is_empty()) {
        let _ = writeln!(out, "  {summary}");
    }
    let list = |k: &str| {
        a.get(k)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    for f in list("facts") {
        let Some(line) = f.as_str().map(str::to_owned).or_else(|| text(&f, "text")) else {
            continue;
        };
        match text(&f, "cite") {
            Some(cite) => _ = writeln!(out, "  - {line} ({cite})"),
            None => _ = writeln!(out, "  - {line}"),
        }
    }
    for m in list("missing") {
        if let Some(m) = m.as_str() {
            let _ = writeln!(out, "  not measured: {m}");
        }
    }
    out
}

/// A system of a studied game: how it works, its tables, and the study's page on it.
fn study_system(dir: &Path, rel: &str, game: &str, sys: &str) -> String {
    let found = by_id(read_json(&dir.join("routes.json")), "systems", sys);
    let field = |k: &str| {
        found
            .as_ref()
            .and_then(|s| text(s, k))
            .filter(|s| !s.is_empty())
    };
    let name = field("name").unwrap_or_else(|| sys.to_owned());
    let mut out =
        format!(": the system \"{name}\" of the studied game \"{game}\" (Study › Systems)\n");
    if let Some(how) = field("how") {
        let _ = writeln!(out, "  {how}");
    }
    let tables: Vec<&str> = found
        .as_ref()
        .and_then(|s| s.get("tables")?.as_array())
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    if !tables.is_empty() {
        let _ = writeln!(
            out,
            "  tables: {} (in `{rel}/tables.db`)",
            tables.join(", ")
        );
    }
    if dir.join("systems").join(format!("{sys}.md")).is_file() {
        let _ = writeln!(out, "  the study's page on it: `{rel}/systems/{sys}.md`");
    }
    out
}

/// Most characters of a request's full brief an entry quotes (the rest is a command away).
const MAX_BRIEF: usize = 300;

/// A task's request (`request:<task>/<n>`, a checklist line a tab makes): what it asks, when it
/// is done, its full brief and references, what was made for it, and how to read and tick it.
fn request_entry(project: &Project, rest: &str) -> Option<String> {
    let (task_id, n) = rest.split_once('/')?;
    let n: usize = n.parse().ok()?;
    let Ok(task) = crate::releases::load_task(project, task_id) else {
        return Some(format!(
            ": task `{task_id}` not found (deleted or not made yet)\n"
        ));
    };
    let Some(item) = n.checked_sub(1).and_then(|i| task.checklist.get(i)) else {
        return Some(format!(": item {n} of task `{task_id}` not found\n"));
    };
    let mut out = String::new();
    let tab = item
        .section
        .as_deref()
        .map(|s| format!(" ({s})"))
        .unwrap_or_default();
    let _ = writeln!(
        out,
        ": request `{task_id} {n}`{tab} of task \"{}\" `{}`: {}",
        task.title, task.path, item.text
    );
    if let Some(when) = item.done_when.as_deref().filter(|w| !w.is_empty()) {
        let _ = writeln!(out, "  done when: {when}");
    }
    if let Some(brief) = item.brief.as_deref() {
        let words = brief.split_whitespace().collect::<Vec<_>>().join(" ");
        let mut cut: String = words.chars().take(MAX_BRIEF).collect();
        if cut.len() < words.len() {
            cut.push('…');
        }
        let file = crate::releases::brief_path(Path::new(&task.path), n);
        let _ = writeln!(out, "  full request `{}`: {cut}", file.display());
    }
    if !item.references.is_empty() {
        let list: Vec<String> = item
            .references
            .iter()
            .map(|r| match r.note.as_deref() {
                Some(note) => format!("`{}` ({note})", r.at),
                None => format!("`{}`", r.at),
            })
            .collect();
        let _ = writeln!(out, "  references: {}", list.join(", "));
    }
    if item.done {
        let proof = item.evidence.as_deref().unwrap_or("no evidence");
        let _ = writeln!(out, "  done: {proof}");
    } else if !item.made.is_empty() {
        let made = &item.made;
        let wait = if item.approved {
            "approved"
        } else {
            "waiting for the user's approval"
        };
        let _ = writeln!(out, "  made so far: {} ({wait})", made.join(", "));
    }
    let _ = writeln!(
        out,
        "  all of it: `mosim task show {task_id} {n}`; when made: `mosim task tick {task_id} {n} --evidence \"<what you made>\"`"
    );
    Some(out)
}

/// The opening words of an item written as markdown (plans, art requests, docs, Direction).
fn excerpt(project: &Project, item: &Item) -> Option<String> {
    if !std::path::Path::new(&item.path)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("md"))
    {
        return None;
    }
    let text = std::fs::read_to_string(project.root().join(&item.path)).ok()?;
    let body = split_frontmatter(&text).1;
    let words: String = if item.kind == "request" {
        // Its whole checklist line.
        let at = usize::try_from(item.line?).ok()?.checked_sub(1)?;
        text.lines()
            .nth(at)?
            .trim()
            .trim_start_matches("- ")
            .to_owned()
    } else if item.kind == "feature" {
        // Its `### id · title` block, up to the next heading.
        let start = usize::try_from(item.line?).ok()?;
        text.lines()
            .skip(start)
            .take_while(|l| !l.starts_with('#'))
            .collect::<Vec<_>>()
            .join(" ")
    } else {
        body.lines()
            .filter(|l| !l.trim_start().starts_with('#'))
            .take(12)
            .collect::<Vec<_>>()
            .join(" ")
    };
    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.is_empty() {
        return None;
    }
    let mut cut: String = words.chars().take(MAX_EXCERPT).collect();
    if cut.len() < words.len() {
        cut.push('…');
    }
    Some(cut)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dragged_parts_outfits_and_files_say_where_they_are() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let hero = project.meta_dir().join("characters").join("hero");
        std::fs::create_dir_all(hero.join("parts")).unwrap();
        std::fs::write(hero.join("parts").join("head.png"), b"x").unwrap();
        std::fs::write(
            hero.join("body.json"),
            r#"{ "pieces": [ { "name": "head", "image": "parts/head.png", "joint": "neck" } ],
                 "outfits": [ { "name": "knight", "looks": { "head": "parts/knight/head.png" } } ] }"#,
        )
        .unwrap();

        assert_eq!(
            split("Head\tpart:hero/head"),
            (Some("Head"), "part:hero/head")
        );
        assert_eq!(split("part:hero/head"), (None, "part:hero/head"));
        let part = studio_entry(&project, "part:hero/head").unwrap();
        assert!(
            part.contains("`.mosim/characters/hero/body.json`"),
            "{part}"
        );
        assert!(part.contains("image `.mosim/characters/hero/parts/head.png`; on joint neck"));
        let outfit = studio_entry(&project, "outfit:hero/knight").unwrap();
        assert!(outfit.contains("head → `.mosim/characters/hero/parts/knight/head.png`"));
        assert!(
            studio_entry(&project, "part:hero/tail")
                .unwrap()
                .contains("not found")
        );

        let actions = project.root().join(".mosim/actions/player");
        std::fs::create_dir_all(&actions).unwrap();
        std::fs::write(
            actions.join("give-coins.action.ts"),
            "export const name = \"Give coins\";\nexport const inputs = { amount: { type: \"number\", default: 1000 } };\nexport function run() {}\n",
        )
        .unwrap();
        let action = studio_entry(&project, "action:give-coins").unwrap();
        assert!(
            action.contains("\"Give coins\"")
                && action.contains("`.mosim/actions/player/give-coins.action.ts`")
                && action.contains("runs inside the running game")
                && action.contains("amount (number, default 1000)"),
            "{action}"
        );

        let folder = studio_entry(&project, "file:.mosim/characters/hero").unwrap();
        assert!(folder.contains("— body.json, parts/ (1)"), "{folder}");
        let details = studio_details(&project, "character", "hero");
        assert!(details.contains("folder `.mosim/characters/hero/`"));
        assert!(studio_entry(&project, "character:hero").is_none());

        let node = studio_entry(&project, "node:scenes/forest.scene.json#/nodes/2").unwrap();
        assert!(
            node.contains("`.mosim/content/scenes/forest.scene.json` at `/nodes/2`"),
            "{node}"
        );
        let own = studio_entry(&project, "node:/src/ui/shop.screen.json#/root").unwrap();
        assert!(
            own.contains("`src/ui/shop.screen.json` at `/root`"),
            "{own}"
        );
        let code = studio_entry(&project, "node:src/Fx.ts:205").unwrap();
        assert!(code.contains("made by code at `src/Fx.ts:205`"), "{code}");
    }

    #[test]
    fn dragged_study_items_say_what_was_learned_and_where() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let game = project.meta_dir().join("reference").join("rocks");
        std::fs::create_dir_all(game.join("systems")).unwrap();
        std::fs::write(
            game.join("source.json"),
            r#"{ "name": "Rocks", "origin": "store" }"#,
        )
        .unwrap();
        std::fs::write(
            game.join("xray.json"),
            r#"{ "areas": { "economy": { "summary": "Stars earned, gems bought.",
                 "facts": [ { "text": "Cheapest hat 200 stars", "cite": "TbHat" }, "Gems cost money" ],
                 "missing": ["Top hat time"] } } }"#,
        )
        .unwrap();
        std::fs::write(
            game.join("routes.json"),
            r#"{ "systems": [ { "id": "shop", "name": "Shop", "how": "Hats for stars.", "tables": ["TbHat"] } ] }"#,
        )
        .unwrap();
        std::fs::write(game.join("systems").join("shop.md"), "# Shop").unwrap();

        let whole = studio_entry(&project, "study:rocks").unwrap();
        assert!(
            whole.contains("\"Rocks\"")
                && whole.contains("economy: Stars earned, gems bought.")
                && whole.contains("`.mosim/reference/rocks/xray.json`"),
            "{whole}"
        );
        let area = studio_entry(&project, "study:rocks/economy").unwrap();
        assert!(
            area.contains("- Cheapest hat 200 stars (TbHat)")
                && area.contains("- Gems cost money")
                && area.contains("not measured: Top hat time"),
            "{area}"
        );
        let system = studio_entry(&project, "study:rocks/system/shop").unwrap();
        assert!(
            system.contains("\"Shop\"")
                && system.contains("Hats for stars.")
                && system.contains("tables: TbHat")
                && system.contains("`.mosim/reference/rocks/systems/shop.md`"),
            "{system}"
        );
        assert!(
            studio_entry(&project, "study:gone")
                .unwrap()
                .contains("not found")
        );
    }
}
