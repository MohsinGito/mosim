//! Values the user set by hand (plan doc 25 Part D), remembered in `.mosim/hand-edits.json`. The
//! file is committed: a hand-set value is a decision about the game.
//!
//! - A hand edit to code (a literal at a site) or content (a value at a JSON pointer) is noted
//!   here, and a running session that touched the file is told in one line.
//! - When the file changes on disk, each value is read again (code sites are found again as lines
//!   move). A running session that changed one leaves a conflict for the user, `Agent changed a
//!   value you set by hand: dino x 700→500 · [Keep mine] [Keep agent's]`; nothing is silently
//!   overwritten. Any other change (the user's own editor, an undo) just updates the value.

use std::path::Path;

use mosim_index::Lang;
use mosim_index::sites::{self, CodeMap, EditSite, ValueKind};
use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// The file, under `.mosim/`.
pub const FILE: &str = "hand-edits.json";

/// What a running session wrote over a hand-set value.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct AgentChange {
    /// The value it wrote, when it is a literal (`None`: computed now, or removed).
    #[ts(type = "unknown")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    /// How it reads now: `500`, `width / 2`, `removed`.
    #[ts(optional = false)]
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    #[ts(optional = false, type = "number")]
    pub at: u64,
}

/// One value the user set by hand.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct HandEdit {
    #[ts(optional = false)]
    pub id: String,
    /// `code` or `content`.
    #[ts(optional = false)]
    pub kind: String,
    /// Relative to the project root (`src/scenes/Level.ts`, `.mosim/content/actors/hero.actor.json`).
    #[ts(optional = false)]
    pub file: String,
    /// Code: the site as the game reports it (`src/scenes/Level.ts:2:14`), kept current as
    /// lines move.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
    /// Code: the call, to find it again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call: Option<EditSite>,
    /// Code: the property (`x`) and where the property table says it is written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prop: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<CodeMap>,
    /// Content: the JSON pointer inside the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pointer: Option<String>,
    /// The value before the first hand edit.
    #[ts(optional = false, type = "unknown")]
    pub was: Value,
    /// The value the user set.
    #[ts(optional = false, type = "unknown")]
    pub value: Value,
    #[ts(optional = false, type = "number")]
    pub at: u64,
    /// A running session changed it since: waiting for the user's choice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentChange>,
}

/// `.mosim/hand-edits.json`, and topic `project/<id>/hand`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct HandEdits {
    pub version: u32,
    pub edits: Vec<HandEdit>,
}

impl Default for HandEdits {
    fn default() -> Self {
        Self {
            version: 1,
            edits: Vec::new(),
        }
    }
}

/// `hand.resolve`: the user's choice on a value an agent changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct HandResolveParams {
    pub project: String,
    pub id: String,
    /// `mine` (write the hand-set value back) or `agent` (keep what the agent wrote).
    pub keep: String,
}

/// The session a disk change is put down to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Who {
    pub session: String,
    pub task: Option<String>,
}

fn path(root: &Path) -> std::path::PathBuf {
    root.join(".mosim").join(FILE)
}

#[must_use]
pub fn load(root: &Path) -> HandEdits {
    fsutil::read_json(&path(root)).unwrap_or_default()
}

fn save(root: &Path, edits: &HandEdits) {
    if let Err(err) = fsutil::write_json(&path(root), edits) {
        tracing::warn!(%err, "could not save hand-set values");
    }
}

/// `path`, `line`, `col` from `src/scenes/Level.ts:2:14`.
#[must_use]
pub fn split_site(site: &str) -> Option<(&str, u32, u32)> {
    let mut parts = site.rsplitn(3, ':');
    let col = parts.next()?.parse().ok()?;
    let line = parts.next()?.parse().ok()?;
    let path = parts.next()?;
    (!path.is_empty()).then_some((path, line, col))
}

/// Numbers compare by value (`700` and `700.0` are the same).
fn same(a: &Value, b: &Value) -> bool {
    match (a.as_f64(), b.as_f64()) {
        (Some(x), Some(y)) => (x - y).abs() < 1e-9,
        _ => a == b,
    }
}

