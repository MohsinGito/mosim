//! Hand edits to game code (plan doc 25 Part B). The game reports where each object was made
//! (`src/scenes/Level.ts:2:14`); `code.site` tells the inspector how each property is written
//! there (literal, constant, computed) and `code.edit` rewrites only the literals. A write the
//! running game already shows is noted in `.mosim/local/live-writes.json`, so the Vite plugin
//! doesn't reload the page for it. Writes join the edit history (`edits.rs`) as text steps.
//!
//! Behaviors (doc 25 C3): `code.behavior` reads a `new Bob(dino, { … })` call and Bob's
//! `static settings`; `code.edit` with `behavior` writes its settings, checked against them.
//! `code.rewrite` is "Make it a number" and "Make it a config" (0 tokens, one undo step).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use mosim_index::Lang;
use mosim_index::sites::{self, BehaviorDef, CodeMap, Kind, SiteInfo};
use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use ts_rs::TS;

use super::edits::{LiveSet, Restored};
use super::hand::split_site;
use super::handlers::blocking;
use super::{Daemon, ProjectHandle, RpcResult, rpc_error};
use crate::api::RpcErrorCode;

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    rpc_error(RpcErrorCode::Invalid, msg)
}

/// The file Mosim notes its live-applied code writes in (read by the Vite plugin).
pub const LIVE_WRITES: &str = "live-writes.json";

/// `code.site`: how each property is written at a site.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CodeSiteParams {
    pub project: String,
    /// `src/scenes/Level.ts:2:14`, as the game reports it.
    pub site: String,
    /// Property name → the property table's code mapping.
    pub props: BTreeMap<String, CodeMap>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CodeSiteResult {
    /// The file relative to the project root, when found.
    pub file: Option<String>,
    pub info: Option<SiteInfo>,
    /// Why there is no site (file not found, call not there any more).
    pub error: Option<String>,
}

/// One property to write.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CodeChange {
    pub prop: String,
    /// The value the game showed before (restored on undo).
    #[ts(type = "unknown")]
    pub before: Value,
    #[ts(type = "unknown")]
    pub after: Value,
    pub code: CodeMap,
}

/// `code.edit`: write property values into the code at a site.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct CodeEditParams {
    #[ts(optional = false)]
    pub project: String,
    #[ts(optional = false)]
    pub site: String,
    #[ts(optional = false)]
    pub changes: Vec<CodeChange>,
    /// The object edited (a refused change is put back on it alone).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The behavior class when the site is `new <class>(…)` and the changes are its settings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub behavior: Option<String>,
    /// Edits with the same group make one undo step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// A Play edit: unsaved until the user saves (Reset puts it back).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CodeRefusal {
    pub prop: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CodeEditResult {
    pub file: String,
    pub written: Vec<String>,
    pub refused: Vec<CodeRefusal>,
}

/// `code.behavior`: a behavior attached at a site and its settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CodeBehaviorParams {
    pub project: String,
    /// Where `new <class>(…)` is, as the game reports it.
    pub site: String,
    pub class: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CodeBehaviorResult {
    /// The file of the call.
    pub file: Option<String>,
    /// The class's settings, read from its `static settings`.
    pub def: Option<BehaviorDef>,
    /// The file the class is in.
    pub def_file: Option<String>,
    /// How each setting is written at the call.
    pub info: Option<SiteInfo>,
    pub error: Option<String>,
}

/// `code.rewrite`: "Make it a number" or "Make it a config".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct CodeRewriteParams {
    #[ts(optional = false)]
    pub project: String,
    #[ts(optional = false)]
    pub site: String,
    #[ts(optional = false)]
    pub prop: String,
    #[ts(optional = false)]
    pub code: CodeMap,
    /// The value the game shows now: the literal written, or the knob's value.
    #[ts(optional = false, type = "unknown")]
    pub value: Value,
    /// Set for "Make it a config": the config id (`level`) and the knob's dotted path
    /// (`dino.x`) in its `values`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub behavior: Option<String>,
    /// A Play edit: unsaved until the user saves (Reset puts it back).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CodeRewriteResult {
    pub file: String,
    /// The expression before and after.
    pub was: String,
    pub wrote: String,
    /// The config file the knob went into (content-relative), for "Make it a config".
    pub config: Option<String>,
}

