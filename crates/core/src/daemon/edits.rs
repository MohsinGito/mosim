//! Live edits (plan doc 04, "Edit loop"; doc 05, "Save"). Scene view drags and inspector fields
//! arrive as JSON patches for one content file. The daemon holds the edited file in memory,
//! forwards the patch to the other running games, and writes the file 150 ms after the last
//! change. Undo and redo live here as a history of whole-file states, so an agent's edit (seen by
//! the watcher) can be undone the same way as a drag.
//!
//! Hand edits to game code (doc 25 Part B) share the same history as text steps, so Cmd+Z undoes
//! the last drag whether it rewrote `Level.ts` or `hero.actor.json`.
//!
//! Play's edits (Scene, Game, Scenarios) are drafts: the game shows them at once and they are
//! written as usual, but each file keeps the state it had at the last Save. Save forgets those
//! states; Reset puts them back (`drafts.rs`).

use mosim_engine::util::now_ms;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Mutex;

use mosim_project::{ContentPaths, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// Most undo steps kept.
const MAX_HISTORY: usize = 200;

/// What a code step sets on the running game when it is undone or redone: the property values
/// on every object made at `site`.
#[derive(Debug, Clone, PartialEq)]
pub struct LiveSet {
    pub site: String,
    pub before: serde_json::Map<String, Value>,
    pub after: serde_json::Map<String, Value>,
    /// Set when the values are a behavior's settings (`new Bob(…)` at `site`).
    pub behavior: Option<String>,
}

/// Values to set in running games when a code step is undone or redone.
#[derive(Debug, Clone, PartialEq)]
pub struct LiveValues {
    pub site: String,
    pub values: serde_json::Map<String, Value>,
    pub behavior: Option<String>,
}

#[derive(Debug, Clone)]
enum Body {
    /// A content file's JSON.
    Json { before: Value, after: Value },
    /// A game code file's text (path relative to the project root).
    Text {
        before: String,
        after: String,
        live: Option<LiveSet>,
    },
}

/// A file as an undo or redo step leaves it.
#[derive(Debug, Clone, PartialEq)]
pub enum Restored {
    /// A content file's JSON, now in memory and saved by the next flush.
    Json { file: String, value: Value },
    /// A code file to write now. `expect` is the text it must still have (else the step is
    /// refused: something else changed the file since).
    Code {
        file: String,
        text: String,
        expect: String,
        /// The site and values to set in running games.
        live: Option<LiveValues>,
    },
}

impl Restored {
    #[must_use]
    pub fn file(&self) -> &str {
        match self {
            Self::Json { file, .. } | Self::Code { file, .. } => file,
        }
    }
}

/// One undoable change to one file.
#[derive(Debug, Clone)]
struct Step {
    file: String,
    body: Body,
    label: String,
    /// `user` (a hand edit in Mosim), `agent` (a running session wrote the file) or `disk`
    /// (anything else: a text editor, git).
    source: &'static str,
    at: u64,
    /// Patches with the same group (one drag) extend one step.
    group: Option<String>,
}

#[derive(Debug, Default)]
struct FileDoc {
    value: Value,
    /// Changed in memory, not yet written.
    dirty: bool,
    /// The text Mosim last wrote, so the watcher can tell its own writes apart.
    written: Option<String>,
}

/// A file with unsaved Play edits: how it was at the last Save and how Mosim last left it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Draft {
    /// A content file (relative to the content folder).
    Json { before: Value, after: Value },
    /// A game code file (relative to the root).
    Text { before: String, after: String },
}

impl Draft {
    fn settle(&mut self, now: DraftNow) {
        match (self, now) {
            (Self::Json { after, .. }, DraftNow::Json(v)) => *after = v,
            (Self::Text { after, .. }, DraftNow::Text(t)) => *after = t,
            _ => {}
        }
    }

    fn unchanged(&self) -> bool {
        match self {
            Self::Json { before, after } => before == after,
            Self::Text { before, after } => before == after,
        }
    }
}