fn show(v: &Value) -> String {
    match v {
        Value::Number(n) => n.as_f64().map_or_else(
            || n.to_string(),
            |f| {
                let r = (f * 1000.0).round() / 1000.0;
                if r.fract() == 0.0 && r.abs() < 1e15 {
                    format!("{r:.0}")
                } else {
                    r.to_string()
                }
            },
        ),
        Value::String(s) => format!("\"{s}\""),
        other => other.to_string(),
    }
}

fn base(file: &str) -> &str {
    file.rsplit('/').next().unwrap_or(file)
}

impl HandEdit {
    /// What was set, where: `dino x` / `hero.actor.json /root/transform/pos`.
    #[must_use]
    pub fn what(&self) -> String {
        if let (Some(prop), Some(call)) = (&self.prop, &self.call) {
            let who = call
                .var
                .as_deref()
                .map_or(call.factory.as_str(), |v| v.trim_start_matches("this."));
            return format!("{who} {prop}");
        }
        format!(
            "{} {}",
            base(&self.file),
            self.pointer.as_deref().unwrap_or_default()
        )
    }

    /// `Level.ts:2` for code, the file name for content.
    #[must_use]
    pub fn place(&self) -> String {
        match self.site.as_deref().and_then(split_site) {
            Some((path, line, _)) => format!("{}:{line}", base(path)),
            None => base(&self.file).to_owned(),
        }
    }

    /// The line a running session gets: `The user set Level.ts:2 x 640→700 by hand. Keep it.`
    #[must_use]
    pub fn notice(&self) -> String {
        let what = match &self.prop {
            Some(prop) => format!("{} {prop}", self.place()),
            None => self.what(),
        };
        mosim_engine::prompts::hand_edit::notice(&what, &show(&self.was), &show(&self.value))
    }

    /// The Review line: `dino x 700→500`.
    #[must_use]
    pub fn conflict(&self) -> Option<String> {
        let agent = self.agent.as_ref()?;
        Some(format!(
            "{} {}→{}",
            self.what(),
            show(&self.value),
            agent.value.as_ref().map_or(agent.text.clone(), show)
        ))
    }
}

fn new_id(file: &str, key: &str) -> String {
    // FNV-1a over the place and the time: unique enough per project, stable once written.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in format!("{file}#{key}#{}", mosim_engine::util::now_ms()).bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("h{:012x}", hash & 0xffff_ffff_ffff)
}

/// Sets (or replaces) one entry; a value put back to what it was forgets it. Returns the
/// entry when one is kept.
fn upsert(
    list: &mut HandEdits,
    matches: impl Fn(&HandEdit) -> bool,
    make: impl FnOnce() -> HandEdit,
    value: Value,
) -> Option<HandEdit> {
    let now = mosim_engine::util::now_ms();
    if let Some(i) = list.edits.iter().position(matches) {
        let e = &mut list.edits[i];
        if same(&e.was, &value) {
            list.edits.remove(i);
            return None;
        }
        e.value = value;
        e.at = now;
        e.agent = None;
        return Some(e.clone());
    }
    let e = make();
    if same(&e.was, &e.value) {
        return None;
    }
    list.edits.push(e.clone());
    Some(e)
}

/// Notes a hand edit to code (`code.edit`). Returns the entries kept, for the session notice.
#[must_use]
pub fn note_code(
    root: &Path,
    file: &str,
    site: &str,
    call: &EditSite,
    changes: &[(String, CodeMap, Value, Value)],
) -> Vec<HandEdit> {
    let mut list = load(root);
    let mut out = Vec::new();
    for (prop, code, was, value) in changes {
        let kept = upsert(
            &mut list,
            |e| {
                e.kind == "code"
                    && e.file == file
                    && e.site.as_deref() == Some(site)
                    && e.prop.as_deref() == Some(prop)
            },
            || HandEdit {
                id: new_id(file, &format!("{site}#{prop}")),
                kind: "code".to_owned(),
                file: file.to_owned(),
                site: Some(site.to_owned()),
                call: Some(call.clone()),
                prop: Some(prop.clone()),
                code: Some(code.clone()),
                pointer: None,
                was: was.clone(),
                value: value.clone(),
                at: mosim_engine::util::now_ms(),
                agent: None,
            },
            value.clone(),
        );
        out.extend(kept);
    }
    save(root, &list);
    out
}

