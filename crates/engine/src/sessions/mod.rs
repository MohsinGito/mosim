//! Agent sessions (plan doc 10): their records in `.mosim/local/sessions/<id>/`, the raw event
//! log, the transcript built from it, file snapshots for undo, the command guard and cost.
//!
//! The processes themselves are run by the daemon; this module is the part that's plain data
//! and files, so the CLI (`mosim cost`) and the tests share it. CLI-specific parsing lives in
//! [`harness`] implementations.

pub mod claude;
pub mod codex;
pub mod cost;
pub mod harness;
pub mod omp;
pub mod opencode;
pub mod pi;
pub mod transcript;

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::util::now_ms;
pub use harness::{AgentEvent, Harness, Usage};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum SessionStatus {
    #[default]
    Running,
    /// Needs the user: the last message asks.
    Waiting,
    /// Mosim's free checks are running.
    Checking,
    Done,
    Failed,
    Stopped,
}

impl SessionStatus {
    /// Whether the session can still change on its own.
    #[must_use]
    pub fn is_active(self) -> bool {
        matches!(self, Self::Running | Self::Checking)
    }
}

/// `session.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct SessionRecord {
    pub id: String,
    /// The harness that runs it (`claude-code`, `codex`, `omp`, `pi`, `opencode`). A session stays on the CLI it
    /// started on.
    pub harness: String,
    /// The section (tab) that invoked it.
    pub section: String,
    pub job: String,
    pub title: String,
    /// The release task it works on.
    #[serde(alias = "card")]
    pub task: Option<String>,
    /// The item it's about (a dock conversation key, an art request id).
    pub item: Option<String>,
    /// The version of the item it makes (the art request's `v<n>` it draws).
    pub version: Option<u32>,
    /// The release task it makes something for from another tab (an `[art]` checklist item).
    /// Unlike `task`, the Board never runs, resumes or reviews it; its spend counts toward the task.
    pub for_task: Option<String>,
    pub targets: Vec<String>,
    pub status: SessionStatus,
    /// Unix ms.
    pub started: f64,
    pub updated: f64,
    pub ended: Option<f64>,
    /// US dollars, all turns.
    pub cost: f64,
    /// True when the CLI reported its own cost (Claude Code's status line, OMP's log). False
    /// means the model's cost is not measured (Codex); paid `Spend` still adds to `cost`.
    pub cost_known: bool,
    pub tokens: Usage,
    /// The CLI's own conversation id (for resume).
    pub cli_session: Option<String>,
    /// The session this one continues (handoff).
    pub parent: Option<String>,
    /// The session whose agent started this one (`mosim art start` from a coding agent's session):
    /// the dock shows its terminal under that one.
    pub spawned_by: Option<String>,
    pub turns: u32,
    /// Messages submitted at the CLI's prompt (typed or sent by Mosim): comments waiting at the
    /// prompt went with the last one (doc 32).
    pub prompts: u32,
    /// What the agent asks the user (status `waiting`).
    pub question: Option<String>,
    /// The agent's last message (a task's note for the release log).
    pub last_text: Option<String>,
    pub error: Option<String>,
    /// Project-relative files it wrote.
    pub touched: Vec<String>,
    /// Brief size in tokens.
    pub brief_tokens: u32,
    /// Removed from the lists (Agents › Remove). The record stays so its spend still counts
    /// toward budgets and the cost report.
    pub removed: bool,
}

impl Default for SessionRecord {
    fn default() -> Self {
        Self {
            id: String::new(),
            harness: "claude-code".into(),
            section: String::new(),
            job: String::new(),
            title: String::new(),
            task: None,
            item: None,
            version: None,
            targets: Vec::new(),
            status: SessionStatus::Running,
            started: 0.0,
            updated: 0.0,
            ended: None,
            cost: 0.0,
            cost_known: false,
            tokens: Usage::default(),
            cli_session: None,
            parent: None,
            spawned_by: None,
            for_task: None,
            turns: 0,
            prompts: 0,
            question: None,
            last_text: None,
            error: None,
            touched: Vec::new(),
            brief_tokens: 0,
            removed: false,
        }
    }
}

#[allow(clippy::cast_precision_loss)]
#[must_use]
pub fn now() -> f64 {
    now_ms() as f64
}

#[must_use]
pub fn sessions_dir(project: &Project) -> PathBuf {
    project.local_dir().join("sessions")
}

pub fn session_dir(project: &Project, id: &str) -> Result<PathBuf> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(Error::Invalid(format!("bad session id {id:?}")));
    }
    Ok(sessions_dir(project).join(id))
}

fn random_bytes<const N: usize>() -> [u8; N] {
    let mut out = [0u8; N];
    // Ids only need to be unique; if the OS RNG fails, the time still separates them.
    if getrandom::fill(&mut out).is_err() {
        for (b, t) in out.iter_mut().zip(now_ms().to_le_bytes().iter().cycle()) {
            *b = *t;
        }
    }
    out
}

/// A new session id, sortable by time: `s20261107-142501-3f9a`.
#[must_use]
pub fn new_id() -> String {
    let ms = now_ms();
    let secs = i64::try_from(ms / 1000).unwrap_or(0);
    let (year, month, day) = crate::util::civil_from_days(secs.div_euclid(86_400));
    let secs_of_day = secs.rem_euclid(86_400);
    let rand = random_bytes::<2>();
    format!(
        "s{year:04}{month:02}{day:02}-{:02}{:02}{:02}-{:02x}{:02x}",
        secs_of_day / 3600,
        (secs_of_day / 60) % 60,
        secs_of_day % 60,
        rand[0],
        rand[1]
    )
}