/// `trace.measure`: the trace report of the running game, saved for `task` when given.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct TraceMeasureParams {
    #[ts(optional = false)]
    pub project: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
}

/// The code file a game path names: under the project root, or under one of its folders when
/// the dev server runs from a subfolder (`client/`).
fn code_file(root: &Path, path: &str) -> Option<(PathBuf, String)> {
    Lang::from_path(path)?;
    let mut bases = vec![PathBuf::new()];
    if let Ok(entries) = std::fs::read_dir(root) {
        let mut dirs: Vec<PathBuf> = entries
            .flatten()
            .filter(|e| e.path().is_dir())
            .map(|e| PathBuf::from(e.file_name()))
            .filter(|d| {
                let name = d.to_string_lossy();
                !name.starts_with('.') && name != "node_modules"
            })
            .collect();
        dirs.sort();
        bases.extend(dirs);
    }
    for base in bases {
        let rel = base.join(path);
        let rel = rel.to_string_lossy().replace('\\', "/");
        let Ok(abs) = fsutil::join_inside(root, &rel) else {
            continue;
        };
        if abs.is_file() {
            return Some((abs, rel));
        }
    }
    None
}

fn sha256(text: &str) -> String {
    use std::fmt::Write as _;
    Sha256::digest(text.as_bytes())
        .iter()
        .fold(String::new(), |mut out, b| {
            let _ = write!(out, "{b:02x}");
            out
        })
}

/// Notes that `rel` will hold `text` and the running games already show it.
fn note_live(local: &Path, rel: &str, text: &str) {
    let path = local.join(LIVE_WRITES);
    let mut notes: Map<String, Value> = fsutil::read_json(&path).unwrap_or_default();
    notes.insert(rel.to_owned(), Value::String(sha256(text)));
    if let Err(err) =
        fsutil::write_atomic(&path, fsutil::format_json(&Value::Object(notes)).as_bytes())
    {
        tracing::warn!(%err, "noting a live code write");
    }
}

/// Writes a code file Mosim edited: the note first, so the Vite plugin sees it with the change.
fn write_code(local: &Path, abs: &Path, rel: &str, text: &str, live: bool) -> Result<(), String> {
    if live {
        note_live(local, rel, text);
    }
    fsutil::write_atomic(abs, text.as_bytes()).map_err(|e| e.to_string())
}

/// What a `code.edit` did, plus what to tell the running games.
struct Applied {
    result: CodeEditResult,
    /// Written values for every object at the site.
    written: Map<String, Value>,
    /// Refused values to put back on the edited object.
    put_back: Map<String, Value>,
    /// The hand-set values this edit noted (for a running session's notice).
    noted: Vec<super::hand::HandEdit>,
}

/// A behavior edit's changes checked against the class's `static settings`: the refused ones
/// with why, and whether every setting applies `now` (else the page reloads for it).
fn check_settings(
    handle: &ProjectHandle,
    params: &CodeEditParams,
) -> (Vec<(String, String)>, bool) {
    let mut checked = Vec::new();
    let mut live_now = true;
    if let Some(class) = &params.behavior {
        let def = find_behavior(handle, class).map(|(_, d)| d);
        for c in &params.changes {
            let setting = def
                .as_ref()
                .and_then(|d| d.settings.iter().find(|s| s.name == c.prop));
            match setting {
                Some(s) => {
                    if let Some(why) = s.reject(&c.after) {
                        checked.push((c.prop.clone(), why));
                    }
                    live_now &= s.applies == "now";
                }
                None if def.is_some() => {
                    checked.push((c.prop.clone(), format!("{class} has no setting {}", c.prop)));
                }
                None => {}
            }
        }
    }
    (checked, live_now)
}