/// Notes a hand edit to a content file (`file` relative to the root). Only plain values are
/// remembered (numbers, strings, booleans, short arrays): adding a node is structure, not a
/// value.
#[must_use]
pub fn note_content(root: &Path, file: &str, changes: &[(String, Value, Value)]) -> Vec<HandEdit> {
    let plain = |v: &Value| match v {
        Value::Object(_) => false,
        Value::Array(a) => a.len() <= 4 && a.iter().all(|x| !x.is_object() && !x.is_array()),
        _ => true,
    };
    let mut list = load(root);
    let mut out = Vec::new();
    for (pointer, was, value) in changes {
        if !plain(value) {
            continue;
        }
        let kept = upsert(
            &mut list,
            |e| e.kind == "content" && e.file == file && e.pointer.as_deref() == Some(pointer),
            || HandEdit {
                id: new_id(file, pointer),
                kind: "content".to_owned(),
                file: file.to_owned(),
                site: None,
                call: None,
                prop: None,
                code: None,
                pointer: Some(pointer.clone()),
                was: was.clone(),
                value: value.clone(),
                at: mosim_engine::util::now_ms(),
                agent: None,
            },
            value.clone(),
        );
        out.extend(kept);
    }
    save(root, &list);
    out
}

/// A code entry read from `text`: its site now (when the call is still there) and the value.
struct Now {
    site: Option<String>,
    value: Option<Value>,
    text: String,
}

fn read_code(e: &HandEdit, text: &str) -> Now {
    let gone = Now {
        site: None,
        value: None,
        text: "removed".to_owned(),
    };
    let (Some(site), Some(call), Some(prop), Some(code)) = (&e.site, &e.call, &e.prop, &e.code)
    else {
        return gone;
    };
    let (Some((path, line, col)), Some(lang)) = (split_site(site), Lang::from_path(&e.file)) else {
        return gone;
    };
    let Some((line, col)) = sites::locate(lang, text, line, col, call) else {
        return gone;
    };
    let mut props = std::collections::BTreeMap::new();
    props.insert(prop.clone(), code.clone());
    let Some(info) = sites::describe_kind(lang, text, line, col, &props, sites::Kind::of(call))
    else {
        return gone;
    };
    let site = Some(format!("{path}:{line}:{col}"));
    match info.props.get(prop) {
        Some(v) if matches!(v.kind, ValueKind::Literal | ValueKind::Constant) => Now {
            site,
            value: v.value.clone(),
            text: v.text.clone(),
        },
        Some(v) if v.kind == ValueKind::Computed => Now {
            site,
            value: None,
            text: v.text.clone(),
        },
        _ => Now {
            site,
            value: None,
            text: "not set".to_owned(),
        },
    }
}

fn read_content(e: &HandEdit, text: &str) -> Now {
    let value = serde_json::from_str::<Value>(text).ok().and_then(|doc| {
        doc.pointer(e.pointer.as_deref().unwrap_or_default())
            .cloned()
    });
    Now {
        site: None,
        text: value.as_ref().map_or("removed".to_owned(), show),
        value,
    }
}

/// Most hand-set values listed in a brief.
const BRIEF_LINES: usize = 12;