/// A random UUID v4 (for CLIs that let Mosim pick the conversation id).
#[must_use]
pub fn new_uuid() -> String {
    let mut b = random_bytes::<16>();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h = b.iter().fold(String::new(), |mut h, x| {
        let _ = write!(h, "{x:02x}");
        h
    });
    format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..32]
    )
}

pub fn save(project: &Project, record: &SessionRecord) -> Result<()> {
    let dir = session_dir(project, &record.id)?;
    fsutil::write_json(&dir.join("session.json"), record)?;
    Ok(())
}

pub fn load(project: &Project, id: &str) -> Result<SessionRecord> {
    let path = session_dir(project, id)?.join("session.json");
    if !path.is_file() {
        return Err(Error::NotFound(format!("session {id}")));
    }
    Ok(fsutil::read_json(&path)?)
}

/// Every session not removed, newest first (what the lists show).
#[must_use]
pub fn shown(project: &Project) -> Vec<SessionRecord> {
    let mut out = list(project);
    out.retain(|r| !r.removed);
    out
}

/// Removes a session: it leaves the lists (marked `removed`; a working one counts as
/// stopped) and its files go except `session.json`, so its spend still counts. Returns the
/// record. The caller stops its CLI first.
pub fn remove(project: &Project, id: &str) -> Result<SessionRecord> {
    let mut record = load(project, id)?;
    record.removed = true;
    if record.status.is_active() {
        record.status = SessionStatus::Stopped;
        record.ended = Some(now());
    }
    save(project, &record)?;
    drop_files(project, id);
    Ok(record)
}

/// A removed session keeps only `session.json`; its log, terminal, undo snapshots and temp
/// folder go.
fn drop_files(project: &Project, id: &str) {
    if let Ok(dir) = session_dir(project, id) {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            if entry.file_name() != "session.json" {
                remove_path(&entry.path());
            }
        }
    }
}

/// The sessions started in `root` (`spawned_by`, all the way down), `root` first.
#[must_use]
pub fn tree(all: &[SessionRecord], root: &str) -> Vec<String> {
    let mut ids = vec![root.to_owned()];
    let mut i = 0;
    while i < ids.len() {
        for r in all {
            if !r.removed && r.spawned_by.as_deref() == Some(&ids[i]) && !ids.contains(&r.id) {
                ids.push(r.id.clone());
            }
        }
        i += 1;
    }
    ids
}

/// Deletes a file or a folder with what's in it; one already gone is fine.
pub fn remove_path(path: &std::path::Path) {
    let _ = if path.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    };
}

/// What Mosim adds to the next message out of sight (doc 31): the terminal shows only the short
/// line typed, and the CLI's prompt hook hands the agent this file's text on that same Enter.
pub const PENDING_CONTEXT: &str = "context.pending";

/// Queues `text` for the session's next prompt (appended to what is already waiting).
pub fn add_pending_context(project: &Project, id: &str, text: &str) -> Result<()> {
    use std::io::Write as _;
    let text = text.trim();
    if text.is_empty() {
        return Ok(());
    }
    let dir = session_dir(project, id)?;
    std::fs::create_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    let path = dir.join(PENDING_CONTEXT);
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| mosim_project::Error::io(&path, e))?;
    file.write_all(format!("{text}\n\n").as_bytes())
        .map_err(|e| mosim_project::Error::io(&path, e))?;
    Ok(())
}

/// Comments typed at the session's prompt (doc 32): their number and what each is about, for
/// the prompt hook to hand over with the message that still has their `[Comment N]` tags.
pub const COMMENTS: &str = "comments.json";

/// The tag a comment has at the prompt.
#[must_use]
pub fn comment_tag(n: u32) -> String {
    crate::prompts::comments::tag(n)
}

/// Keeps what comment `n` is about (`None`: it was taken back).
pub fn set_comment(project: &Project, id: &str, n: u32, text: Option<&str>) -> Result<()> {
    let dir = session_dir(project, id)?;
    std::fs::create_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    let path = dir.join(COMMENTS);
    let mut all: std::collections::BTreeMap<u32, String> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    match text.map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => {
            all.insert(n, t.to_owned());
        }
        None => {
            all.remove(&n);
        }
    }
    if text.is_none_or(|t| t.trim().is_empty()) {
        remove_comment_pictures(&dir, n);
    }
    if all.is_empty() {
        let _ = std::fs::remove_file(&path);
        return Ok(());
    }
    mosim_project::fsutil::write_json(&path, &all)?;
    Ok(())
}

/// Where comments' pictures are kept: `<session>/comments/<n>-<name>.jpg` (doc 33).
const COMMENT_PICTURES: &str = "comments";

/// Keeps comment `n`'s pictures (JPEG bytes by name: `view`, `close`), replacing the ones it had.
pub fn set_comment_pictures(
    project: &Project,
    id: &str,
    n: u32,
    pictures: &[(String, Vec<u8>)],
) -> Result<()> {
    let dir = session_dir(project, id)?;
    remove_comment_pictures(&dir, n);
    let folder = dir.join(COMMENT_PICTURES);
    std::fs::create_dir_all(&folder).map_err(|e| mosim_project::Error::io(&folder, e))?;
    for (name, bytes) in pictures {
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_lowercase()) {
            return Err(Error::Invalid(format!("bad picture name {name:?}")));
        }
        let path = folder.join(format!("{n}-{name}.jpg"));
        std::fs::write(&path, bytes).map_err(|e| mosim_project::Error::io(&path, e))?;
    }
    Ok(())
}