fn apply(handle: &ProjectHandle, params: &CodeEditParams) -> RpcResult<Applied> {
    let (path, line, col) =
        split_site(&params.site).ok_or_else(|| invalid(format!("bad site {:?}", params.site)))?;
    let root = handle.root();
    let (abs, rel) = code_file(&root, path)
        .ok_or_else(|| invalid(format!("{path} isn't a code file in this project")))?;
    let lang = Lang::from_path(&rel).ok_or_else(|| invalid(format!("{rel} isn't code")))?;
    let before = std::fs::read_to_string(&abs).map_err(|e| invalid(format!("{rel}: {e}")))?;
    let kind = params
        .behavior
        .as_deref()
        .map_or(Kind::Object, Kind::Behavior);
    // A behavior's settings are checked against its `static settings` first.
    let (checked, live_now) = check_settings(handle, params);
    let changes: Vec<sites::Change> = params
        .changes
        .iter()
        .filter(|c| !checked.iter().any(|(p, _)| p == &c.prop))
        .map(|c| sites::Change {
            prop: c.prop.clone(),
            code: c.code.clone(),
            value: c.after.clone(),
        })
        .collect();
    let mut out = sites::edit_kind(lang, &before, line, col, &changes, kind).map_err(invalid)?;
    out.refused.extend(checked);
    let mut written = Map::new();
    let mut was = Map::new();
    for prop in &out.written {
        if let Some(c) = params.changes.iter().find(|c| &c.prop == prop) {
            written.insert(prop.clone(), c.after.clone());
            was.insert(prop.clone(), c.before.clone());
        }
    }
    let mut put_back = Map::new();
    for (prop, _) in &out.refused {
        if let Some(c) = params.changes.iter().find(|c| &c.prop == prop) {
            put_back.insert(prop.clone(), c.before.clone());
        }
    }
    let mut noted = Vec::new();
    if out.text != before {
        let local = handle.project().local_dir();
        // A setting that doesn't apply `now` reloads the page (Vite's own update).
        write_code(&local, &abs, &rel, &out.text, live_now).map_err(invalid)?;
        // Remembered in `.mosim/hand-edits.json` (doc 25 Part D).
        if let Some(info) = sites::describe_kind(lang, &out.text, line, col, &BTreeMap::new(), kind)
        {
            let values: Vec<_> = params
                .changes
                .iter()
                .filter(|c| out.written.contains(&c.prop))
                .map(|c| {
                    (
                        c.prop.clone(),
                        c.code.clone(),
                        c.before.clone(),
                        c.after.clone(),
                    )
                })
                .collect();
            noted = super::hand::note_code(&root, &rel, &params.site, &info.site, &values);
        }
        if params.draft == Some(true) {
            handle
                .edits
                .draft_code(&rel, before.clone(), out.text.clone());
        }
        handle.edits.record_code(
            &rel,
            before,
            out.text,
            params.label.as_deref().unwrap_or("Edit code"),
            params.group.as_deref(),
            Some(LiveSet {
                site: params.site.clone(),
                before: was,
                after: written.clone(),
                behavior: params.behavior.clone(),
            }),
        );
    }
    Ok(Applied {
        result: CodeEditResult {
            file: rel,
            written: out.written,
            refused: out
                .refused
                .into_iter()
                .map(|(prop, reason)| CodeRefusal { prop, reason })
                .collect(),
        },
        written,
        put_back,
        noted,
    })
}