enum DraftNow {
    Json(Value),
    Text(String),
}

#[derive(Debug, Default)]
struct Inner {
    docs: HashMap<String, FileDoc>,
    /// Files with unsaved Play edits.
    drafts: BTreeMap<String, Draft>,
    /// Game code files Mosim follows (it edited them, or they hold hand-set values): their last
    /// known text, so an outside change becomes an undo step and Mosim's own writes are ignored.
    code: HashMap<String, String>,
    undo: Vec<Step>,
    redo: Vec<Step>,
    generation: u64,
    saved_at: Option<u64>,
    error: Option<String>,
}

/// One history entry, for the UI.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EditEntry {
    /// Content files: relative to the content folder (`ui/shop.layout.json`). Code files:
    /// relative to the project root (`src/scenes/Level.ts`).
    pub file: String,
    /// `content` or `code`.
    pub kind: String,
    pub label: String,
    /// `user` (a hand edit in Mosim), `agent` (a running session) or `disk` (another editor).
    pub source: String,
    #[ts(type = "number")]
    pub at: u64,
}

/// Topic `project/<id>/edits`: what is unsaved, when it last saved, and the history.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EditsState {
    /// Files changed in memory and not yet on disk.
    pub dirty: Vec<String>,
    #[ts(type = "number | null")]
    pub saved_at: Option<u64>,
    /// Newest last.
    pub undo: Vec<EditEntry>,
    /// Next redo first.
    pub redo: Vec<EditEntry>,
    pub error: Option<String>,
    /// Files with Play edits not saved yet (Save keeps them, Reset puts them back).
    pub unsaved: Vec<String>,
}

/// A file to write: path relative to the content folder and its text.
pub struct Pending {
    pub file: String,
    pub text: String,
}

/// The edit state of one project.
#[derive(Default)]
pub struct Edits {
    inner: Mutex<Inner>,
}

/// Content files Mosim edits: JSON under the content folder (not schemas), and the game's own
/// content files, named by their `/`-led path from the game's root (doc 30).
#[must_use]
pub fn is_editable(file: &str) -> bool {
    if let Some(rel) = file.strip_prefix('/') {
        return mosim_project::classify_owned(rel).is_some()
            && fsutil::join_inside(Path::new("/"), rel).is_ok();
    }
    let path = Path::new(file);
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("json"))
        && !file.to_ascii_lowercase().ends_with(".schema.json")
        && fsutil::join_inside(Path::new("/"), file).is_ok()
}