/// The brief's line for a task (doc 25, "Brief changes"): the values the user set by hand in
/// `files` (project-relative), newest first, as `Level.ts:2 dino x = 700`. Empty when none.
#[must_use]
pub fn brief_lines(root: &Path, files: &[String]) -> String {
    let mut list: Vec<HandEdit> = load(root)
        .edits
        .into_iter()
        .filter(|e| files.iter().any(|f| f == &e.file))
        .collect();
    list.sort_by_key(|e| std::cmp::Reverse(e.at));
    let lines: Vec<String> = list
        .iter()
        .take(BRIEF_LINES)
        .map(|e| match &e.prop {
            Some(_) => format!("- {} {} = {}", e.place(), e.what(), show(&e.value)),
            None => format!("- {} = {}", e.what(), show(&e.value)),
        })
        .collect();
    mosim_engine::prompts::hand_edit::brief_lines(&lines)
}

/// Whether any hand-set value lives in `file` (relative to the root).
#[must_use]
pub fn has_file(list: &HandEdits, file: &str) -> bool {
    list.edits.iter().any(|e| e.file == file)
}

/// `file` (relative to the root) changed on disk to `text` (`None`: deleted). With `who`, a
/// running session wrote it: each hand-set value it changed becomes a conflict. Without, the
/// values follow the file (the user's own editor, an undo); one back to what it was is
/// forgotten. Returns the new conflicts, and whether the list changed.
#[must_use]
pub fn observe(
    root: &Path,
    file: &str,
    text: Option<&str>,
    who: Option<&Who>,
) -> (Vec<HandEdit>, bool) {
    let mut list = load(root);
    if !has_file(&list, file) {
        return (Vec::new(), false);
    }
    let mut changed = false;
    let mut conflicts = Vec::new();
    let now_ms = mosim_engine::util::now_ms();
    list.edits.retain_mut(|e| {
        if e.file != file {
            return true;
        }
        let now = match text {
            None => Now {
                site: None,
                value: None,
                text: "removed".to_owned(),
            },
            Some(t) if e.kind == "code" => read_code(e, t),
            Some(t) => read_content(e, t),
        };
        if let Some(site) = now.site.filter(|s| e.site.as_ref() != Some(s)) {
            e.site = Some(site);
            changed = true;
        }
        if e.agent.is_some() {
            return true;
        }
        if now.value.as_ref().is_some_and(|v| same(v, &e.value)) {
            return true;
        }
        changed = true;
        match who {
            Some(who) => {
                e.agent = Some(AgentChange {
                    value: now.value,
                    text: now.text,
                    session: Some(who.session.clone()),
                    task: who.task.clone(),
                    at: now_ms,
                });
                conflicts.push(e.clone());
                true
            }
            None => match now.value {
                Some(v) if !same(&v, &e.was) => {
                    e.value = v;
                    true
                }
                _ => false,
            },
        }
    });
    if changed {
        save(root, &list);
    }
    (conflicts, changed)
}

/// The user's choice on a conflict. `Keep agent's` adopts what the agent wrote (forgetting the
/// entry when that isn't a plain value); `Keep mine` returns the entry for the caller to write
/// back, then [`kept_mine`] clears the conflict.
///
/// # Errors
/// No such entry, or it has no conflict.
pub fn keep_agents(root: &Path, id: &str) -> Result<(), String> {
    let mut list = load(root);
    let i = list
        .edits
        .iter()
        .position(|e| e.id == id && e.agent.is_some())
        .ok_or_else(|| format!("no conflict {id}"))?;
    let agent = list.edits[i].agent.take().expect("checked above");
    match agent.value {
        Some(v) if !same(&v, &list.edits[i].was) => {
            list.edits[i].value = v;
            list.edits[i].at = mosim_engine::util::now_ms();
        }
        _ => {
            list.edits.remove(i);
        }
    }
    save(root, &list);
    Ok(())
}

/// The entry with a conflict, to write the user's value back.
///
/// # Errors
/// No such entry, or it has no conflict.
pub fn conflict(root: &Path, id: &str) -> Result<HandEdit, String> {
    load(root)
        .edits
        .into_iter()
        .find(|e| e.id == id && e.agent.is_some())
        .ok_or_else(|| format!("no conflict {id}"))
}

/// The user's value is back in the file: the conflict is settled.
pub fn kept_mine(root: &Path, id: &str) {
    let mut list = load(root);
    if let Some(e) = list.edits.iter_mut().find(|e| e.id == id) {
        e.agent = None;
        e.at = mosim_engine::util::now_ms();
        save(root, &list);
    }
}