/// Writes one value back at a hand-set site (the user's "Keep mine"): found again in the
/// current text, written as a normal (undoable) code step. The page reloads for it, since the
/// running game shows the agent's value.
///
/// # Errors
/// The file or the site is gone, or the value isn't a literal there any more.
pub(super) fn write_back(
    handle: &ProjectHandle,
    entry: &super::hand::HandEdit,
) -> Result<(), String> {
    let (Some(site), Some(call), Some(prop), Some(code)) =
        (&entry.site, &entry.call, &entry.prop, &entry.code)
    else {
        return Err("not a code value".to_owned());
    };
    let (_, line, col) = split_site(site).ok_or("bad site")?;
    let root = handle.root();
    let abs = fsutil::join_inside(&root, &entry.file).map_err(|e| e.to_string())?;
    let lang = Lang::from_path(&entry.file).ok_or("not code")?;
    let before = std::fs::read_to_string(&abs).map_err(|e| format!("{}: {e}", entry.file))?;
    let (line, col) = sites::locate(lang, &before, line, col, call)
        .ok_or_else(|| format!("{} isn't in {} any more", entry.what(), entry.file))?;
    let change = sites::Change {
        prop: prop.clone(),
        code: code.clone(),
        value: entry.value.clone(),
    };
    let out = sites::edit_kind(lang, &before, line, col, &[change], Kind::of(call))?;
    if let Some((_, why)) = out.refused.first() {
        return Err(why.clone());
    }
    if out.text != before {
        write_code(
            &handle.project().local_dir(),
            &abs,
            &entry.file,
            &out.text,
            false,
        )?;
        handle
            .edits
            .record_code(&entry.file, before, out.text, "Keep my value", None, None);
    }
    Ok(())
}

/// An undo or redo of a code step: the file must still hold what the step left (else something
/// else changed it since and the step is refused), then it is written and noted as live.
pub(super) fn restore(handle: &ProjectHandle, restored: &Restored) -> Result<(), String> {
    let Restored::Code {
        file, text, expect, ..
    } = restored
    else {
        return Ok(());
    };
    let root = handle.root();
    let abs = fsutil::join_inside(&root, file).map_err(|e| e.to_string())?;
    let now = std::fs::read_to_string(&abs).map_err(|e| format!("{file}: {e}"))?;
    if &now != expect {
        return Err(format!("{file} changed since; undo it there"));
    }
    write_code(&handle.project().local_dir(), &abs, file, text, true)
}

/// The behavior class named `class` and the file it is in.
fn find_behavior(handle: &ProjectHandle, class: &str) -> Option<(String, BehaviorDef)> {
    let index = handle.index.lock().expect("index lock poisoned");
    index
        .behaviors()
        .ok()?
        .into_iter()
        .find(|(_, d)| d.class == class)
}

fn describe_behavior(handle: &ProjectHandle, params: &CodeBehaviorParams) -> CodeBehaviorResult {
    let found = find_behavior(handle, &params.class);
    let mut out = CodeBehaviorResult {
        file: None,
        def: found.as_ref().map(|(_, d)| d.clone()),
        def_file: found.map(|(f, _)| f),
        info: None,
        error: None,
    };
    let Some((path, line, col)) = split_site(&params.site) else {
        out.error = Some(format!("bad site {:?}", params.site));
        return out;
    };
    let Some((abs, rel)) = code_file(&handle.root(), path) else {
        out.error = Some(format!("{path} isn't in this project"));
        return out;
    };
    out.file = Some(rel.clone());
    let (Some(lang), Ok(text)) = (Lang::from_path(&rel), std::fs::read_to_string(&abs)) else {
        out.error = Some("can't read it".to_owned());
        return out;
    };
    let Some(def) = &out.def else {
        out.error = Some(format!(
            "no `class {} extends Behavior` in the game's code",
            params.class
        ));
        return out;
    };
    let props: BTreeMap<String, CodeMap> = def
        .settings
        .iter()
        .map(|s| (s.name.clone(), sites::setting_code(&s.name)))
        .collect();
    out.info = sites::describe_kind(lang, &text, line, col, &props, Kind::Behavior(&def.class));
    if out.info.is_none() {
        out.error = Some(format!("line {line} has no `new {}(…)`", params.class));
    }
    out
}

/// A config id: lowercase words joined by `-`.
fn valid_config_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