impl Edits {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().expect("edits lock poisoned")
    }

    /// Reads every JSON file in the content folder, so the first agent edit to any of them can
    /// be undone.
    pub fn prime(&self, paths: &ContentPaths) {
        let mut found = Vec::new();
        collect_json(&paths.content, &paths.content, &mut found, 0);
        let mut inner = self.lock();
        for (file, value) in found {
            if !inner.docs.contains_key(&file) {
                insert_doc(&mut inner, &file, value);
            }
        }
    }

    /// A counter bumped by every change, for the debounced save.
    #[must_use]
    pub fn generation(&self) -> u64 {
        self.lock().generation
    }

    /// The file's current JSON (in memory if edited, else from disk).
    pub fn current(&self, paths: &ContentPaths, file: &str) -> Result<Value, String> {
        let mut inner = self.lock();
        Ok(load(&mut inner, paths, file)?.value.clone())
    }

    /// Applies a patch in memory. Patches with the same `group` as the newest step extend it,
    /// so one drag is one undo.
    pub fn patch(
        &self,
        paths: &ContentPaths,
        file: &str,
        ops: &[Value],
        group: Option<&str>,
        label: &str,
    ) -> Result<Value, String> {
        let mut inner = self.lock();
        let doc = load(&mut inner, paths, file)?;
        let before = doc.value.clone();
        let after = apply_patch(&before, ops)?;
        if after == before {
            return Ok(after);
        }
        doc.value = after.clone();
        doc.dirty = true;
        inner.generation += 1;
        inner.redo.clear();
        let extend = group.is_some()
            && inner.undo.last().is_some_and(|s| {
                s.file == file && s.group.as_deref() == group && matches!(s.body, Body::Json { .. })
            });
        if extend {
            if let Some(step) = inner.undo.last_mut() {
                if let Body::Json { after: a, .. } = &mut step.body {
                    *a = after.clone();
                }
                step.at = now_ms();
            }
        } else {
            push(
                &mut inner.undo,
                Step {
                    file: file.to_owned(),
                    body: Body::Json {
                        before,
                        after: after.clone(),
                    },
                    label: label.to_owned(),
                    source: "user",
                    at: now_ms(),
                    group: group.map(str::to_owned),
                },
            );
        }
        Ok(after)
    }

    /// Records a hand edit Mosim wrote into a game code file (doc 25). Edits with the same
    /// `group` as the newest step (arrow-key nudges) extend it.
    pub fn record_code(
        &self,
        file: &str,
        before: String,
        after: String,
        label: &str,
        group: Option<&str>,
        live: Option<LiveSet>,
    ) {
        let mut inner = self.lock();
        inner.generation += 1;
        inner.redo.clear();
        inner.code.insert(file.to_owned(), after.clone());
        if let Some(step) = inner
            .undo
            .last_mut()
            .filter(|s| group.is_some() && s.file == file && s.group.as_deref() == group)
        {
            if let Body::Text {
                after: a, live: l, ..
            } = &mut step.body
            {
                *a = after;
                match (l, live) {
                    (Some(old), Some(new))
                        if old.site == new.site && old.behavior == new.behavior =>
                    {
                        for (k, v) in new.before {
                            old.before.entry(k).or_insert(v);
                        }
                        old.after.extend(new.after);
                    }
                    (l, new) => *l = new,
                }
                step.at = now_ms();
                return;
            }
        }
        push(
            &mut inner.undo,
            Step {
                file: file.to_owned(),
                body: Body::Text {
                    before,
                    after,
                    live,
                },
                label: label.to_owned(),
                source: "user",
                at: now_ms(),
                group: group.map(str::to_owned),
            },
        );
    }

    /// Notes a Play edit to a content file: `before` is kept from the first edit since Save.
    pub fn draft_json(&self, file: &str, before: Value, after: Value) {
        self.draft(
            file,
            Draft::Json {
                before,
                after: after.clone(),
            },
            DraftNow::Json(after),
        );
    }

    /// Notes a Play edit to a code file (see [`Edits::draft_json`]).
    pub fn draft_code(&self, file: &str, before: String, after: String) {
        self.draft(
            file,
            Draft::Text {
                before,
                after: after.clone(),
            },
            DraftNow::Text(after),
        );
    }

    fn draft(&self, file: &str, first: Draft, now: DraftNow) {
        let mut inner = self.lock();
        let d = inner.drafts.entry(file.to_owned()).or_insert(first);
        d.settle(now);
        if d.unchanged() {
            inner.drafts.remove(file);
        }
    }

    /// Save: the unsaved edits are kept as they are.
    pub fn keep_drafts(&self) {
        self.lock().drafts.clear();
    }

    /// Reset: the unsaved files, each with the state it had at the last Save. They are forgotten.
    #[must_use]
    pub fn take_drafts(&self) -> BTreeMap<String, Draft> {
        std::mem::take(&mut self.lock().drafts)
    }

    /// The unsaved files, to remember across restarts.
    #[must_use]
    pub fn drafts(&self) -> BTreeMap<String, Draft> {
        self.lock().drafts.clone()
    }

    /// Unsaved files remembered from before a restart.
    pub fn restore_drafts(&self, drafts: BTreeMap<String, Draft>) {
        self.lock().drafts = drafts;
    }

    /// Starts following a code file (it holds hand-set values) from its current text, so the
    /// next outside change to it can be undone. Does nothing when it is followed already.
    pub fn follow_code(&self, file: &str, text: &str) {
        self.lock()
            .code
            .entry(file.to_owned())
            .or_insert_with(|| text.to_owned());
    }

    /// Whether `text` is what Mosim itself last wrote to this file (content, relative to the
    /// content folder, or code, relative to the root): its own write, not an outside change.
    #[must_use]
    pub fn is_own(&self, file: &str, text: &str) -> bool {
        let inner = self.lock();
        inner
            .docs
            .get(file)
            .is_some_and(|d| d.written.as_deref() == Some(text))
            || inner.code.get(file).is_some_and(|t| t == text)
    }

    /// Whether a content file has edits in memory not yet written.
    #[must_use]
    /// Files changed in memory and not yet written, with their current value.
    pub fn unsaved(&self) -> Vec<(String, Value)> {
        self.lock()
            .docs
            .iter()
            .filter(|(_, d)| d.dirty)
            .map(|(f, d)| (f.clone(), d.value.clone()))
            .collect()
    }

    pub fn is_dirty(&self, file: &str) -> bool {
        self.lock().docs.get(file).is_some_and(|d| d.dirty)
    }

    /// A followed code file changed on disk. Mosim's own writes are ignored; anything else (an
    /// agent, an editor) becomes an undo step, so the hand edit it replaced stays in the
    /// history. Returns whether the history changed.
    pub fn observe_code(&self, file: &str, text: Option<&str>, source: &'static str) -> bool {
        let mut inner = self.lock();
        let Some(text) = text else {
            inner.code.remove(file);
            return false;
        };
        let Some(before) = inner.code.get(file).cloned() else {
            return false;
        };
        if before == text {
            return false;
        }
        inner.code.insert(file.to_owned(), text.to_owned());
        inner.generation += 1;
        inner.redo.clear();
        push(
            &mut inner.undo,
            Step {
                file: file.to_owned(),
                body: Body::Text {
                    before,
                    after: text.to_owned(),
                    live: None,
                },
                label: outside_label(source).to_owned(),
                source,
                at: now_ms(),
                group: None,
            },
        );
        true
    }

    /// Steps back once. A code step is handed to `write` first (it writes the file); if that
    /// fails, the step stays where it was.
    ///
    /// # Errors
    /// `write` refused a code step.
    pub fn undo(
        &self,
        write: impl FnOnce(&Restored) -> Result<(), String>,
    ) -> Result<Option<Restored>, String> {
        self.step(true, write)
    }

    /// Re-applies the last undone step (see [`Edits::undo`]).
    ///
    /// # Errors
    /// `write` refused a code step.
    pub fn redo(
        &self,
        write: impl FnOnce(&Restored) -> Result<(), String>,
    ) -> Result<Option<Restored>, String> {
        self.step(false, write)
    }

    /// Whether the next undo (`back`) or redo step belongs with the one just taken: it has the
    /// same group but another file (one gesture that wrote two files, like "Make it a config"
    /// writing the code and the config).
    #[must_use]
    pub fn linked_next(&self, back: bool, group: Option<&str>, file: &str) -> bool {
        let inner = self.lock();
        let list = if back { &inner.undo } else { &inner.redo };
        group.is_some()
            && list
                .last()
                .is_some_and(|s| s.group.as_deref() == group && s.file != file)
    }

    /// The group and file of the next undo (`back`) or redo step.
    #[must_use]
    pub fn next_step(&self, back: bool) -> Option<(Option<String>, String)> {
        let inner = self.lock();
        let list = if back { &inner.undo } else { &inner.redo };
        list.last().map(|s| (s.group.clone(), s.file.clone()))
    }

    fn step(
        &self,
        back: bool,
        write: impl FnOnce(&Restored) -> Result<(), String>,
    ) -> Result<Option<Restored>, String> {
        let mut inner = self.lock();
        let Some(step) = (if back { &inner.undo } else { &inner.redo })
            .last()
            .cloned()
        else {
            return Ok(None);
        };
        let restored = match &step.body {
            Body::Json { before, after } => Restored::Json {
                file: step.file.clone(),
                value: if back { before } else { after }.clone(),
            },
            Body::Text {
                before,
                after,
                live,
            } => Restored::Code {
                file: step.file.clone(),
                text: if back { before } else { after }.clone(),
                expect: if back { after } else { before }.clone(),
                live: live.as_ref().map(|l| LiveValues {
                    site: l.site.clone(),
                    values: if back { &l.before } else { &l.after }.clone(),
                    behavior: l.behavior.clone(),
                }),
            },
        };
        if matches!(restored, Restored::Code { .. }) {
            write(&restored)?;
        }
        match &restored {
            Restored::Json { file, value } => set(&mut inner, file, value.clone()),
            Restored::Code { file, text, .. } => {
                inner.code.insert(file.clone(), text.clone());
            }
        }
        // An undo or redo of a Play edit moves its draft with it.
        let file = restored.file().to_owned();
        if let Some(d) = inner.drafts.get_mut(&file) {
            d.settle(match &restored {
                Restored::Json { value, .. } => DraftNow::Json(value.clone()),
                Restored::Code { text, .. } => DraftNow::Text(text.clone()),
            });
            if d.unchanged() {
                inner.drafts.remove(&file);
            }
        }
        if back {
            inner.undo.pop();
            inner.redo.push(step);
        } else {
            inner.redo.pop();
            inner.undo.push(step);
        }
        inner.generation += 1;
        Ok(Some(restored))
    }

    /// Takes the dirty files to write, formatted, and remembers their text.
    pub fn take_dirty(&self) -> Vec<Pending> {
        let mut inner = self.lock();
        let mut out = Vec::new();
        for (file, doc) in &mut inner.docs {
            if !doc.dirty {
                continue;
            }
            let text = fsutil::format_json(&doc.value);
            doc.dirty = false;
            doc.written = Some(text.clone());
            out.push(Pending {
                file: file.clone(),
                text,
            });
        }
        out.sort_by(|a, b| a.file.cmp(&b.file));
        out
    }

    /// Shows a problem with the last edit (a drag that only partly stuck), or clears it.
    pub fn set_error(&self, error: Option<String>) {
        self.lock().error = error;
    }

    /// Records how the last save went.
    pub fn saved(&self, error: Option<String>) {
        let mut inner = self.lock();
        if error.is_none() {
            inner.saved_at = Some(now_ms());
        }
        inner.error = error;
    }

    /// A content file changed on disk. Mosim's own writes are ignored; anything else (an agent,
    /// a text editor) becomes an undo step. Returns whether the history changed.
    pub fn observe_disk(&self, file: &str, text: Option<&str>, source: &'static str) -> bool {
        let mut inner = self.lock();
        let Some(text) = text else {
            inner.docs.remove(file);
            return false;
        };
        if inner
            .docs
            .get(file)
            .is_some_and(|d| d.written.as_deref() == Some(text))
        {
            return false;
        }
        let Ok(after) = serde_json::from_str::<Value>(text) else {
            return false; // invalid JSON is the schema check's job
        };
        let doc = inner.docs.entry(file.to_owned()).or_default();
        if doc.dirty {
            // Unsaved Mosim edits win; the next save overwrites the outside change.
            return false;
        }
        let before = std::mem::replace(&mut doc.value, after.clone());
        doc.written = None;
        if before == after || before.is_null() {
            return false;
        }
        inner.generation += 1;
        inner.redo.clear();
        push(
            &mut inner.undo,
            Step {
                file: file.to_owned(),
                body: Body::Json { before, after },
                label: outside_label(source).to_owned(),
                source,
                at: now_ms(),
                group: None,
            },
        );
        true
    }

    #[must_use]
    pub fn state(&self) -> EditsState {
        let inner = self.lock();
        let entry = |s: &Step| EditEntry {
            file: s.file.clone(),
            kind: match s.body {
                Body::Json { .. } => "content",
                Body::Text { .. } => "code",
            }
            .to_owned(),
            label: s.label.clone(),
            source: s.source.to_owned(),
            at: s.at,
        };
        let mut dirty: Vec<String> = inner
            .docs
            .iter()
            .filter(|(_, d)| d.dirty)
            .map(|(f, _)| f.clone())
            .collect();
        dirty.sort();
        EditsState {
            dirty,
            saved_at: inner.saved_at,
            undo: inner.undo.iter().rev().take(50).rev().map(entry).collect(),
            redo: inner.redo.iter().rev().take(50).map(entry).collect(),
            error: inner.error.clone(),
            unsaved: inner.drafts.keys().cloned().collect(),
        }
    }
}