/// Comment `n`'s pictures in a line for the agent, project-relative; `None` when it has none.
#[must_use]
pub fn comment_pictures_line(project: &Project, id: &str, n: u32) -> Option<String> {
    let folder = session_dir(project, id).ok()?.join(COMMENT_PICTURES);
    let prefix = format!("{n}-");
    let mut found: Vec<(String, PathBuf)> = std::fs::read_dir(&folder)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().to_str()?.to_owned();
            let name = file.strip_prefix(&prefix)?.strip_suffix(".jpg")?.to_owned();
            Some((name, e.path()))
        })
        .collect();
    // The whole view first, then the close-up.
    found.sort_by_key(|(name, _)| match name.as_str() {
        "view" => 0,
        "close" => 1,
        _ => 2,
    });
    let pictures: Vec<(String, String)> = found
        .into_iter()
        .filter_map(|(name, path)| Some((project.relative(&path)?, name)))
        .collect();
    crate::prompts::comments::pictures_line(&pictures)
}

/// Keeps what the game reported at the moment comment `n` was drawn, beside its pictures, and
/// says where it is in a line for the agent (project-relative). Cleaned up with the pictures.
pub fn set_comment_frame(
    project: &Project,
    id: &str,
    n: u32,
    frame: &serde_json::Value,
) -> Result<Option<String>> {
    let folder = session_dir(project, id)?.join(COMMENT_PICTURES);
    std::fs::create_dir_all(&folder).map_err(|e| mosim_project::Error::io(&folder, e))?;
    let path = folder.join(format!("{n}-frame.json"));
    mosim_project::fsutil::write_json(&path, frame)?;
    Ok(project
        .relative(&path)
        .map(|p| crate::prompts::comments::frame_line(&p)))
}

/// Drops the pictures of comments already handed over (doc 33): run when the agent's turn ends,
/// as it has looked at them by then. Comments still waiting at the prompt keep theirs.
pub fn drop_sent_comment_pictures(project: &Project, id: &str) {
    let Ok(dir) = session_dir(project, id) else {
        return;
    };
    let waiting: std::collections::BTreeMap<u32, String> =
        std::fs::read_to_string(dir.join(COMMENTS))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
    let folder = dir.join(COMMENT_PICTURES);
    for e in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
        let n = e
            .file_name()
            .to_str()
            .and_then(|f| f.split_once('-'))
            .and_then(|(n, _)| n.parse::<u32>().ok());
        if n.is_none_or(|n| !waiting.contains_key(&n)) {
            let _ = std::fs::remove_file(e.path());
        }
    }
    let _ = std::fs::remove_dir(&folder);
}

/// Drops all of a session's comments and their pictures: its CLI closed, so nothing at its
/// prompt can be sent any more (doc 33).
pub fn drop_comments(project: &Project, id: &str) {
    if let Ok(dir) = session_dir(project, id) {
        let _ = std::fs::remove_file(dir.join(COMMENTS));
        let _ = std::fs::remove_dir_all(dir.join(COMMENT_PICTURES));
    }
}

/// Drops every session's comments and pictures, for when Mosim opens a project: no CLI from
/// before is still running, so whatever was left (Mosim quit or crashed) can't pile up.
pub fn drop_all_comments(project: &Project) {
    for e in std::fs::read_dir(sessions_dir(project))
        .into_iter()
        .flatten()
        .flatten()
    {
        if let Some(id) = e.file_name().to_str() {
            drop_comments(project, id);
        }
    }
}