/// The config file with `value` added at `path` (made when missing). Errs when the path is
/// taken by another value.
fn with_knob(current: &Value, id: &str, path: &[String], value: &Value) -> Result<Value, String> {
    let mut doc = match current {
        Value::Object(o) if !o.is_empty() => Value::Object(o.clone()),
        _ => json!({ "id": id, "name": mosim_engine::configs::humanize(id), "values": {} }),
    };
    let root = doc
        .as_object_mut()
        .ok_or("the config file isn't an object")?
        .entry("values")
        .or_insert_with(|| json!({}));
    let mut at = root;
    for (i, seg) in path.iter().enumerate() {
        let last = i + 1 == path.len();
        let Value::Object(map) = at else {
            return Err(format!("{} isn't a group of values", path[..i].join(".")));
        };
        if last {
            if let Some(old) = map.get(seg) {
                if old != value {
                    return Err(format!("{id}.{} is already a knob ({old})", path.join(".")));
                }
            }
            map.insert(seg.clone(), value.clone());
            break;
        }
        at = map.entry(seg.clone()).or_insert_with(|| json!({}));
    }
    Ok(doc)
}

/// What a rewrite changed, to apply after it is written.
struct Rewrote {
    result: CodeRewriteResult,
    /// The config file and its new JSON, for "Make it a config".
    config: Option<(String, Value)>,
    group: String,
}

fn rewrite(handle: &ProjectHandle, params: &CodeRewriteParams) -> RpcResult<Rewrote> {
    let (path, line, col) =
        split_site(&params.site).ok_or_else(|| invalid(format!("bad site {:?}", params.site)))?;
    let root = handle.root();
    let (abs, rel) = code_file(&root, path)
        .ok_or_else(|| invalid(format!("{path} isn't a code file in this project")))?;
    let lang = Lang::from_path(&rel).ok_or_else(|| invalid(format!("{rel} isn't code")))?;
    let before = std::fs::read_to_string(&abs).map_err(|e| invalid(format!("{rel}: {e}")))?;
    let kind = params
        .behavior
        .as_deref()
        .map_or(Kind::Object, Kind::Behavior);
    let group = format!("rewrite-{}", mosim_engine::util::now_ms());
    let mut config = None;
    let to = match (&params.config, &params.path) {
        (Some(id), Some(dotted)) => {
            if !valid_config_id(id) {
                return Err(invalid(format!(
                    "{id:?}: a config id is lowercase words joined by -"
                )));
            }
            let segs: Vec<String> = dotted.split('.').map(str::to_owned).collect();
            if segs.iter().any(String::is_empty) {
                return Err(invalid(format!("{dotted:?} isn't a knob path")));
            }
            let file = mosim_engine::configs::file_of(&handle.project(), id);
            let current = handle
                .edits
                .current(&handle.project().content_paths(), &file)
                .unwrap_or(Value::Null);
            config = Some((
                file,
                with_knob(&current, id, &segs, &params.value).map_err(invalid)?,
            ));
            sites::Rewrite::Config {
                id: id.clone(),
                path: segs,
                loader: loader_import(&handle.project(), &rel)?,
            }
        }
        (None, None) => sites::Rewrite::Number(params.value.clone()),
        _ => return Err(invalid("a config needs both its id and the knob's path")),
    };
    let out = sites::rewrite(lang, &before, line, col, &params.code, &to, kind).map_err(invalid)?;
    // The game already shows this value: no page reload for the code write.
    write_code(&handle.project().local_dir(), &abs, &rel, &out.text, true).map_err(invalid)?;
    let label = if config.is_some() {
        format!("Make {} a config", params.prop)
    } else {
        format!("Make {} a number", params.prop)
    };
    // The config is added right after with the same group: one undo takes back both.
    if params.draft == Some(true) {
        handle
            .edits
            .draft_code(&rel, before.clone(), out.text.clone());
    }
    handle
        .edits
        .record_code(&rel, before, out.text, &label, Some(&group), None);
    Ok(Rewrote {
        result: CodeRewriteResult {
            file: rel,
            was: out.was,
            wrote: out.wrote,
            config: config.as_ref().map(|(f, _)| f.clone()),
        },
        config,
        group,
    })
}