fn outside_label(source: &str) -> &'static str {
    if source == "agent" {
        "Changed by the agent"
    } else {
        "Changed outside Mosim"
    }
}

fn push(list: &mut Vec<Step>, step: Step) {
    list.push(step);
    if list.len() > MAX_HISTORY {
        list.remove(0);
    }
}

fn set(inner: &mut Inner, file: &str, value: Value) {
    let doc = inner.docs.entry(file.to_owned()).or_default();
    doc.value = value;
    doc.dirty = true;
    inner.generation += 1;
}

fn load<'a>(
    inner: &'a mut Inner,
    paths: &ContentPaths,
    file: &str,
) -> Result<&'a mut FileDoc, String> {
    if !is_editable(file) {
        return Err(format!("{file} is not an editable content file"));
    }
    if !inner.docs.contains_key(file) {
        let path = paths.file(file).map_err(|e| e.to_string())?;
        // A content file that doesn't exist yet starts empty, so the first patch creates it
        // (a new feel file, the first audio event).
        let value: Value = if !path.exists() && mosim_project::classify_file(file).is_some() {
            Value::Object(serde_json::Map::new())
        } else {
            fsutil::read_json(&path).map_err(|e| e.to_string())?
        };
        insert_doc(inner, file, value);
    }
    Ok(inner.docs.get_mut(file).expect("inserted above"))
}