/// Drops comment `n`'s pictures and frame.
fn remove_comment_pictures(session_dir: &Path, n: u32) {
    let folder = session_dir.join(COMMENT_PICTURES);
    let prefix = format!("{n}-");
    for e in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
        if e.file_name()
            .to_str()
            .is_some_and(|f| f.starts_with(&prefix))
        {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// Takes the comments for a message: the ones whose tag is still in `prompt`, in order. The
/// rest were deleted at the prompt and go nowhere. Leaves nothing behind.
#[must_use]
pub fn take_comments(session_dir: &Path, prompt: &str) -> Option<String> {
    let path = session_dir.join(COMMENTS);
    let text = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    let all: std::collections::BTreeMap<u32, String> = serde_json::from_str(&text).ok()?;
    let kept: Vec<String> = all
        .into_iter()
        .filter(|(n, _)| {
            prompt.contains(&comment_tag(*n))
                || prompt.contains(&crate::prompts::comments::ref_tag(*n))
        })
        .map(|(_, t)| t)
        .collect();
    (!kept.is_empty()).then(|| kept.join("\n\n"))
}

/// Takes what is waiting for the next prompt in a session folder, leaving nothing behind.
#[must_use]
pub fn take_pending_context(session_dir: &Path) -> Option<String> {
    let path = session_dir.join(PENDING_CONTEXT);
    let text = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// Where the user is in Mosim (`.mosim/local/here.json`, worded by `prompts::here`), for the
/// agent of the session in `session_dir`: the place, then what they point at on a board, unless
/// that board is another session's own.
#[must_use]
pub fn here_line(session_dir: &Path) -> Option<String> {
    let sessions = session_dir.parent()?;
    let text = std::fs::read_to_string(sessions.parent()?.join("here.json")).ok()?;
    let here: Value = serde_json::from_str(&text).ok()?;
    let mut line = here.get("line")?.as_str()?.trim().to_owned();
    if line.is_empty() {
        return None;
    }
    let board = here.get("board");
    let key = board.and_then(|b| b.get("key")).and_then(Value::as_str);
    let pointing = board.and_then(|b| b.get("line")).and_then(Value::as_str);
    if let (Some(key), Some(pointing)) = (key, pointing) {
        let mine = session_dir.file_name().and_then(|n| n.to_str()) == Some(key);
        if mine || !sessions.join(key).is_dir() {
            let _ = write!(line, " {pointing}");
        }
    }
    Some(line)
}

/// The session's own scratch folder: tries, test renders, downloads and throwaway scripts go
/// here, the way any agent uses `/tmp`, so the game only gets finished work. It sits in the
/// session's folder (`.mosim/local/`, out of git) rather than the system temp folder: inside the
/// project, the agent CLI already trusts it, so it never asks to add a new folder.
pub fn scratch_dir(project: &Project, id: &str) -> Result<PathBuf> {
    Ok(session_dir(project, id)?.join("scratch"))
}

/// Clears what Mosim keeps for things that are gone (removed sessions' files, oversized session
/// logs, renders of deleted characters) and refreshes `.mosim/.gitignore`. Run when a project
/// opens.
pub fn tidy(project: &Project) {
    for record in list(project) {
        if record.removed {
            drop_files(project, &record.id);
        } else if let Ok(saved) = slim_log(project, &record.id)
            && saved > 0
        {
            tracing::info!(id = %record.id, saved, "slimmed a session log");
        }
    }
    crate::characters::tidy_renders(project);
    crate::git_ignore::sync(project);
}

/// Marks sessions left running or checking when Mosim last stopped as stopped: their CLI died
/// with it. `live` are the ids this process still runs. Returns the ids it settled.
#[must_use]
pub fn settle_interrupted(project: &Project, live: &[String]) -> Vec<String> {
    let mut settled = Vec::new();
    for mut record in list(project) {
        if !record.status.is_active() || live.contains(&record.id) {
            continue;
        }
        record.status = SessionStatus::Stopped;
        if record.ended.is_none() {
            record.ended = Some(record.updated.max(record.started));
        }
        if save(project, &record).is_ok() {
            let _ = append_mosim(
                project,
                &record.id,
                "warn",
                "Mosim closed while it worked. Type in its terminal to go on.",
            );
            settled.push(record.id);
        }
    }
    settled
}

/// What identifies one write of a `session.json`: saves replace the file, so its time, size and
/// (where there is one) inode change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Stamp {
    modified: Option<std::time::SystemTime>,
    len: u64,
    inode: u64,
}

fn stamp(meta: &std::fs::Metadata) -> Stamp {
    #[cfg(unix)]
    let inode = std::os::unix::fs::MetadataExt::ino(meta);
    #[cfg(not(unix))]
    let inode = 0;
    Stamp {
        modified: meta.modified().ok(),
        len: meta.len(),
        inode,
    }
}

/// Records already read, by file: a list read again re-parses only the files that changed.
static RECORDS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<PathBuf, (Stamp, SessionRecord)>>,
> = std::sync::LazyLock::new(Default::default);

/// One session's record from its file, through the cache above.
fn read_record(path: &Path) -> Option<SessionRecord> {
    let now = stamp(&std::fs::metadata(path).ok()?);
    if let Some((was, record)) = RECORDS.lock().ok()?.get(path)
        && *was == now
    {
        return Some(record.clone());
    }
    let record: SessionRecord = fsutil::read_json(path).ok()?;
    if let Ok(mut cache) = RECORDS.lock() {
        cache.insert(path.to_owned(), (now, record.clone()));
    }
    Some(record)
}

/// Every session, removed ones too (spend), newest first.
#[must_use]
pub fn list(project: &Project) -> Vec<SessionRecord> {
    let mut out: Vec<SessionRecord> = std::fs::read_dir(sessions_dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| read_record(&e.path().join("session.json")))
        .collect();
    out.sort_by(|a: &SessionRecord, b| b.started.total_cmp(&a.started));
    out
}

// ---------------------------------------------------------------------------------------------
// The event log: `events.jsonl`, one object per line. `k` is `agent` (a raw harness line in
// `line`), `user`, `mosim` or `brief`.

/// Appends one entry to the session's log.
pub fn append(project: &Project, id: &str, mut entry: Value) -> Result<()> {
    use std::io::Write as _;
    let dir = session_dir(project, id)?;
    std::fs::create_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    if let Some(obj) = entry.as_object_mut() {
        obj.entry("t").or_insert_with(|| json!(now()));
    }
    let path = dir.join("events.jsonl");
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| mosim_project::Error::io(&path, e))?;
    writeln!(file, "{entry}").map_err(|e| mosim_project::Error::io(&path, e))?;
    Ok(())
}

pub fn append_agent(project: &Project, id: &str, line: &str) -> Result<()> {
    append(project, id, json!({ "k": "agent", "line": slim(line) }))
}

/// Text longer than this inside an agent line is cut when it's logged: an image the agent made
/// or looked at, a huge tool output. The CLI keeps the whole conversation in its own log.
const LONG_TEXT: usize = 16 * 1024;

/// `line` with every long string in it cut short (images left out entirely).
#[must_use]
pub fn slim(line: &str) -> String {
    if line.len() <= LONG_TEXT {
        return line.to_owned();
    }
    match serde_json::from_str::<Value>(line) {
        Ok(mut v) => {
            slim_value(&mut v);
            v.to_string()
        }
        Err(_) => cut(line),
    }
}

fn slim_value(v: &mut Value) {
    match v {
        Value::String(s) if s.len() > LONG_TEXT => *s = cut(s),
        Value::Array(items) => items.iter_mut().for_each(slim_value),
        Value::Object(map) => map.values_mut().for_each(slim_value),
        _ => {}
    }
}

fn cut(s: &str) -> String {
    let mut end = 4096.min(s.len());
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    let head = &s[..end];
    // Base64 (an image) has no spaces: nothing in it is worth keeping.
    let head = if head.contains([' ', '\n']) { head } else { "" };
    format!("{head}… [{} KB left out]", s.len() / 1024)
}

/// Shrinks a log written before agent lines were slimmed. Returns the bytes saved. A log that
/// hasn't grown since it was last slimmed (its size is noted beside it) is left unread.
pub fn slim_log(project: &Project, id: &str) -> Result<u64> {
    let dir = session_dir(project, id)?;
    let path = dir.join("events.jsonl");
    let mark = dir.join("events.slim");
    let Ok(meta) = std::fs::metadata(&path) else {
        return Ok(0);
    };
    let noted = std::fs::read_to_string(&mark)
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok());
    if noted == Some(meta.len()) {
        return Ok(0);
    }
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Ok(0);
    };
    let mut out = String::with_capacity(text.len().min(1 << 20));
    for line in text.lines() {
        let mut entry: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if let Some(Value::String(agent)) = entry.get_mut("line") {
            *agent = slim(agent);
        }
        slim_value(&mut entry);
        out.push_str(&entry.to_string());
        out.push('\n');
    }
    let saved = (text.len() as u64).saturating_sub(out.len() as u64);
    let size = if saved > 0 {
        fsutil::write_atomic(&path, out.as_bytes())?;
        out.len()
    } else {
        text.len()
    };
    if let Err(err) = fsutil::write_atomic(&mark, size.to_string().as_bytes()) {
        tracing::debug!(%err, "could not note a slimmed log");
    }
    Ok(saved)
}