/// For a plain game (doc 30), the import path from `code` (project-relative) to the game's own
/// content loader, copying the loader in when the game has none yet; `None` for a game on
/// `@mosim/runtime`, which reads configs through `this.mosim`.
fn loader_import(project: &mosim_project::Project, code: &str) -> RpcResult<Option<String>> {
    if mosim_engine::content_files::on_runtime(project) {
        return Ok(None);
    }
    let dir = if let Some(dir) = mosim_engine::loader::find(project) {
        dir
    } else {
        mosim_engine::loader::add(project, None).map_err(|e| invalid(e.to_string()))?;
        mosim_engine::loader::find(project)
            .ok_or_else(|| invalid("the content loader couldn't be added"))?
    };
    let loader = project.relative(&dir).unwrap_or_default();
    Ok(Some(relative_import(code, &loader)))
}

/// `../content-loader` for `src/scenes/Level.ts` → `src/content-loader`.
fn relative_import(from_file: &str, to_dir: &str) -> String {
    let from: Vec<&str> = from_file.split('/').collect();
    let from = &from[..from.len().saturating_sub(1)];
    let to: Vec<&str> = to_dir.split('/').filter(|p| !p.is_empty()).collect();
    let shared = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
    let mut parts: Vec<String> = vec!["..".to_owned(); from.len() - shared];
    parts.extend(to[shared..].iter().map(|p| (*p).to_owned()));
    let joined = parts.join("/");
    if joined.starts_with("..") {
        joined
    } else {
        format!("./{joined}")
    }
}

/// The trace report of the games running in Play now (doc 25 Part G); `None` when no game is
/// connected (not measured).
pub(crate) fn measure_trace(
    handle: &ProjectHandle,
) -> Option<mosim_engine::releases::trace::TraceReport> {
    let trees = handle.links.game_trees();
    if trees.iter().all(Vec::is_empty) {
        return None;
    }
    let root = handle.root();
    Some(mosim_engine::releases::trace::measure(&trees, &|p| {
        code_file(&root, p)
    }))
}