/// Keeps a file just read, as it is on disk (not edited yet).
fn insert_doc(inner: &mut Inner, file: &str, value: Value) {
    inner.docs.insert(
        file.to_owned(),
        FileDoc {
            value,
            ..FileDoc::default()
        },
    );
}

fn collect_json(root: &Path, dir: &Path, out: &mut Vec<(String, Value)>, depth: usize) {
    if depth > 6 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_json(root, &path, out, depth + 1);
            continue;
        }
        let Some(rel) = fsutil::relative_slash(root, &path) else {
            continue;
        };
        if is_editable(&rel) {
            if let Ok(value) = fsutil::read_json::<Value>(&path) {
                out.push((rel, value));
            }
        }
    }
}

// --- JSON Patch (RFC 6902), the same ops the runtime applies -----------------------------------

fn parse_pointer(pointer: &str) -> Result<Vec<String>, String> {
    if pointer.is_empty() {
        return Ok(Vec::new());
    }
    let rest = pointer
        .strip_prefix('/')
        .ok_or_else(|| format!("bad JSON pointer {pointer:?}"))?;
    Ok(rest
        .split('/')
        .map(|p| p.replace("~1", "/").replace("~0", "~"))
        .collect())
}

fn get_mut<'a>(doc: &'a mut Value, keys: &[String]) -> Option<&'a mut Value> {
    keys.iter().try_fold(doc, |v, k| match v {
        Value::Array(a) => k.parse::<usize>().ok().and_then(|i| a.get_mut(i)),
        Value::Object(o) => o.get_mut(k),
        _ => None,
    })
}