pub fn append_user(project: &Project, id: &str, text: &str) -> Result<()> {
    append(project, id, json!({ "k": "user", "text": text }))
}

/// A Mosim note in the transcript (`tone`: `info`, `good`, `warn`, `bad`).
pub fn append_mosim(project: &Project, id: &str, tone: &str, text: &str) -> Result<()> {
    append(
        project,
        id,
        json!({ "k": "mosim", "tone": tone, "text": text }),
    )
}

/// Where a reader is in a session's `events.jsonl`: the bytes it has taken in so far.
#[derive(Debug, Default, Clone, Copy)]
pub struct LogCursor {
    offset: u64,
}

/// The log lines added since `cursor`, and whether the log started over (it got shorter: it was
/// slimmed or removed), in which case they are all of it and the reader drops what it kept. A
/// line still being written waits for the next read.
pub fn read_log_since(project: &Project, id: &str, cursor: &mut LogCursor) -> (Vec<Value>, bool) {
    use std::io::{Read as _, Seek as _, SeekFrom};
    let Ok(dir) = session_dir(project, id) else {
        return (Vec::new(), false);
    };
    let Ok(mut file) = std::fs::File::open(dir.join("events.jsonl")) else {
        let started_over = cursor.offset > 0;
        cursor.offset = 0;
        return (Vec::new(), started_over);
    };
    let len = file.metadata().map_or(0, |m| m.len());
    let started_over = len < cursor.offset;
    if started_over {
        cursor.offset = 0;
    }
    if len == cursor.offset || file.seek(SeekFrom::Start(cursor.offset)).is_err() {
        return (Vec::new(), started_over);
    }
    let mut buf = Vec::new();
    if file
        .take(len - cursor.offset)
        .read_to_end(&mut buf)
        .is_err()
    {
        return (Vec::new(), started_over);
    }
    // Whole lines only; the last one may be unfinished unless it parses.
    let last = buf.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
    let end = if last == buf.len() || serde_json::from_slice::<Value>(&buf[last..]).is_ok() {
        buf.len()
    } else {
        last
    };
    cursor.offset += end as u64;
    let lines = String::from_utf8_lossy(&buf[..end])
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    (lines, started_over)
}

/// The raw log lines.
#[must_use]
pub fn read_log(project: &Project, id: &str) -> Vec<Value> {
    read_log_since(project, id, &mut LogCursor::default()).0
}

// ---------------------------------------------------------------------------------------------
// Protocol (core brief): `mosim done` ends the work; ending the turn without it means the agent
// waits for the user; `mosim handoff` asks for a fresh session with the handoff note. The command
// writes `ending` in the session folder, and the turn end takes it.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ending {
    Done,
    Handoff,
    Waiting,
}

/// What `mosim done` / `mosim handoff` write into the session folder.
pub fn mark_ending(dir: &Path, ending: Ending) -> std::io::Result<()> {
    let word = match ending {
        Ending::Done => "done",
        Ending::Handoff => "handoff",
        Ending::Waiting => return Ok(()),
    };
    std::fs::write(dir.join("ending"), word)
}

/// How this turn ended, read once: the next turn starts without it.
#[must_use]
pub fn take_ending(dir: &Path) -> Ending {
    let file = dir.join("ending");
    let word = std::fs::read_to_string(&file).unwrap_or_default();
    let _ = std::fs::remove_file(&file);
    match word.trim() {
        "done" => Ending::Done,
        "handoff" => Ending::Handoff,
        _ => Ending::Waiting,
    }
}

/// The question in a waiting turn: its last paragraph, short.
#[must_use]
pub fn question(text: &str) -> String {
    let para = text
        .trim()
        .rsplit("\n\n")
        .next()
        .unwrap_or("")
        .trim()
        .to_owned();
    harness::clip(&para, 400)
}

// ---------------------------------------------------------------------------------------------
// Command guard: a short list of what can't be undone (push, publish, deploy, signing keys).

const BLOCKED: [(&str, &str); 20] = [
    ("git push", "pushes"),
    ("npm publish", "publishes"),
    ("pnpm publish", "publishes"),
    ("yarn publish", "publishes"),
    ("bun publish", "publishes"),
    ("cargo publish", "publishes"),
    ("gh release", "publishes a release"),
    ("firebase deploy", "deploys"),
    ("vercel", "deploys"),
    ("netlify deploy", "deploys"),
    ("wrangler deploy", "deploys"),
    ("fly deploy", "deploys"),
    ("eas submit", "submits to a store"),
    ("mosim publish apply", "publishes"),
    ("mosim publish retry", "publishes"),
    ("security find-generic-password", "reads keychain secrets"),
    ("security find-internet-password", "reads keychain secrets"),
    ("security dump-keychain", "reads keychain secrets"),
    ("security export", "reads keychain secrets"),
    ("keytool", "reads keystores"),
];