/// Conflicts a session left, as Review lines.
#[must_use]
pub fn conflicts_of(root: &Path, session: &str) -> Vec<String> {
    load(root)
        .edits
        .iter()
        .filter(|e| {
            e.agent
                .as_ref()
                .is_some_and(|a| a.session.as_deref() == Some(session))
        })
        .filter_map(HandEdit::conflict)
        .collect()
}

impl super::Daemon {
    pub(crate) async fn hand_resolve(
        self: &std::sync::Arc<Self>,
        params: HandResolveParams,
    ) -> super::RpcResult<crate::api::Ack> {
        use crate::api::RpcErrorCode;
        let invalid = |m: String| super::rpc_error(RpcErrorCode::Invalid, m);
        let handle = self.project(&params.project)?;
        let root = handle.root();
        match params.keep.as_str() {
            "agent" => {
                let id = params.id.clone();
                super::handlers::blocking(move || keep_agents(&root, &id).map_err(invalid)).await?;
            }
            "mine" => {
                let entry = conflict(&root, &params.id).map_err(invalid)?;
                if entry.kind == "code" {
                    let h = std::sync::Arc::clone(&handle);
                    let e = entry.clone();
                    super::handlers::blocking(move || {
                        super::code::write_back(&h, &e).map_err(invalid)
                    })
                    .await?;
                } else {
                    let content = format!("{}/", handle.project().config.content);
                    let file = entry
                        .file
                        .strip_prefix(&content)
                        .ok_or_else(|| invalid(format!("{} isn't content", entry.file)))?
                        .to_owned();
                    let op = serde_json::json!({
                        "op": "add",
                        "path": entry.pointer.clone().unwrap_or_default(),
                        "value": entry.value,
                    });
                    self.apply_edit(&handle, &file, vec![op], None, "Keep my value", None, false)
                        .await?;
                    self.flush_edits(&handle).await;
                }
                kept_mine(&root, &params.id);
            }
            other => {
                return Err(invalid(format!(
                    "keep must be mine or agent, not {other:?}"
                )));
            }
        }
        self.publish_parts(&handle, &["hand", "edits", "releases"])
            .await;
        Ok(crate::api::Ack { ok: true })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn code_x() -> CodeMap {
        serde_json::from_value(json!({ "ctorArg": 0, "assign": "x" })).unwrap()
    }

    const LEVEL: &str = "export class Level {\n  create() {\n    const dino = this.add.image(700, 288, \"dino\");\n  }\n}\n";

    fn noted(root: &Path) -> HandEdit {
        let call = sites::scan(Lang::TypeScript, LEVEL).remove(0);
        let site = format!("src/Level.ts:3:{}", call.col);
        note_code(
            root,
            "src/Level.ts",
            &site,
            &call,
            &[("x".into(), code_x(), json!(640), json!(700))],
        )
        .remove(0)
    }

    #[test]
    fn an_agent_overwrite_is_a_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let e = noted(dir.path());
        assert_eq!(
            e.notice(),
            "The user set Level.ts:3 x 640→700 by hand. Keep it."
        );

        // The agent adds lines above and changes the value: found again, and a conflict.
        let agent = LEVEL
            .replace("create() {\n", "create() {\n    // spawn\n")
            .replace("700", "500");
        let who = Who {
            session: "s1".into(),
            task: Some("t1".into()),
        };
        let (conflicts, changed) = observe(dir.path(), "src/Level.ts", Some(&agent), Some(&who));
        assert!(changed);
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts_of(dir.path(), "s1"), vec!["dino x 700→500"]);
        let now = &load(dir.path()).edits[0];
        assert!(now.site.as_deref().unwrap().starts_with("src/Level.ts:4:"));

        keep_agents(dir.path(), &e.id).unwrap();
        let now = &load(dir.path()).edits[0];
        assert_eq!((now.value.clone(), now.agent.clone()), (json!(500), None));
    }
}