fn split_last(keys: &[String], path: &str) -> Result<(Vec<String>, String), String> {
    let (last, parent) = keys
        .split_last()
        .ok_or_else(|| format!("{path}: the root can't be the target"))?;
    Ok((parent.to_vec(), last.clone()))
}

fn put(
    doc: &mut Value,
    keys: &[String],
    path: &str,
    value: Value,
    insert: bool,
) -> Result<(), String> {
    if keys.is_empty() {
        *doc = value;
        return Ok(());
    }
    let (parent, key) = split_last(keys, path)?;
    match get_mut(doc, &parent) {
        Some(Value::Array(a)) => {
            let i = if key == "-" {
                a.len()
            } else {
                key.parse::<usize>()
                    .map_err(|_| format!("bad index {key}"))?
            };
            if i > a.len() || (!insert && i >= a.len()) {
                return Err(format!("{path}: index out of range"));
            }
            if insert {
                a.insert(i, value);
            } else {
                a[i] = value;
            }
            Ok(())
        }
        Some(Value::Object(o)) => {
            if !insert && !o.contains_key(&key) {
                return Err(format!("nothing at {path}"));
            }
            o.insert(key, value);
            Ok(())
        }
        _ => Err(format!("no parent for {path}")),
    }
}

fn remove(doc: &mut Value, keys: &[String], path: &str) -> Result<Value, String> {
    let (parent, key) = split_last(keys, path)?;
    match get_mut(doc, &parent) {
        Some(Value::Array(a)) => {
            let i = key
                .parse::<usize>()
                .map_err(|_| format!("bad index {key}"))?;
            if i >= a.len() {
                return Err(format!("nothing at {path}"));
            }
            Ok(a.remove(i))
        }
        Some(Value::Object(o)) => o
            .shift_remove(&key)
            .ok_or_else(|| format!("nothing at {path}")),
        _ => Err(format!("no parent for {path}")),
    }
}