/// Signing keys an agent never reads (doc 16: agents prepare, the user signs).
const KEY_FILES: [&str; 6] = [
    ".jks",
    ".keystore",
    ".p12",
    ".pfx",
    ".p8",
    ".mobileprovision",
];

/// Why `command` is blocked, or `None`.
#[must_use]
pub fn blocked_command(command: &str) -> Option<String> {
    // Quotes go first, so a command inside `bash -c "…"` or inline code
    // (`node -e 'execSync("git push")'`) splits out as its own piece.
    let unquoted: String = command
        .chars()
        .map(|c| if c == '"' || c == '\'' { ' ' } else { c })
        .collect();
    // Each piece of a compound command, reduced to the program and its arguments.
    for piece in unquoted.split(['&', '|', ';', '\n', '(', ')', '`', '{', '}']) {
        let piece = command_words(piece).join(" ");
        if piece.is_empty() {
            continue;
        }
        for (prefix, what) in BLOCKED {
            if piece == prefix || piece.starts_with(&format!("{prefix} ")) {
                return Some(format!("`{prefix}` {what}; Mosim never releases"));
            }
        }
        if let Some(key) = piece.split_whitespace().find(|w| {
            let w = w.to_ascii_lowercase();
            KEY_FILES.iter().any(|ext| w.ends_with(ext))
        }) {
            return Some(format!(
                "`{key}` is a signing key; only the user signs builds"
            ));
        }
    }
    None
}

/// Programs that run the rest of their arguments as a command (`sudo git push`).
const WRAPPERS: [&str; 14] = [
    "sudo",
    "doas",
    "env",
    "npx",
    "bunx",
    "command",
    "exec",
    "time",
    "nohup",
    "nice",
    "timeout",
    "xargs",
    "stdbuf",
    "caffeinate",
];

/// Shells whose `-c` (or `/c`, `-Command`) argument is a command line.
const SHELLS: [&str; 9] = [
    "bash",
    "sh",
    "zsh",
    "dash",
    "fish",
    "ksh",
    "cmd",
    "pwsh",
    "powershell",
];

/// One piece of a command line as `program arg…`: leading `VAR=value`, wrappers and shells
/// dropped, the program reduced to its name (`/usr/bin/git` → `git`), and git's global options
/// (`git -C dir push`) removed so the subcommand comes right after `git`.
fn command_words(piece: &str) -> Vec<String> {
    let mut words: Vec<&str> = piece.split_whitespace().collect();
    loop {
        let Some(first) = words.first() else {
            return Vec::new();
        };
        let name = program(first);
        if first.contains('=') && !first.starts_with('-') {
            words.remove(0);
        } else if WRAPPERS.contains(&name.as_str()) || SHELLS.contains(&name.as_str()) {
            words.remove(0);
            // Their own options and values (`-n 5`, `timeout 10`, `bash -lc`, `cmd /c`).
            while words.first().is_some_and(|w| {
                w.starts_with('-')
                    || (w.starts_with('/') && w.len() <= 3)
                    || w.trim_end_matches(['s', 'm', 'h']).parse::<f64>().is_ok()
            }) {
                words.remove(0);
            }
        } else {
            break;
        }
    }
    let mut out: Vec<String> = words.iter().map(|w| (*w).to_owned()).collect();
    out[0] = program(&out[0]);
    if out[0] == "git" {
        // Options sit right after `git`; drop them until the subcommand moves into slot 1.
        while out.len() > 1 && out[1].starts_with('-') {
            let takes_value = matches!(
                out[1].as_str(),
                "-C" | "-c"
                    | "--git-dir"
                    | "--work-tree"
                    | "--namespace"
                    | "--exec-path"
                    | "--config-env"
            );
            out.remove(1);
            if takes_value && out.len() > 1 {
                out.remove(1);
            }
        }
    }
    out
}

/// A program's name from how it was called: no folder, no Windows extension, lower case.
fn program(word: &str) -> String {
    let base = word
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(word)
        .to_lowercase();
    for ext in [".exe", ".cmd", ".bat"] {
        if let Some(stem) = base.strip_suffix(ext) {
            return stem.to_owned();
        }
    }
    base
}

/// Permission rules for a session: Mosim's CLI and the game's own scripts run without asking;
/// release commands never do.
#[must_use]
pub fn permission_rules() -> (Vec<String>, Vec<String>) {
    let allow = [
        "Bash(mosim:*)",
        "Bash(npm run:*)",
        "Bash(npm test:*)",
        "Bash(npx tsc:*)",
        "Bash(npx vitest:*)",
        "Bash(node:*)",
        "Bash(bun:*)",
        "Bash(git status:*)",
        "Bash(git diff:*)",
        "Bash(git log:*)",
        "Bash(ls:*)",
        "Bash(cat:*)",
        "Bash(grep:*)",
        "Bash(rg:*)",
        "Bash(find:*)",
        "Bash(mkdir:*)",
        "Bash(ffmpeg:*)",
        "Bash(curl:*)",
        // Intake's search job finds gameplay videos; nothing is downloaded until the user says yes.
        "WebSearch",
    ]
    .map(str::to_owned)
    .to_vec();
    let mut deny: Vec<String> = crate::install::DENY_READ
        .iter()
        .chain(&crate::install::DENY_RELEASE)
        .map(|s| (*s).to_owned())
        .collect();
    deny.extend(
        [
            "Bash(cargo publish:*)",
            "Bash(gh release:*)",
            "Bash(gh pr create:*)",
            "Bash(wrangler deploy:*)",
            "Bash(fly deploy:*)",
            "Bash(eas submit:*)",
            "Bash(git remote:*)",
            "Read(./.mosim/local/keys*)",
        ]
        .map(str::to_owned),
    );
    (allow, deny)
}