impl Daemon {
    pub(crate) async fn trace_measure(
        self: &Arc<Self>,
        params: TraceMeasureParams,
    ) -> RpcResult<Option<mosim_engine::releases::trace::TraceReport>> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let task = params.task.clone();
        let report = blocking(move || {
            let report = measure_trace(&h);
            if let (Some(r), Some(task)) = (&report, &task) {
                mosim_engine::releases::trace::save(&h.project(), task, r)
                    .map_err(|e| invalid(e.to_string()))?;
            }
            Ok(report)
        })
        .await?;
        if params.task.is_some() {
            self.publish_parts(&handle, &["releases"]).await;
        }
        Ok(report)
    }

    pub(crate) async fn code_behavior(
        self: &Arc<Self>,
        params: CodeBehaviorParams,
    ) -> RpcResult<CodeBehaviorResult> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(describe_behavior(&handle, &params))).await
    }

    /// "Make it a number" / "Make it a config" (doc 25 Part B): 0-token code changes. For a
    /// config the code is pointed at the knob and the knob is added (checked before either is
    /// written); both are one undo step.
    pub(crate) async fn code_rewrite(
        self: &Arc<Self>,
        params: CodeRewriteParams,
    ) -> RpcResult<CodeRewriteResult> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let p = params.clone();
        let done = blocking(move || {
            let done = rewrite(&h, &p)?;
            if p.draft == Some(true) {
                super::drafts::persist(&h);
            }
            Ok(done)
        })
        .await?;
        if let Some((file, value)) = &done.config {
            let ops = vec![json!({ "op": "add", "path": "", "value": value })];
            let label = format!("Add knob {}", params.path.as_deref().unwrap_or_default());
            if let Err(err) = self
                .apply_edit(
                    &handle,
                    file,
                    ops,
                    Some(done.group.clone()),
                    &label,
                    None,
                    params.draft.unwrap_or(false),
                )
                .await
            {
                handle.edits.set_error(Some(err.message.clone()));
            }
        }
        self.publish_parts(&handle, &["edits"]).await;
        Ok(done.result)
    }

    pub(crate) async fn code_site(
        self: &Arc<Self>,
        params: CodeSiteParams,
    ) -> RpcResult<CodeSiteResult> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let fail = |file: Option<String>, e: String| CodeSiteResult {
                file,
                info: None,
                error: Some(e),
            };
            let Some((path, line, col)) = split_site(&params.site) else {
                return Ok(fail(None, format!("bad site {:?}", params.site)));
            };
            let Some((abs, rel)) = code_file(&handle.root(), path) else {
                return Ok(fail(None, format!("{path} isn't in this project")));
            };
            let (Some(lang), Ok(text)) = (Lang::from_path(&rel), std::fs::read_to_string(&abs))
            else {
                return Ok(fail(Some(rel), "can't read it".to_owned()));
            };
            Ok(
                match sites::describe_site(lang, &text, line, col, &params.props) {
                    Some(info) => CodeSiteResult {
                        file: Some(rel),
                        info: Some(info),
                        error: None,
                    },
                    None => fail(
                        Some(rel),
                        format!("line {line} doesn't make an object Mosim can edit"),
                    ),
                },
            )
        })
        .await
    }

    pub(crate) async fn code_edit(
        self: &Arc<Self>,
        params: CodeEditParams,
    ) -> RpcResult<CodeEditResult> {
        let handle = self.project(&params.project)?;
        self.apply_code_edit(&handle, params, None).await
    }

    /// A drag of a code-made object in a game's editor, on drop (`code-edit` on the link).
    pub(crate) async fn code_edit_from_link(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        session: &str,
        mut message: Value,
    ) {
        message["project"] = Value::String(handle.id.clone());
        // A drag in the game is a Play edit: unsaved until the user saves.
        message["draft"] = Value::Bool(true);
        match serde_json::from_value::<CodeEditParams>(message) {
            Ok(params) => {
                if let Err(err) = self.apply_code_edit(handle, params, Some(session)).await {
                    handle.edits.set_error(Some(err.message.clone()));
                    self.publish_parts(handle, &["edits"]).await;
                    tracing::warn!(err = err.message, "code edit rejected");
                }
            }
            Err(err) => tracing::warn!(%err, "bad code-edit message"),
        }
    }

    /// A hand edit to code from the inspector (`origin: None`) or a game's editor (its session,
    /// which already shows the change).
    pub(crate) async fn apply_code_edit(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        params: CodeEditParams,
        origin: Option<&str>,
    ) -> RpcResult<CodeEditResult> {
        let h = Arc::clone(handle);
        let site = params.site.clone();
        let id = params.id.clone();
        let behavior = params.behavior.clone();
        let draft = params.draft == Some(true);
        let applied = blocking(move || {
            let applied = apply(&h, &params)?;
            if draft {
                super::drafts::persist(&h);
            }
            Ok(applied)
        })
        .await?;
        if !applied.noted.is_empty() {
            self.notice_hand_edit(handle, &applied.result.file, &applied.noted);
            self.publish_parts(handle, &["hand"]).await;
        }
        if !applied.written.is_empty() {
            let msg = json!({ "type": "code-set", "site": site, "values": applied.written, "behavior": behavior });
            for session in handle.links.connected() {
                if origin != Some(session.as_str()) {
                    handle.links.send(Some(&session), &msg);
                }
            }
        }
        if let (Some(origin), Some(id)) = (origin, id) {
            if !applied.put_back.is_empty() {
                let msg = json!({ "type": "code-set", "site": site, "id": id, "values": applied.put_back });
                handle.links.send(Some(origin), &msg);
            }
        }
        let refused: Vec<String> = applied
            .result
            .refused
            .iter()
            .map(|r| r.reason.clone())
            .collect();
        // The edit history shows why a drag only partly stuck.
        handle
            .edits
            .set_error((!refused.is_empty()).then(|| refused.join("; ")));
        self.publish_parts(handle, &["edits"]).await;
        Ok(applied.result)
    }
}