/// Applies RFC 6902 ops to a copy of `doc`. On any bad op, nothing changes.
pub fn apply_patch(doc: &Value, ops: &[Value]) -> Result<Value, String> {
    let mut out = doc.clone();
    for op in ops {
        let kind = op.get("op").and_then(Value::as_str).unwrap_or_default();
        let path = op
            .get("path")
            .and_then(Value::as_str)
            .ok_or("a patch op needs a \"path\"")?;
        let keys = parse_pointer(path)?;
        let value = || {
            op.get("value")
                .cloned()
                .ok_or(format!("{kind} needs a \"value\""))
        };
        let from = || -> Result<(String, Vec<String>), String> {
            let f = op
                .get("from")
                .and_then(Value::as_str)
                .ok_or(format!("{kind} needs a \"from\""))?;
            Ok((f.to_owned(), parse_pointer(f)?))
        };
        match kind {
            "add" => put(&mut out, &keys, path, value()?, true)?,
            "replace" => {
                if !keys.is_empty() && get_mut(&mut out, &keys).is_none() {
                    return Err(format!("nothing at {path}"));
                }
                put(&mut out, &keys, path, value()?, false)?;
            }
            "remove" => {
                remove(&mut out, &keys, path)?;
            }
            "move" => {
                let (f, fk) = from()?;
                let v = remove(&mut out, &fk, &f)?;
                put(&mut out, &keys, path, v, true)?;
            }
            "copy" => {
                let (f, fk) = from()?;
                let v = get_mut(&mut out, &fk)
                    .cloned()
                    .ok_or(format!("nothing at {f}"))?;
                put(&mut out, &keys, path, v, true)?;
            }
            "test" => {
                if get_mut(&mut out, &keys).map(|v| &*v) != Some(&value()?) {
                    return Err(format!("test failed at {path}"));
                }
            }
            other => return Err(format!("unknown patch op {other:?}")),
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn json_step(r: Result<Option<Restored>, String>) -> Option<(String, Value)> {
        match r.unwrap()? {
            Restored::Json { file, value } => Some((file, value)),
            Restored::Code { .. } => panic!("a code step"),
        }
    }

    fn undo(e: &Edits) -> Option<(String, Value)> {
        json_step(e.undo(|_| Ok(())))
    }

    fn redo(e: &Edits) -> Option<(String, Value)> {
        json_step(e.redo(|_| Ok(())))
    }

    #[test]
    fn applies_patches() {
        let doc = json!({ "root": { "children": [{ "name": "a" }], "rect": { "size": [1, 2] } } });
        let out = apply_patch(
            &doc,
            &[
                json!({ "op": "add", "path": "/root/rect/offset", "value": [3, 4] }),
                json!({ "op": "replace", "path": "/root/rect/size/0", "value": 9 }),
                json!({ "op": "add", "path": "/root/children/-", "value": { "name": "b" } }),
                json!({ "op": "remove", "path": "/root/children/0" }),
            ],
        )
        .unwrap();
        assert_eq!(out["root"]["rect"]["offset"], json!([3, 4]));
        assert_eq!(out["root"]["rect"]["size"], json!([9, 2]));
        assert_eq!(out["root"]["children"], json!([{ "name": "b" }]));
        assert!(
            apply_patch(
                &doc,
                &[json!({ "op": "replace", "path": "/nope", "value": 1 })]
            )
            .is_err()
        );
        assert!(
            apply_patch(
                &doc,
                &[json!({ "op": "remove", "path": "/root/children/5" })]
            )
            .is_err()
        );
    }

    #[test]
    fn groups_undo_and_tracks_disk() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("ui")).unwrap();
        std::fs::write(dir.path().join("ui/a.layout.json"), r#"{ "x": 0 }"#).unwrap();
        let edits = Edits::default();
        let paths = ContentPaths {
            root: dir.path().to_owned(),
            content: dir.path().to_owned(),
        };
        edits.prime(&paths);
        let file = "ui/a.layout.json";
        for x in 1..=3 {
            let op = json!({ "op": "replace", "path": "/x", "value": x });
            edits
                .patch(&paths, file, &[op], Some("drag-1"), "Move")
                .unwrap();
        }
        let op = json!({ "op": "replace", "path": "/x", "value": 10 });
        edits.patch(&paths, file, &[op], None, "Field").unwrap();
        assert_eq!(edits.state().undo.len(), 2);
        assert_eq!(edits.state().dirty, vec![file.to_owned()]);

        let written = edits.take_dirty();
        assert_eq!(written[0].text, "{\n  \"x\": 10\n}\n");
        assert_eq!(edits.state().dirty, Vec::<String>::new());
        // Its own write is not a new step.
        assert!(!edits.observe_disk(file, Some(&written[0].text), "disk"));

        assert_eq!(undo(&edits), Some((file.to_owned(), json!({ "x": 3 }))));
        assert_eq!(undo(&edits), Some((file.to_owned(), json!({ "x": 0 }))));
        assert_eq!(undo(&edits), None);
        assert_eq!(redo(&edits), Some((file.to_owned(), json!({ "x": 3 }))));
        let _ = edits.take_dirty();

        // An agent rewrites the file: undoable, and it clears redo.
        assert!(edits.observe_disk(file, Some(r#"{ "x": 42 }"#), "agent"));
        assert_eq!(edits.state().redo, Vec::<EditEntry>::new());
        assert_eq!(undo(&edits), Some((file.to_owned(), json!({ "x": 3 }))));

        assert!(
            edits
                .patch(&paths, "../etc/passwd.json", &[], None, "x")
                .is_err()
        );
        assert!(!is_editable("ops/events.schema.json"));

        // A content file that doesn't exist yet is created by its first patch.
        let new = "feel/pop.feel.json";
        let op = json!({ "op": "add", "path": "/id", "value": "pop" });
        assert_eq!(
            edits.patch(&paths, new, &[op], None, "New").unwrap(),
            json!({ "id": "pop" })
        );
        // Other missing JSON is still an error.
        assert!(edits.patch(&paths, "notes/x.json", &[], None, "x").is_err());
    }
}