// ---------------------------------------------------------------------------------------------
// Snapshots: files as they were before each turn changed them, for undo.

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Manifest {
    /// `(project-relative path, existed before)`.
    files: Vec<(String, bool)>,
}

fn snap_dir(project: &Project, id: &str, turn: u32) -> Result<PathBuf> {
    Ok(session_dir(project, id)?
        .join("snapshots")
        .join(turn.to_string()))
}

/// Keeps `rel` as it is now for turn `turn`, once per turn. Paths outside the project or under
/// `.mosim/local` are skipped.
pub fn snapshot(project: &Project, id: &str, turn: u32, rel: &str) -> Result<bool> {
    let rel = rel.trim_start_matches("./").replace('\\', "/");
    if rel.is_empty() || rel.starts_with(".mosim/local/") || rel.starts_with("..") {
        return Ok(false);
    }
    let Ok(abs) = fsutil::join_inside(project.root(), &rel) else {
        return Ok(false);
    };
    let dir = snap_dir(project, id, turn)?;
    let manifest_path = dir.join("manifest.json");
    let mut manifest: Manifest = fsutil::read_json(&manifest_path).unwrap_or_default();
    if manifest.files.iter().any(|(p, _)| *p == rel) {
        return Ok(false);
    }
    let existed = abs.is_file();
    if existed {
        let to = dir.join("files").join(&rel);
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent).map_err(|e| mosim_project::Error::io(parent, e))?;
        }
        std::fs::copy(&abs, &to).map_err(|e| mosim_project::Error::io(&abs, e))?;
    }
    manifest.files.push((rel, existed));
    fsutil::write_json(&manifest_path, &manifest)?;
    Ok(true)
}

/// Snapshots `path` for the session's current turn: what `mosim session snapshot` (the
/// pre-write hook) calls. Returns the project-relative path when it was kept.
pub fn snapshot_current(project: &Project, id: &str, path: &str) -> Result<Option<String>> {
    let record = load(project, id)?;
    let Some(rel) = relative_path(project, path) else {
        return Ok(None);
    };
    Ok(snapshot(project, id, record.turns + 1, &rel)?.then_some(rel))
}

/// Turns that have snapshots, oldest first.
#[must_use]
pub fn snapshot_turns(project: &Project, id: &str) -> Vec<u32> {
    let Ok(dir) = session_dir(project, id) else {
        return Vec::new();
    };
    let mut turns: Vec<u32> = std::fs::read_dir(dir.join("snapshots"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_str()?.parse().ok())
        .collect();
    turns.sort_unstable();
    turns
}

/// Puts back every file the session changed from turn `from` on (all turns when `None`).
/// Files the session created are removed. Returns the restored paths.
pub fn undo(project: &Project, id: &str, from: Option<u32>) -> Result<Vec<String>> {
    let mut restored = Vec::new();
    let turns: Vec<u32> = snapshot_turns(project, id)
        .into_iter()
        .filter(|t| from.is_none_or(|f| *t >= f))
        .collect();
    // Newest first, so the oldest snapshot of a file wins.
    for turn in turns.into_iter().rev() {
        let dir = snap_dir(project, id, turn)?;
        let manifest: Manifest = fsutil::read_json(&dir.join("manifest.json")).unwrap_or_default();
        for (rel, existed) in manifest.files {
            let abs = fsutil::join_inside(project.root(), &rel)?;
            let changed = if existed {
                let bytes = std::fs::read(dir.join("files").join(&rel))
                    .map_err(|e| mosim_project::Error::io(&abs, e))?;
                let differs = std::fs::read(&abs).ok().as_deref() != Some(bytes.as_slice());
                if differs {
                    fsutil::write_atomic(&abs, &bytes)?;
                }
                differs
            } else if abs.is_file() {
                std::fs::remove_file(&abs).map_err(|e| mosim_project::Error::io(&abs, e))?;
                true
            } else {
                false
            };
            if changed && !restored.contains(&rel) {
                restored.push(rel);
            }
        }
        std::fs::remove_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    }
    Ok(restored)
}

/// A file path from a tool's input, made project-relative.
#[must_use]
pub fn relative_path(project: &Project, path: &str) -> Option<String> {
    let p = Path::new(path);
    if p.is_absolute() {
        fsutil::relative_slash(project.root(), p)
    } else {
        Some(path.trim_start_matches("./").replace('\\', "/"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comments_go_with_the_message_that_keeps_their_tag() {
        let (_dir, project) = project();
        set_comment(&project, "s1", 1, Some("Comment 1 is on the Buy button.")).unwrap();
        set_comment(&project, "s1", 2, Some("Comment 2 is on the title.")).unwrap();
        set_comment(&project, "s1", 3, Some("Comment 3 is on the coin.")).unwrap();
        set_comment(&project, "s1", 3, None).unwrap();
        let dir = session_dir(&project, "s1").unwrap();
        let sent = take_comments(&dir, "[Comment 2] make these better").unwrap();
        assert_eq!(sent, "Comment 2 is on the title.");
        assert_eq!(take_comments(&dir, "[Comment 1]"), None);
    }

    #[test]
    fn references_go_with_the_message_that_keeps_their_tag() {
        let (_dir, project) = project();
        set_comment(&project, "s1", 1, Some("Ref 1: two board items.")).unwrap();
        set_comment(&project, "s1", 2, Some("Comment 2 is on the title.")).unwrap();
        let dir = session_dir(&project, "s1").unwrap();
        let sent = take_comments(&dir, "link [Ref 1] to these").unwrap();
        assert_eq!(sent, "Ref 1: two board items.");
    }

    fn project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        (dir, project)
    }

    #[test]
    fn guards_release_commands() {
        assert!(blocked_command("cat android/upload.JKS").is_some());
        assert!(blocked_command("security find-generic-password -s play").is_some());
        assert!(blocked_command("mosim publish apply --yes").is_some());
        assert!(blocked_command("mosim build run android --profile release").is_none());
        assert!(blocked_command("git push origin main").is_some());
        assert!(blocked_command("npm test && git  push").is_some());
        assert!(blocked_command("CI=1 npm publish").is_some());
        assert!(blocked_command("npx vercel --prod").is_some());
        assert!(blocked_command("git status").is_none());
        assert!(blocked_command("npm run build").is_none());
        assert!(blocked_command("echo pushing").is_none());
    }

    #[test]
    fn guard_sees_through_wrappers() {
        for cmd in [
            "git -C ../game push",
            "git -c user.name=x --no-pager push origin",
            "/usr/bin/git push",
            r"C:\Program\Git\bin\git.exe push",
            "bash -c \"git push\"",
            "bash -lc 'cd x && git push'",
            "sh -c 'npm publish'",
            "cmd /c git push",
            "timeout 30 git push",
            "nice -n 5 git push",
            "env -i HOME=/tmp git push",
            "node -e \"require('child_process').execSync('git push')\"",
            "$(git push)",
            "{ git push; }",
        ] {
            assert!(blocked_command(cmd).is_some(), "not blocked: {cmd}");
        }
        for cmd in [
            "git commit -m \"fix push bug\"",
            "git log --grep push",
            "git -C ../game status",
            "bash scripts/test.sh",
            "echo \"git push later\"",
            "timeout 30 npm test",
            "node scripts/build.mjs",
        ] {
            assert!(blocked_command(cmd).is_none(), "blocked by mistake: {cmd}");
        }
    }

    #[test]
    fn incremental_log_reads_equal_a_full_read() {
        let (_dir, project) = project();
        let id = new_id();
        let mut cursor = LogCursor::default();
        let mut seen = Vec::new();
        for i in 0..5 {
            append_user(&project, &id, &format!("message {i}")).unwrap();
            let (more, started_over) = read_log_since(&project, &id, &mut cursor);
            assert!(!started_over);
            seen.extend(more);
            assert_eq!(seen, read_log(&project, &id));
        }
        // A line still being written waits; a finished one without its newline counts.
        let path = session_dir(&project, &id).unwrap().join("events.jsonl");
        let mut text = std::fs::read_to_string(&path).unwrap();
        text.push_str("{\"k\":\"user\",\"te");
        std::fs::write(&path, &text).unwrap();
        assert_eq!(read_log_since(&project, &id, &mut cursor).0.len(), 0);
        text.truncate(text.len() - "{\"k\":\"user\",\"te".len());
        text.push_str("{\"k\":\"user\",\"text\":\"last\"}");
        std::fs::write(&path, &text).unwrap();
        let (more, _) = read_log_since(&project, &id, &mut cursor);
        assert_eq!(more.len(), 1);
        seen.extend(more);
        assert_eq!(seen, read_log(&project, &id));
        // A log that got shorter starts over.
        std::fs::write(&path, "{\"k\":\"user\",\"text\":\"only\"}\n").unwrap();
        let (all, started_over) = read_log_since(&project, &id, &mut cursor);
        assert!(started_over);
        assert_eq!(all, read_log(&project, &id));
    }

    #[test]
    fn list_sees_a_record_saved_again() {
        let (_dir, project) = project();
        let mut record = SessionRecord {
            id: new_id(),
            started: now(),
            cost: 0.1,
            ..SessionRecord::default()
        };
        save(&project, &record).unwrap();
        assert!((list(&project)[0].cost - 0.1).abs() < 1e-9);
        // Same size, saved at once: still read again.
        record.cost = 0.2;
        save(&project, &record).unwrap();
        assert!((list(&project)[0].cost - 0.2).abs() < 1e-9);
    }

    #[test]
    fn records_and_undo() {
        let (_dir, project) = project();
        let id = new_id();
        let record = SessionRecord {
            id: id.clone(),
            section: "ui".into(),
            job: "tweak".into(),
            started: now(),
            cost: 0.5,
            ..SessionRecord::default()
        };
        save(&project, &record).unwrap();
        assert_eq!(list(&project)[0].id, id);
        append_user(&project, &id, "bigger title").unwrap();
        assert_eq!(read_log(&project, &id).len(), 1);
        let image = "A".repeat(LONG_TEXT * 4);
        append_agent(
            &project,
            &id,
            &json!({ "data": image, "ok": 1 }).to_string(),
        )
        .unwrap();
        let logged = read_log(&project, &id)[1]["line"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(
            logged.len() < 200 && logged.contains("KB left out"),
            "{logged}"
        );

        let file = project.root().join(".mosim/content/ui/a.json");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "old").unwrap();
        assert!(snapshot(&project, &id, 1, ".mosim/content/ui/a.json").unwrap());
        assert!(!snapshot(&project, &id, 1, ".mosim/content/ui/a.json").unwrap());
        assert!(snapshot(&project, &id, 1, ".mosim/content/ui/new.json").unwrap());
        std::fs::write(&file, "new").unwrap();
        std::fs::write(project.root().join(".mosim/content/ui/new.json"), "{}").unwrap();
        // A second turn changes it again.
        assert!(snapshot(&project, &id, 2, ".mosim/content/ui/a.json").unwrap());
        std::fs::write(&file, "newer").unwrap();

        let restored = undo(&project, &id, Some(2)).unwrap();
        assert_eq!(restored, vec![".mosim/content/ui/a.json"]);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "new");
        undo(&project, &id, None).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "old");
        assert!(!project.root().join(".mosim/content/ui/new.json").exists());
        assert_eq!(snapshot_turns(&project, &id), Vec::<u32>::new());
    }
}
