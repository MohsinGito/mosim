//! The session runner (docs 10, 11): runs an agent CLI's own interactive screen in the
//! session's terminal (`s-<id>`, see `pty.rs`) through its [`Harness`], reads the CLI's hooks
//! (`hooks.jsonl`) and tails its session log into `events.jsonl`, snapshots files before they
//! change, builds the game once when the agent says `mosim done` after changing its code (a
//! failed build goes back to the agent once), closes the CLI of a session that ended (or sat idle
//! for a while: a reply resumes the conversation), and enforces budgets. It never picks a model:
//! a job runs as a role, and Settings says which agent CLI fills it.
//!
//! Nothing here knows a CLI's flags, hooks or log format: that is the harness's job.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Read as _, Seek as _, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use base64::Engine as _;
use mosim_engine::brief::{self, Brief, BriefContext, BriefRequest};
use mosim_engine::checks::{CheckKind, CheckStatus};
use mosim_engine::prompts;
use mosim_engine::releases::edit;
use mosim_engine::sessions::harness::{self, AgentEvent, Harness, Launch, Spend, TurnEnd, Usage};
use mosim_engine::sessions::{self, Ending, SessionRecord, SessionStatus, cost, transcript};
use mosim_engine::settings::{BudgetAction, Settings};
use mosim_project::Project;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::handlers::blocking;
use super::project::ProjectHandle;
use super::pty::{Keys, PtyInfo, PtySpawn};
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{
    ProjectRef, RpcErrorCode, SessionCommentParams, SessionContext, SessionIdParams,
    SessionReplyParams, SessionStartParams, SessionUndoParams,
};

/// What a new session is for. `extra` is appended to the first message (handoff notes).
#[derive(Debug, Clone, Default)]
pub struct SessionSpec {
    pub request: BriefRequest,
    pub title: Option<String>,
    pub task: Option<String>,
    pub item: Option<String>,
    /// The version of the item it makes (see `SessionRecord::version`).
    pub version: Option<u32>,
    /// The release task it makes something for from another tab (see `SessionRecord::for_task`).
    pub for_task: Option<String>,
    pub parent: Option<String>,
    pub spawned_by: Option<String>,
    pub extra: Option<String>,
    /// Open the terminal and wait for the user to type.
    pub idle: bool,
    /// A media job (`image`, `video`, `sound`): the agent picked for it in Settings · Agent runs
    /// it instead of the role's.
    pub media: Option<String>,
}

/// The brief a session started with, kept for resumes (`brief.json`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct SavedBrief {
    system: String,
    message: String,
    #[serde(default)]
    request: BriefRequest,
}

/// Where the runner is in a CLI's session log, kept in `tail.json` so a resumed process goes
/// on from there instead of counting the old lines again.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Tail {
    log: Option<PathBuf>,
    offset: u64,
    /// The last usage seen per key, so repeats and running totals count once.
    seen: HashMap<String, Usage>,
    /// How far each side log (a subagent's transcript) was read.
    side: BTreeMap<PathBuf, u64>,
    /// Spend keys already counted.
    spent: HashSet<String>,
    /// The last cost the CLI itself reported for its conversation ([`AgentEvent::CliCost`]).
    cli_cost: Option<f64>,
    /// The cost the CLI reported per request ([`AgentEvent::Usage`]'s `cost`), so a repeat
    /// adds only what changed.
    costs: HashMap<String, f64>,
}

/// A session with a process (or between turns, about to get one).
pub(super) struct Live {
    project: String,
    harness: &'static dyn Harness,
    record: Mutex<SessionRecord>,
    /// The CLI's process (in the session's terminal) while it runs.
    pid: Mutex<Option<u32>>,
    /// Bumped per process, so an old process's exit is ignored.
    generation: AtomicU64,
    stopping: AtomicBool,
    /// How far `hooks.jsonl` was read.
    hooks_offset: Mutex<u64>,
    tail: Mutex<Tail>,
    /// When the current process started: a log it writes is newer (see [`Harness::find_log`]).
    spawned: Mutex<Option<SystemTime>>,
    /// Tokens since the last turn end, already in the record (counted as they streamed).
    turn_usage: Mutex<Usage>,
    /// What those tokens cost, already in the record.
    turn_cost: Mutex<f64>,
    /// The last turn's context size, for handoffs.
    last_context: AtomicU64,
    /// The turn's last text, for turn ends that carry none.
    last_text: Mutex<String>,
    /// Messages the user sent while Mosim checked the turn: they go in when the checks end.
    queued: Mutex<Vec<String>>,
    /// Values the user set by hand in files this session touched (doc 25 Part D), by hand-edit
    /// id: one line each, typed with the session's next input.
    notices: Mutex<Vec<(String, String)>>,
    /// The failed build was sent back to the agent once already (see [`Daemon::after_checks`]).
    nudged: AtomicBool,
    /// When [`Daemon::find_log`] last looked for the CLI's log.
    last_find: Mutex<Option<Instant>>,
    /// Held while checking for the CLI and starting it again, so two asks at once start one.
    waking: tokio::sync::Mutex<()>,
}

impl Live {
    fn new(project: &str, harness: &'static dyn Harness, record: SessionRecord) -> Self {
        Self {
            project: project.to_owned(),
            harness,
            record: Mutex::new(record),
            pid: Mutex::new(None),
            generation: AtomicU64::new(0),
            stopping: AtomicBool::new(false),
            hooks_offset: Mutex::new(0),
            tail: Mutex::new(Tail::default()),
            spawned: Mutex::new(None),
            turn_usage: Mutex::new(Usage::default()),
            turn_cost: Mutex::new(0.0),
            last_context: AtomicU64::new(0),
            last_text: Mutex::new(String::new()),
            queued: Mutex::new(Vec::new()),
            notices: Mutex::new(Vec::new()),
            nudged: AtomicBool::new(false),
            last_find: Mutex::new(None),
            waking: tokio::sync::Mutex::new(()),
        }
    }

    /// Takes the pending hand-edit notices, as one line.
    fn take_notices(&self) -> Option<String> {
        let notices = std::mem::take(&mut *self.notices.lock().expect("notices lock poisoned"));
        (!notices.is_empty()).then(|| {
            notices
                .into_iter()
                .map(|(_, line)| line)
                .collect::<Vec<_>>()
                .join(" ")
        })
    }

    fn record(&self) -> SessionRecord {
        self.record.lock().expect("record lock poisoned").clone()
    }

    fn update<T>(&self, f: impl FnOnce(&mut SessionRecord) -> T) -> T {
        let mut r = self.record.lock().expect("record lock poisoned");
        let out = f(&mut r);
        r.updated = sessions::now();
        out
    }

    fn running(&self) -> bool {
        self.pid.lock().expect("pid lock poisoned").is_some()
    }
}

/// The new complete lines of a file from `offset`, and the offset after them (a line still
/// being written waits for the next read).
fn read_lines(path: &Path, offset: u64) -> (Vec<String>, u64) {
    let Ok(mut file) = std::fs::File::open(path) else {
        return (Vec::new(), offset);
    };
    let len = file.metadata().map_or(0, |m| m.len());
    // A file that shrank was rewritten: start over.
    let offset = if len < offset { 0 } else { offset };
    if len == offset || file.seek(SeekFrom::Start(offset)).is_err() {
        return (Vec::new(), offset);
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return (Vec::new(), offset);
    }
    let Some(end) = buf.iter().rposition(|&b| b == b'\n') else {
        return (Vec::new(), offset);
    };
    let lines = String::from_utf8_lossy(&buf[..end])
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(str::to_owned)
        .collect();
    (lines, offset + end as u64 + 1)
}

/// What a usage report adds: the growth since the key's last report, or all of it when the
/// count started over (a new process).
fn usage_delta(before: Option<Usage>, now: Usage) -> Usage {
    let Some(b) = before else {
        return now;
    };
    if now.input < b.input || now.output < b.output || now.cache_read < b.cache_read {
        return now;
    }
    Usage {
        input: now.input - b.input,
        output: now.output - b.output,
        cache_read: now.cache_read - b.cache_read,
        cache_write: now.cache_write.saturating_sub(b.cache_write),
    }
}

/// The last lines a terminal showed, without colours: why a CLI exited.
fn screen_tail(bytes: &[u8]) -> String {
    let text = super::procs::strip_ansi(&String::from_utf8_lossy(bytes));
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.trim().is_empty() && !l.contains("[process exited]"))
        .collect();
    lines[lines.len().saturating_sub(6)..].join("\n")
}

fn load_tail(dir: &Path) -> Tail {
    std::fs::read_to_string(dir.join("tail.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save_tail(dir: &Path, tail: &Tail) {
    let _ = mosim_project::fsutil::write_json(&dir.join("tail.json"), tail);
}

/// What the session runner's worker processes, in order. Readers, timers and blocking work post
/// here instead of calling back into the runner, so no task ever spawns a task of its own type.
#[derive(Debug)]
pub enum RunnerEvent {
    /// Read the session's new hook calls and log lines (its tail timer).
    Poll { id: String, generation: u64 },
    Exit {
        id: String,
        generation: u64,
        code: Option<u32>,
    },
    /// The game's build after a `mosim done` turn finished (`problems`: what broke).
    Checked {
        id: String,
        problems: Vec<String>,
        /// Values the user set by hand that this session changed (doc 25 Part D): the user
        /// decides in Review, the agent isn't told.
        hand: Vec<String>,
    },
    /// A paid call made for a session (`gen.run`): added to its cost.
    Spend {
        project: String,
        id: String,
        spend: Spend,
    },
}

/// Every live session, plus the publish throttle.
#[derive(Default)]
pub struct Sessions {
    live: Mutex<HashMap<String, Arc<Live>>>,
    pending: Mutex<HashSet<String>>,
    events: Mutex<Option<tokio::sync::mpsc::UnboundedSender<RunnerEvent>>>,
    /// How long a CLI waiting for the user sits idle before it is closed (milliseconds; 0: the
    /// default [`IDLE_CLOSE`]).
    idle_close_ms: AtomicU64,
}

impl Sessions {
    fn idle_close(&self) -> Duration {
        match self.idle_close_ms.load(Ordering::Relaxed) {
            0 => IDLE_CLOSE,
            ms => Duration::from_millis(ms),
        }
    }

    /// Posts an event for the runner's worker.
    pub fn post(&self, event: RunnerEvent) {
        if let Some(tx) = &*self.events.lock().expect("events lock poisoned") {
            let _ = tx.send(event);
        }
    }

    /// The items (`route:<source>`, `answer:economy`) of a section's sessions still working.
    pub fn active_items(&self, project: &str, section: &str) -> Vec<String> {
        self.live
            .lock()
            .expect("sessions lock poisoned")
            .values()
            .filter_map(|l| {
                let r = l.record();
                (l.project == project && r.section == section && r.status.is_active())
                    .then_some(r.item)
                    .flatten()
            })
            .collect()
    }

    fn get(&self, id: &str) -> Option<Arc<Live>> {
        self.live
            .lock()
            .expect("sessions lock poisoned")
            .get(id)
            .cloned()
    }

    /// Kills every agent process (daemon shutdown).
    pub fn kill_all(&self) {
        for live in self.live.lock().expect("sessions lock poisoned").values() {
            live.stopping.store(true, Ordering::SeqCst);
            if let Some(pid) = live.pid.lock().expect("pid lock poisoned").take() {
                super::procs::kill_tree(pid);
            }
        }
    }

    /// A project's sessions whose agent may be writing files: running, checking, or with the
    /// CLI open in its terminal.
    fn working(&self, project: &str) -> Vec<Arc<Live>> {
        let mut list: Vec<Arc<Live>> = self
            .live
            .lock()
            .expect("sessions lock poisoned")
            .values()
            .filter(|l| l.project == project && (l.record().status.is_active() || l.running()))
            .cloned()
            .collect();
        list.sort_by_key(|l| std::cmp::Reverse(l.record().updated.to_bits()));
        list
    }

    /// The session a disk change to `files` (relative to the root) is put down to: one that
    /// touched them, else the most recently active one. `None` when no agent is working (the
    /// user's own editor, git).
    pub(crate) fn agent_for(&self, project: &str, files: &[String]) -> Option<super::hand::Who> {
        let working = self.working(project);
        let who = |l: &Arc<Live>| {
            let r = l.record();
            super::hand::Who {
                session: r.id,
                task: r.task,
            }
        };
        working
            .iter()
            .find(|l| {
                let r = l.record();
                files.iter().any(|f| r.touched.contains(f))
            })
            .or_else(|| working.first())
            .map(who)
    }

    /// Files that changed on disk while exactly one agent of the project is mid-turn are its
    /// work, however it wrote them (a script, a build step), so its task's Made tab shows them.
    /// The session's id when it gained some.
    pub(crate) fn note_writes(&self, handle: &ProjectHandle, files: &[String]) -> Option<String> {
        let mid_turn: Vec<Arc<Live>> = self
            .working(&handle.id)
            .into_iter()
            .filter(|l| l.record().status == SessionStatus::Running)
            .collect();
        let [live] = mid_turn.as_slice() else {
            return None;
        };
        let root = handle.root();
        let new: Vec<&String> = {
            let r = live.record();
            files
                .iter()
                .filter(|f| !r.touched.contains(f) && root.join(f.as_str()).is_file())
                .collect()
        };
        if new.is_empty() {
            return None;
        }
        live.update(|r| r.touched.extend(new.into_iter().cloned()));
        let record = live.record();
        if let Err(err) = sessions::save(&handle.project(), &record) {
            tracing::warn!(%err, session = record.id, "could not save session");
        }
        Some(record.id)
    }

    /// Ids of a project's sessions that are running or checking.
    pub fn active(&self, project: &str) -> Vec<String> {
        self.live
            .lock()
            .expect("sessions lock poisoned")
            .iter()
            .filter(|(_, l)| l.project == project && l.record().status.is_active())
            .map(|(id, _)| id.clone())
            .collect()
    }
}

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    rpc_error(RpcErrorCode::Invalid, msg)
}

/// One line for a Mosim note: the note itself when short, else its first line and where the
/// The longest message the terminal shows whole (doc 31); a longer one shows its first line.
const SHORT_LINE: usize = 120;

/// Where the user is in Mosim (`.mosim/local/here.json`), for CLIs without a prompt hook.
fn here_line(project: &Project) -> Option<String> {
    let text = std::fs::read_to_string(project.local_dir().join("here.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let line = value.get("line")?.as_str()?.trim();
    (!line.is_empty()).then(|| line.to_owned())
}

/// rest is (`.mosim/local/notes/<session>-<n>.md`).
fn mosim_line(project: &Project, id: &str, text: &str) -> String {
    let text = text.trim();
    if !text.contains('\n') && text.len() <= prompts::note::LINE_MAX {
        return text.to_owned();
    }
    let dir = project.root().join(".mosim/local/notes");
    let n = std::fs::read_dir(&dir).map_or(0, |d| {
        d.filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().starts_with(id))
            .count()
    }) + 1;
    let rel = format!(".mosim/local/notes/{id}-{n}.md");
    if let Err(err) = std::fs::create_dir_all(&dir)
        .and_then(|()| std::fs::write(project.root().join(&rel), format!("{text}\n")))
    {
        tracing::warn!(%err, "could not write a session note; typing it whole");
        return text.replace('\n', " ");
    }
    let first = text
        .lines()
        .next()
        .unwrap_or_default()
        .trim()
        .trim_end_matches(':');
    let first = harness::clip(first, prompts::note::LINE_MAX / 2);
    prompts::note::pointer(&first, &rel)
}

/// A release task's build session (the ones the Board runs).
fn is_build_task(record: &SessionRecord) -> bool {
    record.task.is_some() && record.section == "release" && record.job.starts_with("build")
}

/// The open blockers of a build session's task.
fn task_blockers(
    project: &mosim_project::Project,
    record: &SessionRecord,
) -> Vec<mosim_engine::releases::Blocker> {
    if !is_build_task(record) {
        return Vec::new();
    }
    record
        .task
        .as_deref()
        .and_then(|t| mosim_engine::releases::load_task(project, t).ok())
        .map(|t| t.blocked)
        .unwrap_or_default()
}

/// Handoffs in a row before the session waits for the user instead of starting another.
const MAX_HANDOFFS: usize = 3;

fn handoff_note(project: &mosim_project::Project, id: &str) -> Option<String> {
    sessions::session_dir(project, id)
        .ok()
        .and_then(|d| std::fs::read_to_string(d.join("handoff.md")).ok())
}

/// How many handoffs led to this session: parents that wrote a note.
fn handoff_depth(project: &mosim_project::Project, record: &SessionRecord) -> usize {
    let mut depth = 0;
    let mut parent = record.parent.clone();
    while let Some(id) = parent {
        let Ok(p) = sessions::load(project, &id) else {
            break;
        };
        let handed_off = handoff_note(project, &id).is_some_and(|n| !n.trim().is_empty());
        if !handed_off || depth > MAX_HANDOFFS {
            break;
        }
        depth += 1;
        parent = p.parent;
    }
    depth
}

/// The pre-write snapshot hook: the running `mosim` binary's `session snapshot` (none when
/// the daemon isn't the `mosim` binary, as in tests; stream snapshots cover that).
fn snapshot_hook() -> Option<String> {
    mosim_hook("snapshot")
}

/// The pre-shell release guard hook: `session guard`, which blocks a release command before
/// it runs (same rule as above for tests; the stream check still stops the session).
fn guard_hook() -> Option<String> {
    mosim_hook("guard")
}

fn mosim_hook(command: &str) -> Option<String> {
    let exe = mosim_exe()?;
    Some(format!("\"{}\" session {command}", exe.display()))
}

/// `mosim session hook` as argv, which the harness registers for its CLI's events.
fn hook_argv() -> Option<Vec<String>> {
    let exe = mosim_exe()?;
    Some(vec![
        exe.display().to_string(),
        "session".into(),
        "hook".into(),
    ])
}

/// The running binary when it is `mosim` (not in tests).
fn mosim_exe() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    (exe.file_stem()?.to_str()? == "mosim").then_some(exe)
}

/// A session's terminal.
fn pty_id(session: &str) -> String {
    format!("s-{session}")
}

/// How often a session's hooks and log are read while its agent works.
const POLL: Duration = Duration::from_millis(250);

/// Between turns (the CLI open, waiting) nothing streams: it is read this often.
const POLL_IDLE: Duration = Duration::from_secs(2);

/// How long a CLI that waits for the user (or was opened for them to type) sits with no turn
/// running and no input before it is closed. A reply resumes the conversation.
const IDLE_CLOSE: Duration = Duration::from_secs(600);

/// A session that ended keeps its CLI this long, so the last hook calls (the turn's final cost)
/// are read before it closes.
const CLOSE_GRACE: Duration = Duration::from_secs(3);

/// Looking for a CLI's log that isn't there yet: every poll for this long after the CLI
/// started, then this rarely (an idle CLI writes none until the user types).
const FIND_LOG_FAST: Duration = Duration::from_secs(120);
const FIND_LOG_SLOW: Duration = Duration::from_secs(15);

/// `PATH` with the running `mosim` binary's folder first, so agents can call `mosim …`, then
/// the agent CLI's own folder and the usual bin folders (a Node-based CLI needs `node`, and an
/// app opened from the Finder gets a short `PATH`).
fn agent_path(program: &str) -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    let old = std::env::var_os("PATH").unwrap_or_default();
    let mut parts = vec![dir.to_owned()];
    if let Some(cli_dir) = std::path::Path::new(program).parent()
        && cli_dir.is_absolute()
    {
        parts.push(cli_dir.to_owned());
    }
    parts.extend(std::env::split_paths(&old));
    for extra in harness::bin_dirs() {
        if extra.is_dir() && !parts.contains(&extra) {
            parts.push(extra);
        }
    }
    std::env::join_paths(parts)
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

fn first_line(text: &str) -> String {
    harness::clip(
        text.lines().find(|l| !l.trim().is_empty()).unwrap_or(""),
        80,
    )
}

impl Daemon {
    /// How long a CLI waiting for the user may sit idle before it closes (the default is ten
    /// minutes; tests set it short).
    pub fn set_agent_idle_close(&self, after: Duration) {
        let ms = u64::try_from(after.as_millis()).unwrap_or(u64::MAX).max(1);
        self.sessions.idle_close_ms.store(ms, Ordering::Relaxed);
    }

    /// Starts the runner's worker (once, inside a Tokio runtime). It holds the daemon weakly.
    pub fn start_runner(self: &Arc<Self>) {
        let mut events = self.sessions.events.lock().expect("events lock poisoned");
        if events.is_some() || tokio::runtime::Handle::try_current().is_err() {
            return;
        }
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        *events = Some(tx);
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            while let Some(event) = rx.recv().await {
                let Some(daemon) = weak.upgrade() else {
                    return;
                };
                daemon.on_event(event).await;
            }
        });
    }

    async fn on_event(self: &Arc<Self>, event: RunnerEvent) {
        if let RunnerEvent::Spend { project, id, spend } = event {
            self.on_spend(&project, &id, spend).await;
            return;
        }
        let id = match &event {
            RunnerEvent::Poll { id, .. }
            | RunnerEvent::Exit { id, .. }
            | RunnerEvent::Checked { id, .. } => id.clone(),
            RunnerEvent::Spend { .. } => return,
        };
        let Some(live) = self.sessions.get(&id) else {
            return;
        };
        let Ok(handle) = self.project(&live.project) else {
            return;
        };
        let current = live.generation.load(Ordering::SeqCst);
        match event {
            RunnerEvent::Poll { generation, .. } if generation == current => {
                self.drain(&handle, &live).await;
            }
            RunnerEvent::Exit {
                generation, code, ..
            } => {
                self.on_exit(&handle, &live, generation, code).await;
            }
            RunnerEvent::Checked { problems, hand, .. } => {
                self.note_hand_conflicts(&handle, &live, &hand).await;
                self.after_checks(&handle, &live, problems).await;
            }
            _ => {}
        }
    }

    /// The values the user set by hand that this session changed (doc 25 Part D): named in its
    /// transcript; the user chooses in Review (or Play's inspector).
    async fn note_hand_conflicts(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        hand: &[String],
    ) {
        if hand.is_empty() {
            return;
        }
        let place = if live.record().task.is_some() {
            "the task's Review"
        } else {
            "Play's inspector"
        };
        Self::note(
            handle,
            &live.record().id,
            "warn",
            &format!(
                "Agent changed {} you set by hand: {} · choose in {place}",
                if hand.len() == 1 { "a value" } else { "values" },
                hand.join(", ")
            ),
        );
        self.publish_parts(handle, &["hand", "edits", "releases"])
            .await;
    }

    /// Adds a paid call to a session: through the live session when it has one (so its
    /// record stays the one in memory), else straight to the saved record.
    async fn on_spend(self: &Arc<Self>, project: &str, id: &str, spend: Spend) {
        let Ok(handle) = self.project(project) else {
            return;
        };
        if let Some(live) = self.sessions.get(id)
            && live.project == project
            && let Ok(dir) = sessions::session_dir(&handle.project(), id)
        {
            self.on_agent_event(&handle, &live, &dir, AgentEvent::Spend(spend))
                .await;
            Self::persist(&handle, &live);
        } else {
            let p = handle.project();
            let Ok(mut record) = sessions::load(&p, id) else {
                return;
            };
            record.cost += spend.usd;
            if let Some(f) = &spend.file
                && !record.touched.contains(f)
            {
                record.touched.push(f.clone());
            }
            record.updated = sessions::now();
            if let Err(err) = sessions::save(&p, &record) {
                tracing::warn!(%err, session = id, "could not save spend");
            }
            let _ = sessions::append(
                &p,
                id,
                serde_json::json!({
                    "k": "spend", "source": spend.source, "usd": spend.usd,
                    "estimated": spend.estimated, "detail": spend.detail,
                }),
            );
        }
        self.publish_session(project, id);
    }

    /// Reports a paid call made for session `id` (see [`RunnerEvent::Spend`]).
    pub(crate) fn report_spend(&self, project: &str, id: &str, spend: Spend) {
        self.sessions.post(RunnerEvent::Spend {
            project: project.to_owned(),
            id: id.to_owned(),
            spend,
        });
    }

    // -----------------------------------------------------------------------------------------
    // Publishing

    /// Re-publishes a session's transcript and the session list, at most every 100 ms.
    pub(crate) fn publish_session(self: &Arc<Self>, project: &str, id: &str) {
        let key = format!("{project}\n{id}");
        if !self
            .sessions
            .pending
            .lock()
            .expect("pending lock poisoned")
            .insert(key.clone())
        {
            return;
        }
        let daemon = Arc::clone(self);
        let (project, id) = (project.to_owned(), id.to_owned());
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            daemon
                .sessions
                .pending
                .lock()
                .expect("pending lock poisoned")
                .remove(&key);
            daemon.publish_session_now(&project, &id).await;
        });
    }

    pub(crate) async fn publish_session_now(self: &Arc<Self>, project: &str, id: &str) {
        if let Ok(handle) = self.project(project) {
            let part = format!("session/{id}");
            // Intake and Design only show their own sessions (status and cost).
            let section = match self.sessions.get(id) {
                Some(live) => Some(live.record().section),
                None => sessions::load(&handle.project(), id)
                    .ok()
                    .map(|r| r.section),
            };
            let mut parts = vec!["sessions", "cost", part.as_str()];
            if section.as_deref().is_none_or(|s| s == "intake") {
                parts.push("intake");
            }
            if section
                .as_deref()
                .is_none_or(|s| s == mosim_engine::design::SECTION)
            {
                parts.push("design");
            }
            self.publish_parts(&handle, &parts).await;
        }
    }

    fn persist(handle: &ProjectHandle, live: &Live) {
        let record = live.record();
        if let Err(err) = sessions::save(&handle.project(), &record) {
            tracing::warn!(%err, session = record.id, "could not save session");
        }
    }

    fn note(handle: &ProjectHandle, id: &str, tone: &str, text: &str) {
        let _ = sessions::append_mosim(&handle.project(), id, tone, text);
    }

    // -----------------------------------------------------------------------------------------
    // Starting

    /// Compiles the brief and starts a session.
    #[allow(clippy::too_many_lines)]
    pub(crate) async fn start_session(
        self: &Arc<Self>,
        project_id: &str,
        spec: SessionSpec,
    ) -> RpcResult<SessionRecord> {
        let handle = self.project(project_id)?;
        let settings = self.settings();
        {
            let project = handle.project();
            let s = settings.clone();
            blocking(move || cost::check_day_budget(&project, &s).map_err(invalid)).await?;
        }
        let (brief, project) =
            Self::compile_brief(&handle, &settings, spec.request.clone()).await?;
        let harness = spec
            .media
            .as_deref()
            .and_then(|kind| settings.media.for_kind(kind))
            .and_then(|m| harness::get(&m.agent))
            .unwrap_or_else(|| harness::for_role(brief.agent, &settings));
        if !harness.available(settings.harness_paths.get(harness.id()).map(String::as_str)) {
            return Err(invalid(format!(
                "The {} ({}) isn't installed (`{}` was not found). See Settings · Agent.",
                brief.agent.noun(),
                harness.label(),
                harness.binary()
            )));
        }
        let id = sessions::new_id();
        let message = prompts::start::task_with(&brief.message, spec.extra.as_deref());
        let record = SessionRecord {
            id: id.clone(),
            harness: harness.id().to_owned(),
            section: brief.section.clone(),
            job: brief.job.clone(),
            title: spec
                .title
                .clone()
                .filter(|t| !t.trim().is_empty())
                .unwrap_or_else(|| first_line(&spec.request.task)),
            task: spec.task.clone(),
            item: spec.item.clone(),
            version: spec.version,
            for_task: spec.for_task.clone(),
            targets: spec.request.targets.clone(),
            status: SessionStatus::Running,
            started: sessions::now(),
            updated: sessions::now(),
            parent: spec.parent.clone(),
            spawned_by: spec.spawned_by.clone(),
            brief_tokens: brief.total_tokens,
            ..SessionRecord::default()
        };
        let saved = SavedBrief {
            system: brief.system.clone(),
            message: message.clone(),
            request: spec.request.clone(),
        };
        {
            let project = project.clone();
            let record = record.clone();
            blocking(move || {
                sessions::save(&project, &record)?;
                let dir = sessions::session_dir(&project, &record.id)?;
                mosim_project::fsutil::write_json(&dir.join("brief.json"), &saved)?;
                sessions::append(
                    &project,
                    &record.id,
                    serde_json::json!({ "k": "brief", "system": saved.system, "message": saved.message }),
                )?;
                Ok(())
            })
            .await?;
        }
        let live = Arc::new(Live::new(project_id, harness, record.clone()));
        self.sessions
            .live
            .lock()
            .expect("sessions lock poisoned")
            .insert(id.clone(), Arc::clone(&live));
        self.on_session_started(&handle, &record).await;
        // Asked to wait (the agent dock): the CLI opens and the user types. The brief rides as
        // the system text. Only on request, so a job started with no words still runs.
        let idle = spec.idle;
        // The brief's message rides with the system text where the CLI has one, so the terminal
        // shows only the session's title as its first line (doc 31).
        let with_brief = || prompts::start::base_with_task(&brief.system, &message);
        let (system, message) = if idle {
            (with_brief(), String::new())
        } else if live.harness.hidden_context() {
            (with_brief(), prompts::start::first_message(&record.title))
        } else {
            (brief.system.clone(), message)
        };
        let launch = Launch {
            system,
            message,
            images: attached_images(project.root(), &spec.request.attachments),
            new_session: Some(sessions::new_uuid()),
            ..Self::launch_base(&handle, &id)
        };
        if let Err(err) = self.spawn_turn(&handle, &live, launch, idle).await {
            live.update(|r| {
                r.status = SessionStatus::Failed;
                r.error = Some(err.message.clone());
                r.ended = Some(sessions::now());
            });
            Self::persist(&handle, &live);
            self.finish(&handle, &live).await;
            return Err(err);
        }
        self.publish_session(project_id, &id);
        Ok(live.record())
    }

    /// Installs Mosim's skills (in `.mosim/`; the game's files untouched) and compiles a brief.
    async fn compile_brief(
        handle: &Arc<ProjectHandle>,
        settings: &Settings,
        request: BriefRequest,
    ) -> RpcResult<(Brief, Project)> {
        let handle = Arc::clone(handle);
        let settings = settings.clone();
        blocking(move || {
            let project = handle.project();
            let index = handle.index.lock().expect("index lock poisoned");
            let registry = handle.registry.read().expect("registry lock poisoned");
            let options = mosim_engine::install::InstallOptions::default();
            if let Err(err) = mosim_engine::install::install(&project, &registry, options) {
                tracing::warn!(%err, "could not install agent files");
            }
            let cx = BriefContext {
                project: &project,
                index: &index,
                registry: &registry,
                settings: &settings,
            };
            let brief = brief::compile(&cx, &request)?;
            Ok((brief, project))
        })
        .await
    }

    fn launch_base(handle: &ProjectHandle, id: &str) -> Launch {
        let project = handle.project();
        let (allow, deny) = sessions::permission_rules();
        Launch {
            cwd: project.root().to_owned(),
            session_dir: sessions::session_dir(&project, id).unwrap_or_default(),
            agent_dir: Some(project.root().join(mosim_engine::install::AGENT_DIR)),
            allow,
            deny,
            snapshot_hook: snapshot_hook(),
            guard_hook: guard_hook(),
            hook: hook_argv(),
            read_dirs: {
                // The session's scratch folder is inside the project, so it needs no extra folder.
                let mut dirs = mosim_intake::sources::read_dirs(&project);
                // The demo characters: their card list and picture sheets (`mosim anim demos`).
                dirs.extend(mosim_engine::demos::local_root().filter(|d| d.is_dir()));
                dirs
            },
            ..Launch::default()
        }
    }

    /// Snapshots the files the next turn is likely to change: the targets' files and every
    /// file the session already touched (tool events add the rest as they come).
    fn snapshot_turn(handle: &ProjectHandle, record: &SessionRecord) {
        let project = handle.project();
        let turn = record.turns + 1;
        let mut files: Vec<String> = record.touched.clone();
        {
            let index = handle.index.lock().expect("index lock poisoned");
            for target in &record.targets {
                let r = target.split('@').next().unwrap_or(target);
                if let Ok(Some(item)) = index.item(r) {
                    files.push(item.path);
                }
            }
        }
        for f in files {
            let _ = sessions::snapshot(&project, &record.id, turn, &f);
        }
    }

    /// Starts the CLI in the session's terminal: a new conversation or a resumed one. With
    /// `idle`, it opens without a message and waits for the user to type (a resume from the
    /// terminal).
    #[allow(clippy::too_many_lines)]
    async fn spawn_turn(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        launch: Launch,
        idle: bool,
    ) -> RpcResult<()> {
        let record = live.record();
        let project = handle.project();
        self.wait_closed(&record.id).await;
        if !idle {
            let handle = Arc::clone(handle);
            let record = record.clone();
            blocking(move || {
                Self::snapshot_turn(&handle, &record);
                Ok(())
            })
            .await?;
        }
        let mut spec = live.harness.command(&launch);
        if let Some(custom) = self.settings().harness_paths.get(live.harness.id()) {
            spec.program.clone_from(custom);
        }
        for (path, contents) in &spec.files {
            mosim_project::fsutil::write_atomic(path, contents.as_bytes())?;
        }
        // A fresh hook file per process: a late call from an old one can't end this turn.
        let dir = sessions::session_dir(&project, &record.id)?;
        let hooks = dir.join("hooks.jsonl");
        mosim_project::fsutil::write_atomic(&hooks, b"")?;
        *live.hooks_offset.lock().expect("hooks lock poisoned") = 0;
        *live.turn_usage.lock().expect("usage lock poisoned") = Usage::default();
        *live.turn_cost.lock().expect("cost lock poisoned") = 0.0;
        live.last_text.lock().expect("text lock poisoned").clear();
        if live.tail.lock().expect("tail lock poisoned").log.is_none() {
            *live.tail.lock().expect("tail lock poisoned") = load_tail(&dir);
        }

        let scratch = sessions::scratch_dir(&project, &record.id)?;
        if let Err(err) = std::fs::create_dir_all(&scratch) {
            tracing::warn!(%err, "could not make the session's temp folder");
        }
        let mut env = vec![
            ("MOSIM_SESSION".to_owned(), record.id.clone()),
            ("MOSIM_HOOKS".to_owned(), hooks.display().to_string()),
            ("MOSIM_SCRATCH".to_owned(), scratch.display().to_string()),
        ];
        if let Some(path) = agent_path(&spec.program) {
            env.push(("PATH".to_owned(), path));
        }
        env.extend(self.keys.env());
        env.extend(spec.env.clone());
        let mut command = vec![spec.program.clone()];
        command.extend(spec.args.clone());

        *live.spawned.lock().expect("spawned lock poisoned") = Some(SystemTime::now());
        let generation = live.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let daemon = Arc::clone(self);
        let (id, project_id) = (record.id.clone(), live.project.clone());
        let title = format!("{} · {}", live.harness.label(), record.title);
        let label = live.harness.label();
        let pty = blocking(move || {
            let on_exit_daemon = Arc::clone(&daemon);
            let exit_id = id.clone();
            daemon.spawn_pty(PtySpawn {
                id: Some(pty_id(&id)),
                project: Some(project_id),
                title,
                command,
                cols: 120,
                rows: 32,
                env,
                session: Some(id),
                on_exit: Some(Box::new(move |code| {
                    on_exit_daemon.sessions.post(RunnerEvent::Exit {
                        id: exit_id,
                        generation,
                        code,
                    });
                })),
            })
        })
        .await
        .map_err(|e| invalid(format!("could not start {label}: {}", e.message)))?;
        let pid = self.ptys.get(&pty.id).and_then(|p| p.pid());
        // The old CLI's exit may have dropped the entry while this one started.
        self.sessions
            .live
            .lock()
            .expect("sessions lock poisoned")
            .insert(record.id.clone(), Arc::clone(live));
        live.stopping.store(false, Ordering::SeqCst);
        *live.pid.lock().expect("pid lock poisoned") = pid;
        live.update(|r| {
            r.status = if idle {
                SessionStatus::Waiting
            } else {
                SessionStatus::Running
            };
            r.question = None;
            r.error = None;
            r.ended = None;
            // A removed session whose conversation opens again shows in the lists again.
            r.removed = false;
            if r.cli_session.is_none() {
                r.cli_session.clone_from(&launch.new_session);
            }
        });
        Self::persist(handle, live);

        *live.last_find.lock().expect("find lock poisoned") = None;

        // Tail the hooks and the log while this process lives, and close the CLI once it has
        // waited idle (no turn, no input) for [`IDLE_CLOSE`].
        {
            let daemon = Arc::clone(self);
            let live = Arc::clone(live);
            let handle = Arc::clone(handle);
            let id = record.id.clone();
            tokio::spawn(async move {
                let mut idle_since: Option<Instant> = None;
                while live.generation.load(Ordering::SeqCst) == generation && live.running() {
                    let busy = live.record().status.is_active();
                    tokio::time::sleep(if busy { POLL } else { POLL_IDLE }).await;
                    daemon.sessions.post(RunnerEvent::Poll {
                        id: id.clone(),
                        generation,
                    });
                    if live.record().status.is_active() {
                        idle_since = None;
                        continue;
                    }
                    // An agent open in a window stays up; its idle time starts once it's closed.
                    let pty = daemon.ptys.get(&pty_id(&id));
                    if pty.as_ref().is_some_and(|p| p.watched()) {
                        idle_since = None;
                        continue;
                    }
                    let limit = daemon.sessions.idle_close();
                    let since = *idle_since.get_or_insert_with(Instant::now);
                    let typed = pty.map_or(Duration::MAX, |p| p.since_input());
                    if since.elapsed() >= limit && typed >= limit {
                        Self::note(
                            &handle,
                            &id,
                            "info",
                            "its agent closed after waiting idle: reply to go on",
                        );
                        daemon.close_cli(&handle, &live);
                        break;
                    }
                }
            });
        }
        Ok(())
    }

    fn kill(live: &Live) {
        live.stopping.store(true, Ordering::SeqCst);
        if let Some(pid) = *live.pid.lock().expect("pid lock poisoned") {
            super::procs::kill_tree(pid);
        }
    }

    /// Closes a session's CLI, its screen saved first. The conversation stays on the CLI's side:
    /// a reply (or opening the terminal) resumes it.
    fn close_cli(&self, handle: &ProjectHandle, live: &Live) {
        if live.running() {
            self.save_screen(handle, &live.record().id);
            Self::kill(live);
        }
    }

    /// Closes the CLI of a session that ended, after [`CLOSE_GRACE`], unless it went on meanwhile
    /// (a reply, or the CLI started again).
    fn close_later(self: &Arc<Self>, handle: &Arc<ProjectHandle>, live: &Arc<Live>) {
        if !live.running() {
            return;
        }
        let generation = live.generation.load(Ordering::SeqCst);
        let (daemon, handle, live) = (Arc::clone(self), Arc::clone(handle), Arc::clone(live));
        tokio::spawn(async move {
            tokio::time::sleep(CLOSE_GRACE).await;
            // One open in a window stays; the idle close takes it once the window lets go.
            let watched = daemon
                .ptys
                .get(&pty_id(&live.record().id))
                .is_some_and(|p| p.watched());
            if live.generation.load(Ordering::SeqCst) == generation
                && !live.record().status.is_active()
                && !watched
            {
                daemon.close_cli(&handle, &live);
            }
        });
    }

    /// Waits for a session's closing CLI to exit (killed after 3 s at most), so it can start
    /// again in the same terminal.
    async fn wait_closed(&self, id: &str) {
        let Some(pty) = self.ptys.get(&pty_id(id)) else {
            return;
        };
        for _ in 0..50 {
            if !pty.alive() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    /// Saves the terminal's output beside the session, for after the daemon restarts.
    fn save_screen(&self, handle: &ProjectHandle, id: &str) {
        if let Some(pty) = self.ptys.get(&pty_id(id))
            && let Ok(dir) = sessions::session_dir(&handle.project(), id)
        {
            let _ = mosim_project::fsutil::write_atomic(&dir.join("terminal.log"), &pty.screen());
        }
    }

    // -----------------------------------------------------------------------------------------
    // Hooks and the CLI's log

    /// Reads the session's new hook calls and log lines, in order.
    async fn drain(self: &Arc<Self>, handle: &Arc<ProjectHandle>, live: &Arc<Live>) {
        let project = handle.project();
        let id = live.record().id;
        let Ok(dir) = sessions::session_dir(&project, &id) else {
            return;
        };
        let before = live.record().updated;
        let offset = *live.hooks_offset.lock().expect("hooks lock poisoned");
        let (lines, next) = read_lines(&dir.join("hooks.jsonl"), offset);
        *live.hooks_offset.lock().expect("hooks lock poisoned") = next;
        let mut changed = !lines.is_empty();
        for line in lines {
            let Ok(call) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let kind = call.get("kind").and_then(Value::as_str).unwrap_or("");
            let payload = call.get("payload").cloned().unwrap_or(Value::Null);
            // Spend is Mosim's own hook (paid calls made for the session), not a harness's.
            let events = if kind == "spend" {
                serde_json::from_value::<Spend>(payload)
                    .map(|s| vec![AgentEvent::Spend(s)])
                    .unwrap_or_default()
            } else {
                live.harness.parse_hook(kind, &payload)
            };
            for event in events {
                if let AgentEvent::TurnEnd(_) = &event {
                    // Everything the turn did is in the log by now.
                    self.drain_log(handle, live, &dir).await;
                }
                self.on_agent_event(handle, live, &dir, event).await;
            }
        }
        changed |= self.drain_log(handle, live, &dir).await;
        // Usage and spend land in the record as they stream: save it so every view (the
        // session list, the cost report, the status bar) shows the live cost.
        if live.record().updated > before {
            Self::persist(handle, live);
            changed = true;
        }
        // This runs every poll while the CLI is open: publishing rebuilds the transcript and
        // Design's state, so only when something came in.
        if changed {
            self.publish_session(&live.project, &id);
        }
    }

    /// Reads the CLI's new log lines; whether there were any.
    async fn drain_log(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        dir: &Path,
    ) -> bool {
        if live.tail.lock().expect("tail lock poisoned").log.is_none() {
            self.find_log(handle, live, dir).await;
        }
        let (path, offset) = {
            let tail = live.tail.lock().expect("tail lock poisoned");
            match &tail.log {
                Some(p) => (p.clone(), tail.offset),
                None => return false,
            }
        };
        let (lines, next) = read_lines(&path, offset);
        let project = handle.project();
        let id = live.record().id;
        for line in &lines {
            let _ = sessions::append_agent(&project, &id, line);
            for event in live.harness.parse_line(line) {
                self.on_agent_event(handle, live, dir, event).await;
            }
        }
        // Side logs (subagents) only add spend.
        let mut side = Vec::new();
        for log in live.harness.side_logs(&path) {
            let from = live
                .tail
                .lock()
                .expect("tail lock poisoned")
                .side
                .get(&log)
                .copied()
                .unwrap_or(0);
            let (lines, to) = read_lines(&log, from);
            for line in &lines {
                for event in live.harness.parse_line(line) {
                    if let AgentEvent::Usage { .. } = event {
                        self.on_agent_event(handle, live, dir, event).await;
                    }
                }
            }
            if to != from {
                side.push((log, to));
            }
        }
        if next == offset && side.is_empty() {
            return false;
        }
        let mut tail = live.tail.lock().expect("tail lock poisoned");
        tail.offset = next;
        tail.side.extend(side);
        save_tail(dir, &tail);
        true
    }

    /// Looks for the log of a CLI whose hooks name it late (Codex names it at the turn end), so
    /// its turn streams from the start.
    async fn find_log(self: &Arc<Self>, handle: &Arc<ProjectHandle>, live: &Arc<Live>, dir: &Path) {
        let Some(since) = *live.spawned.lock().expect("spawned lock poisoned") else {
            return;
        };
        {
            let mut last = live.last_find.lock().expect("find lock poisoned");
            let slow = since.elapsed().is_ok_and(|e| e > FIND_LOG_FAST);
            if slow && last.is_some_and(|t| t.elapsed() < FIND_LOG_SLOW) {
                return;
            }
            *last = Some(Instant::now());
        }
        let taken: Vec<PathBuf> = self
            .sessions
            .live
            .lock()
            .expect("sessions lock poisoned")
            .values()
            .filter(|l| !Arc::ptr_eq(l, live))
            .filter_map(|l| l.tail.lock().expect("tail lock poisoned").log.clone())
            .collect();
        let harness = live.harness;
        let root = handle.project().root().to_path_buf();
        let found = blocking(move || Ok(harness.find_log(&root, since, &taken)))
            .await
            .ok()
            .flatten();
        if let Some(path) = found {
            self.on_agent_event(handle, live, dir, AgentEvent::Log { path })
                .await;
        }
    }

    #[allow(clippy::too_many_lines)]
    async fn on_agent_event(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        dir: &Path,
        event: AgentEvent,
    ) {
        let project = handle.project();
        let id = live.record().id;
        match event {
            AgentEvent::Init { cli_session, .. } => {
                live.update(|r| r.cli_session = Some(cli_session));
                Self::persist(handle, live);
            }
            AgentEvent::Log { path } => {
                let mut tail = live.tail.lock().expect("tail lock poisoned");
                if tail.log.as_ref() != Some(&path) {
                    tail.log = Some(path);
                    tail.offset = 0;
                    save_tail(dir, &tail);
                }
            }
            AgentEvent::Prompt => {
                // The user typed into the terminal: the session works again, and the comments
                // at its prompt went with that message (doc 32).
                let active = live.record().status.is_active();
                live.update(|r| {
                    r.prompts += 1;
                    if !active {
                        r.status = SessionStatus::Running;
                        r.question = None;
                        r.ended = None;
                    }
                });
                Self::persist(handle, live);
                self.publish_session(&live.project, &id);
            }
            AgentEvent::CliCost { total_usd } => {
                // What the CLI's total grew by. A lower total is a new process that started
                // counting again (a resume the CLI didn't carry its cost into).
                let grew = {
                    let mut tail = live.tail.lock().expect("tail lock poisoned");
                    let grew = match tail.cli_cost {
                        Some(last) if total_usd + 1e-9 >= last => total_usd - last,
                        _ => total_usd,
                    };
                    tail.cli_cost = Some(total_usd);
                    save_tail(dir, &tail);
                    grew
                };
                *live.turn_cost.lock().expect("cost lock poisoned") += grew;
                live.update(|r| {
                    r.cost += grew;
                    r.cost_known = true;
                });
            }
            AgentEvent::Usage { key, usage, cost } => {
                // Tokens count for the context size; the cost is only what the CLI reported.
                let (delta, grew) = {
                    let mut tail = live.tail.lock().expect("tail lock poisoned");
                    let delta = usage_delta(tail.seen.get(&key).copied(), usage);
                    tail.seen.insert(key.clone(), usage);
                    let grew = cost.map(|c| {
                        let last = tail.costs.insert(key, c).unwrap_or(0.0);
                        (c - last).max(0.0)
                    });
                    (delta, grew)
                };
                if delta == Usage::default() && grew.is_none() {
                    return;
                }
                live.turn_usage
                    .lock()
                    .expect("usage lock poisoned")
                    .add(delta);
                let grew_by = grew.unwrap_or(0.0);
                *live.turn_cost.lock().expect("cost lock poisoned") += grew_by;
                live.update(|r| {
                    r.tokens.add(delta);
                    r.cost += grew_by;
                    r.cost_known |= grew.is_some();
                });
            }
            AgentEvent::Spend(spend) => {
                if !live
                    .tail
                    .lock()
                    .expect("tail lock poisoned")
                    .spent
                    .insert(spend.key.clone())
                {
                    return;
                }
                live.update(|r| {
                    r.cost += spend.usd;
                    if let Some(f) = &spend.file
                        && !r.touched.contains(f)
                    {
                        r.touched.push(f.clone());
                    }
                });
                let _ = sessions::append(
                    &project,
                    &id,
                    serde_json::json!({
                        "k": "spend", "source": spend.source, "usd": spend.usd,
                        "estimated": spend.estimated, "detail": spend.detail,
                    }),
                );
            }
            AgentEvent::Tool { name, input, .. } => {
                let path = live
                    .harness
                    .write_tools()
                    .iter()
                    .find(|(t, _)| *t == name)
                    .and_then(|(_, k)| input.get(*k).and_then(Value::as_str))
                    .and_then(|p| sessions::relative_path(&project, p));
                let paths: Vec<String> = match path {
                    Some(p) => vec![p],
                    // Harnesses that report changed paths after the fact (Codex).
                    None => input
                        .get("paths")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .filter_map(|p| sessions::relative_path(&project, p))
                        .collect(),
                };
                for rel in paths {
                    // A request's agent made it: it waits in the request until approved.
                    if let Some(made) = edit::made_ref(&project, &rel)
                        && let Some((task, n)) = edit::session_request(&project, &id)
                    {
                        let _ = edit::add_made(&project, &task, n, &made);
                    }
                    if live.harness.reports_writes_before() {
                        let turn = live.record().turns + 1;
                        let _ = sessions::snapshot(&project, &id, turn, &rel);
                    }
                    live.update(|r| {
                        if !r.touched.contains(&rel) {
                            r.touched.push(rel);
                        }
                    });
                }
            }
            AgentEvent::TurnEnd(mut end) => {
                let last = std::mem::take(&mut *live.last_text.lock().expect("text lock poisoned"));
                if end.text.as_deref().is_none_or(str::is_empty) && !last.is_empty() {
                    end.text = Some(last);
                }
                let streamed = (
                    std::mem::take(&mut *live.turn_usage.lock().expect("usage lock poisoned")),
                    std::mem::take(&mut *live.turn_cost.lock().expect("cost lock poisoned")),
                );
                self.save_screen(handle, &id);
                sessions::drop_sent_comment_pictures(&handle.project(), &id);
                self.on_turn_end(handle, live, end, streamed).await;
            }
            AgentEvent::Text { text } => {
                text.clone_into(&mut live.last_text.lock().expect("text lock poisoned"));
            }
            AgentEvent::ToolResult { .. } => {}
            AgentEvent::Error { message } => Self::note(handle, &id, "bad", &message),
            AgentEvent::Interrupted => {
                // Stopped, the CLI left open: the task shows stopped, and typing in the CLI or
                // the Board's Run goes on.
                if live.record().status.is_active() {
                    live.update(|r| {
                        r.status = SessionStatus::Stopped;
                        r.ended = Some(sessions::now());
                    });
                    Self::persist(handle, live);
                    Self::note(
                        handle,
                        &id,
                        "info",
                        "interrupted: type in its terminal or press Run to go on",
                    );
                    // The user is at its terminal: it closes by the idle timer, not at once.
                    self.finish_inner(handle, live, false).await;
                }
            }
        }
    }

    async fn on_exit(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        generation: u64,
        code: Option<u32>,
    ) {
        if live.generation.load(Ordering::SeqCst) != generation {
            return;
        }
        // The last hook calls (a turn end) may have landed just before it exited.
        if live.running() {
            self.drain(handle, live).await;
        }
        *live.pid.lock().expect("pid lock poisoned") = None;
        let stopping = live.stopping.load(Ordering::SeqCst);
        let record = live.record();
        self.save_screen(handle, &record.id);
        // Its CLI is gone: what was at its prompt can't be sent.
        sessions::drop_comments(&handle.project(), &record.id);
        let changed = match record.status {
            SessionStatus::Running if stopping => {
                live.update(|r| {
                    r.status = if r.error.is_some() {
                        SessionStatus::Failed
                    } else {
                        SessionStatus::Stopped
                    };
                    r.ended = Some(sessions::now());
                });
                true
            }
            SessionStatus::Running => {
                let screen = self
                    .ptys
                    .get(&pty_id(&record.id))
                    .map(|p| screen_tail(&p.screen()))
                    .unwrap_or_default();
                let why = if screen.trim().is_empty() {
                    format!(
                        "{} exited (code {})",
                        live.harness.label(),
                        code.map_or_else(|| "?".to_owned(), |c| c.to_string())
                    )
                } else {
                    harness::clip(screen.trim(), 600)
                };
                Self::note(handle, &record.id, "bad", &why);
                live.update(|r| {
                    r.status = SessionStatus::Failed;
                    r.error = Some(why);
                    r.ended = Some(sessions::now());
                });
                true
            }
            _ => false,
        };
        Self::persist(handle, live);
        if changed {
            self.finish(handle, live).await;
        } else {
            self.forget(live);
        }
        self.publish_session(&live.project, &record.id);
    }

    #[allow(clippy::too_many_lines)]
    async fn on_turn_end(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        mut end: TurnEnd,
        (streamed, streamed_cost): (Usage, f64),
    ) {
        let settings = self.settings();
        let project = handle.project();
        // Tokens and cost. What streamed in the log is in the record already; the turn end's
        // own usage (a stream-json `result`) repeats it, so it only counts when nothing
        // streamed. Cost is only what the CLI reports: Mosim prices nothing.
        let (added_usage, added_cost) = if streamed == Usage::default() {
            (end.usage, end.cost_usd.unwrap_or(0.0))
        } else {
            end.usage = streamed;
            (
                Usage::default(),
                end.cost_usd.map_or(0.0, |c| c - streamed_cost),
            )
        };
        let cost = streamed_cost + added_cost;
        live.last_context
            .store(end.usage.context(), Ordering::SeqCst);
        live.update(|r| {
            r.turns += 1;
            r.tokens.add(added_usage);
            r.cost += added_cost;
            r.cost_known |= end.cost_usd.is_some();
        });
        // Budgets below read the saved records.
        Self::persist(handle, live);
        let record = live.record();
        let id = record.id.clone();
        let _ = sessions::append(
            &project,
            &id,
            serde_json::json!({
                "k": "turn", "cost": cost, "usage": end.usage, "error": end.error,
            }),
        );

        if let Some(error) = end.error {
            Self::note(handle, &id, "bad", &error);
            live.update(|r| {
                r.status = SessionStatus::Failed;
                r.error = Some(error);
                r.ended = Some(sessions::now());
            });
            Self::persist(handle, live);
            self.finish(handle, live).await;
            return;
        }

        // Budgets between turns.
        if let Some(limit) = settings.budgets.per_day {
            let spent = cost::today(&project);
            if spent >= limit {
                Self::note(
                    handle,
                    &id,
                    "bad",
                    &format!("Today's budget is spent (${spent:.2} of ${limit:.2})."),
                );
                if settings.budget_action == BudgetAction::Stop {
                    self.stop_all(&live.project);
                }
                self.pause_queue(&live.project, "today's budget is spent")
                    .await;
            }
        }
        let mut task_over = None;
        let for_task = record.task.as_ref().or(record.for_task.as_ref());
        if let (Some(task), Some(limit)) = (for_task, settings.budgets.per_task) {
            let spent = cost::task_spend(&project, task);
            if spent >= limit {
                task_over = Some(format!(
                    "This task reached its budget (${spent:.2} of ${limit:.2}). Raise it or reply to go on."
                ));
            }
        }

        let text = end.text.unwrap_or_default();
        let note = text.trim();
        if !note.is_empty() {
            live.update(|r| r.last_text = Some(note.to_owned()));
        }
        let ending = sessions::session_dir(&project, &record.id)
            .map_or(Ending::Waiting, |dir| sessions::take_ending(&dir));
        if let Some(why) = task_over.filter(|_| ending != Ending::Done) {
            self.wait_for_user(handle, live, &why).await;
            return;
        }
        match ending {
            // A task's agent that recorded blockers and stopped (or handed off: what's left may be
            // the user's, and a fresh session can't do that) is done like a finished one: what's
            // left is listed on the Board, and nothing waits on the user.
            Ending::Waiting | Ending::Handoff if !task_blockers(&project, &record).is_empty() => {
                self.check_build(handle, live);
            }
            Ending::Waiting => {
                let q = sessions::question(&text);
                self.wait_for_user(handle, live, &q).await;
            }
            Ending::Handoff => self.handoff(handle, live, &settings).await,
            Ending::Done => self.check_build(handle, live),
        }
    }

    async fn wait_for_user(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        question: &str,
    ) {
        // Its CLI stays open for the user to type into, and closes after sitting idle (see
        // `spawn_turn`); a reply in the dock resumes it either way.
        live.update(|r| {
            r.status = SessionStatus::Waiting;
            r.question = Some(question.to_owned()).filter(|q| !q.is_empty());
        });
        Self::persist(handle, live);
        self.finish(handle, live).await;
    }

    /// `mosim done`: builds the game once when the session changed its code (off the worker;
    /// the result comes back as [`RunnerEvent::Checked`]).
    fn check_build(self: &Arc<Self>, handle: &Arc<ProjectHandle>, live: &Arc<Live>) {
        live.update(|r| r.status = SessionStatus::Checking);
        Self::persist(handle, live);
        self.publish_session(&live.project, &live.record().id);
        let record = live.record();
        let daemon = Arc::clone(self);
        let handle = Arc::clone(handle);
        let settings = self.settings();
        tokio::task::spawn_blocking(move || {
            let mut problems = Vec::new();
            problems.extend(game_build_problem(&handle, &settings, &record));
            problems.extend(daemon.build_problems(&handle, &record));
            // Design's docs job (or a build that mapped a reference's tables) leaves data for
            // Mosim to make from the mappings; what couldn't be made is a note, not a nudge.
            let project = handle.project();
            if (record.section == mosim_engine::design::SECTION
                && record.job == mosim_engine::design::DOCS_JOB)
                || (record.section != mosim_engine::design::SECTION
                    && record.touched.iter().any(|f| {
                        f.starts_with(".mosim/reference/") && f.ends_with("/mapping.json")
                    }))
            {
                for p in mosim_intake::jobs::data_problems(&project).iter().take(8) {
                    let _ = sessions::append_mosim(&project, &record.id, "warn", p);
                }
            }
            let who = super::hand::Who {
                session: record.id.clone(),
                task: record.task.clone(),
            };
            handle.sweep_session(&who, &record.touched);
            let hand = super::hand::conflicts_of(&handle.root(), &record.id);
            daemon.sessions.post(RunnerEvent::Checked {
                id: record.id,
                problems,
                hand,
            });
        });
    }

    /// The build is back: a failure goes to the agent once; a second one is listed on the Board
    /// (a task's) or waits for the user.
    async fn after_checks(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        problems: Vec<String>,
    ) {
        let settings = self.settings();
        let record = live.record();
        self.publish_parts(handle, &["checks", ""]).await;
        let id = record.id.clone();
        let nudged = live.nudged.swap(false, Ordering::SeqCst);
        let queued = std::mem::take(&mut *live.queued.lock().expect("queued lock poisoned"));
        if !queued.is_empty() {
            // The user spoke while the build ran: their words go in, with any problems.
            let text = prompts::checks::queued(&queued.join("\n\n"), &problems);
            if let Err(err) = self.send_input(handle, live, &text, "queued").await {
                Self::note(handle, &id, "bad", &err.message);
            }
            return;
        }
        if problems.is_empty() {
            live.update(|r| {
                r.status = SessionStatus::Done;
                r.ended = Some(sessions::now());
            });
            Self::persist(handle, live);
            self.finish(handle, live).await;
            return;
        }
        let blocked = !task_blockers(&handle.project(), &record).is_empty();
        if !nudged {
            // A handoff starts a new session: only with Auto-run on, and never for a blocked
            // task (what's left may be the user's).
            let long = !blocked
                && settings.auto_run
                && live.last_context.load(Ordering::SeqCst) > u64::from(settings.handoff_tokens);
            let text = if long {
                prompts::checks::handoff_ask(&problems, &id)
            } else {
                let task =
                    is_build_task(&record).then(|| record.task.as_deref().unwrap_or_default());
                prompts::checks::fix(&problems, task)
            };
            live.nudged.store(true, Ordering::SeqCst);
            if let Err(err) = self.send_input(handle, live, &text, "mosim").await {
                Self::note(handle, &id, "bad", &err.message);
            }
            return;
        }
        // Still failing: a task's agent that hit blockers is done trying; a release task doesn't
        // hold the queue (what still fails is listed under Blocked).
        if blocked || is_build_task(&record) {
            self.block_task(handle, live, &problems).await;
            return;
        }
        if let Some(task) = &record.task {
            let project = handle.project();
            let task = task.clone();
            let _ = blocking(move || {
                Ok(mosim_engine::releases::edit::set_needs_you(
                    &project, &task, true,
                )?)
            })
            .await;
        }
        let q = format!(
            "The build still fails:\n{}",
            prompts::problem_list(&problems)
        );
        self.wait_for_user(handle, live, &q).await;
    }

    /// Ends a task's session with what still fails added to the task's blockers: the Board lists
    /// them under Blocked, the queue goes on, and the user's "Fixed" resumes this conversation.
    async fn block_task(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        problems: &[String],
    ) {
        let record = live.record();
        if let Some(task) = record.task.clone() {
            let project = handle.project();
            let problems: Vec<String> = problems.iter().take(8).cloned().collect();
            let _ = blocking(move || {
                for p in &problems {
                    mosim_engine::releases::edit::block(&project, &task, p, None, None)?;
                }
                Ok(())
            })
            .await;
        }
        Self::note(handle, &record.id, "warn", "blocked: listed on the Board");
        live.update(|r| {
            r.status = SessionStatus::Done;
            r.ended = Some(sessions::now());
        });
        Self::persist(handle, live);
        self.finish(handle, live).await;
    }

    /// `mosim handoff`: a fresh session goes on from the note. It is a new session, so only
    /// with Auto-run on and at most [`MAX_HANDOFFS`] in a row; else this one waits for the user.
    async fn handoff(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        settings: &Settings,
    ) {
        let record = live.record();
        let project = handle.project();
        let note = handoff_note(&project, &record.id).unwrap_or_default();
        if note.trim().is_empty() {
            self.wait_for_user(handle, live, "It asked for a handoff but wrote no note.")
                .await;
            return;
        }
        let why = if !settings.auto_run {
            Some("It wrote a handoff note. Auto-run is off, so no new session started: reply to go on here.".to_owned())
        } else if handoff_depth(&project, &record) >= MAX_HANDOFFS {
            Some(format!(
                "It handed off {MAX_HANDOFFS} times in a row, so no new session started: reply to go on here."
            ))
        } else {
            None
        };
        if let Some(why) = why {
            self.wait_for_user(handle, live, &why).await;
            return;
        }
        live.update(|r| {
            r.status = SessionStatus::Done;
            r.ended = Some(sessions::now());
        });
        Self::persist(handle, live);
        let saved = load_brief(handle, &record.id);
        let spec = SessionSpec {
            idle: false,
            media: None,
            request: saved.request,
            title: Some(record.title.clone()),
            task: record.task.clone(),
            item: record.item.clone(),
            version: record.version,
            for_task: record.for_task.clone(),
            parent: Some(record.id.clone()),
            spawned_by: record.spawned_by.clone(),
            extra: Some(prompts::start::handoff(&note)),
        };
        Self::note(handle, &record.id, "info", "handoff → fresh session");
        if let Err(err) = Box::pin(self.start_session(&live.project, spec)).await {
            Self::note(handle, &record.id, "bad", &err.message);
            self.finish(handle, live).await;
        }
    }

    /// Types text into the live CLI, or resumes the conversation in its terminal.
    /// A hand edit (doc 25 Part D) to `file` (relative to the root): every working session that
    /// touched it hears it with its next input, one line per value (a later edit to the same
    /// value replaces its line).
    pub(crate) fn notice_hand_edit(
        &self,
        handle: &ProjectHandle,
        file: &str,
        entries: &[super::hand::HandEdit],
    ) {
        for live in self.sessions.working(&handle.id) {
            if !live.record().touched.iter().any(|t| t == file) {
                continue;
            }
            let mut notices = live.notices.lock().expect("notices lock poisoned");
            for e in entries {
                notices.retain(|(id, _)| id != &e.id);
                notices.push((e.id.clone(), e.notice()));
            }
        }
    }

    pub(super) async fn send_input(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        text: &str,
        from: &str,
    ) -> RpcResult<()> {
        let project = handle.project();
        let record = live.record();
        // Values the user set by hand since the last input go in first, one line (doc 25).
        let with_notices;
        let text = match live.take_notices() {
            Some(notices) => {
                with_notices = if matches!(from, "user" | "queued") {
                    // The user's words are in the transcript as they wrote them.
                    sessions::append_mosim(&project, &record.id, "info", &notices)?;
                    if live.harness.hidden_context() {
                        sessions::add_pending_context(&project, &record.id, &notices)?;
                        text.to_owned()
                    } else {
                        format!("{notices}\n\n{text}")
                    }
                } else {
                    format!("{notices} {text}")
                };
                with_notices.as_str()
            }
            None => text,
        };
        match from {
            "user" => sessions::append_user(&project, &record.id, text)?,
            // Already in the transcript from when it was sent.
            "queued" => {}
            _ => sessions::append_mosim(&project, &record.id, "nudge", text)?,
        }
        let _waking = live.waking.lock().await;
        if live.running()
            && let Some(pty) = self.ptys.get(&pty_id(&record.id)).filter(|p| p.alive())
        {
            {
                let handle = Arc::clone(handle);
                let record = record.clone();
                blocking(move || {
                    Self::snapshot_turn(&handle, &record);
                    Ok(())
                })
                .await?;
            }
            // The user's words go in as they wrote them (a paste, so newlines stay); Mosim's
            // own notes are one typed line (a longer note waits in a file), so the CLI doesn't
            // take them as pasted text. Typed on its own task: it waits on the CLI's editor.
            let keys = if matches!(from, "user" | "queued") {
                Keys::Paste(text.to_owned())
            } else {
                Keys::Line(mosim_line(&project, &record.id, text))
            };
            tokio::spawn(async move { pty.type_keys(keys, true).await });
            live.update(|r| {
                r.status = SessionStatus::Running;
                r.question = None;
                r.ended = None;
            });
            Self::persist(handle, live);
            self.publish_session(&live.project, &record.id);
            return Ok(());
        }
        self.resume(handle, live, text).await
    }

    /// Starts the CLI again in the session's terminal, on its conversation. An empty `text`
    /// opens it idle for the user to type into.
    async fn resume(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        text: &str,
    ) -> RpcResult<()> {
        let record = live.record();
        let cli = record.cli_session.clone().ok_or_else(|| {
            invalid("this session never started its CLI conversation, so it can't be resumed")
        })?;
        let saved = load_brief(handle, &record.id);
        // The CLI saves its conversation only once it's sent a message: one opened and left
        // without any (the dock's idle start) has nothing to resume, so it starts again, fresh.
        if conversation_unsaved(handle, live) {
            return self.restart(handle, live, saved, text).await;
        }
        let launch = Launch {
            system: saved.system,
            message: text.to_owned(),
            resume: Some(cli),
            ..Self::launch_base(handle, &record.id)
        };
        self.spawn_turn(handle, live, launch, text.trim().is_empty())
            .await?;
        self.publish_session(&live.project, &record.id);
        Ok(())
    }

    /// Opens a new CLI conversation for a session whose first one was never saved, with its
    /// brief as on its first start.
    async fn restart(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        saved: SavedBrief,
        text: &str,
    ) -> RpcResult<()> {
        let record = live.record();
        let cli = sessions::new_uuid();
        live.update(|r| r.cli_session = Some(cli.clone()));
        live.tail.lock().expect("tail lock poisoned").log = None;
        Self::persist(handle, live);
        let launch = Launch {
            system: prompts::start::base_with_task(&saved.system, &saved.message),
            message: text.to_owned(),
            new_session: Some(cli),
            ..Self::launch_base(handle, &record.id)
        };
        self.spawn_turn(handle, live, launch, text.trim().is_empty())
            .await?;
        self.publish_session(&live.project, &record.id);
        Ok(())
    }

    /// A session's record as it is now (live, else from disk).
    pub(super) fn session_record(
        &self,
        project: &str,
        handle: &ProjectHandle,
        id: &str,
    ) -> RpcResult<SessionRecord> {
        Ok(self.live_or_load(project, handle, id)?.record())
    }

    /// The live entry for a session, loading a finished one from disk to resume it.
    pub(super) fn live_or_load(
        &self,
        project: &str,
        handle: &ProjectHandle,
        id: &str,
    ) -> RpcResult<Arc<Live>> {
        if let Some(live) = self.sessions.get(id) {
            return Ok(live);
        }
        let record = sessions::load(&handle.project(), id)?;
        let harness = harness::get(&record.harness)
            .ok_or_else(|| invalid(format!("unknown harness {:?}", record.harness)))?;
        let live = Arc::new(Live::new(project, harness, record));
        // Two asks loading it at once share the first one's.
        Ok(Arc::clone(
            self.sessions
                .live
                .lock()
                .expect("sessions lock poisoned")
                .entry(id.to_owned())
                .or_insert(live),
        ))
    }

    /// A session reached a final or waiting state: drop the process entry and run the
    /// pipeline step that follows (tasks, plans, art).
    async fn finish(self: &Arc<Self>, handle: &Arc<ProjectHandle>, live: &Arc<Live>) {
        self.finish_inner(handle, live, true).await;
    }

    /// `finish`; `close` says whether an ended session's CLI closes (a waiting one stays open
    /// for the user and closes after sitting idle, see `spawn_turn`).
    async fn finish_inner(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        live: &Arc<Live>,
        close: bool,
    ) {
        let record = live.record();
        if close
            && matches!(
                record.status,
                SessionStatus::Done | SessionStatus::Failed | SessionStatus::Stopped
            )
        {
            self.close_later(handle, live);
        }
        self.forget(live);
        self.publish_session(&live.project, &record.id);
        Box::pin(self.after_session(handle, &record)).await;
    }

    /// Drops a session without a process from the live map (a reply reloads it), unless values
    /// the user set by hand are waiting to be told with its next input.
    fn forget(&self, live: &Arc<Live>) {
        let record = live.record();
        let noticed = !live
            .notices
            .lock()
            .expect("notices lock poisoned")
            .is_empty();
        if !live.running() && !record.status.is_active() && !noticed {
            let mut map = self.sessions.live.lock().expect("sessions lock poisoned");
            if map.get(&record.id).is_some_and(|l| Arc::ptr_eq(l, live)) {
                map.remove(&record.id);
            }
        }
    }

    /// Stops every running session of a project (budget limit).
    fn stop_all(self: &Arc<Self>, project: &str) {
        for id in self.sessions.active(project) {
            if let Some(live) = self.sessions.get(&id) {
                Self::kill(&live);
            }
        }
    }

    // -----------------------------------------------------------------------------------------
    // RPCs

    pub(crate) async fn session_start(
        self: &Arc<Self>,
        params: SessionStartParams,
    ) -> RpcResult<SessionRecord> {
        if params.request.section.is_empty() || params.request.job.is_empty() {
            return Err(invalid("a session needs a section and a job"));
        }
        self.start_session(
            &params.project,
            SessionSpec {
                request: params.request,
                title: params.title,
                task: params.task,
                item: params.item,
                version: params.version,
                for_task: params.for_task,
                parent: params.parent,
                spawned_by: params.spawned_by,
                extra: None,
                idle: params.idle.unwrap_or(false),
                media: params.media,
            },
        )
        .await
    }

    pub(crate) async fn session_reply(
        self: &Arc<Self>,
        params: SessionReplyParams,
    ) -> RpcResult<SessionRecord> {
        let text = params.text.trim();
        if text.is_empty() {
            return Err(invalid("say something to send"));
        }
        let handle = self.project(&params.project)?;
        let live = self.live_or_load(&params.project, &handle, &params.id)?;
        // The terminal shows only the short text; the rest goes out of sight (doc 31).
        let mut hidden: Vec<String> = params
            .context
            .iter()
            .map(|c| c.trim().to_owned())
            .filter(|c| !c.is_empty())
            .collect();
        if !params.mentions.is_empty() {
            let h = Arc::clone(&handle);
            let mentions = params.mentions.clone();
            let mentioned = blocking(move || {
                let index = h.index.lock().expect("index lock poisoned");
                Ok(mosim_engine::mention::describe_under(
                    &h.project(),
                    &index,
                    &mentions,
                    prompts::comments::MENTIONS_HEADER,
                )?)
            })
            .await?;
            hidden.push(mentioned.trim_end().to_owned());
        }
        // A long message shows its first line; the whole of it goes out of sight.
        let short;
        let text = if live.harness.hidden_context()
            && (text.contains('\n') || text.chars().count() > SHORT_LINE)
        {
            hidden.insert(0, text.to_owned());
            short = harness::clip(text.lines().next().unwrap_or(text).trim(), SHORT_LINE);
            short.as_str()
        } else {
            text
        };
        let text = &if hidden.is_empty() {
            text.to_owned()
        } else if live.harness.hidden_context() {
            sessions::add_pending_context(&handle.project(), &params.id, &hidden.join("\n\n"))?;
            text.to_owned()
        } else {
            // No hook to hide it: typed after the words, with where the user is.
            if let Some(here) = here_line(&handle.project()) {
                hidden.push(here);
            }
            format!("{text}\n\n{}", hidden.join("\n\n"))
        };
        if live.record().status == SessionStatus::Checking {
            // The CLI is between turns while the checks run: hold it until they end.
            sessions::append_user(&handle.project(), &params.id, text)?;
            live.queued
                .lock()
                .expect("queued lock poisoned")
                .push(text.to_owned());
            self.publish_session(&params.project, &params.id);
            return Ok(live.record());
        }
        {
            let project = handle.project();
            let s = self.settings();
            blocking(move || cost::check_day_budget(&project, &s).map_err(invalid)).await?;
        }
        self.send_input(&handle, &live, text, "user").await?;
        Ok(live.record())
    }

    /// A comment at the session's prompt (doc 32): what comment `n` is about, with each
    /// mentioned item described, kept for the prompt hook to hand over with the message that
    /// still has its tag; no `text` takes it back. A CLI with no prompt hook gets it back to
    /// type with the tag.
    pub(crate) async fn session_comment(
        self: &Arc<Self>,
        params: SessionCommentParams,
    ) -> RpcResult<SessionContext> {
        let handle = self.project(&params.project)?;
        let live = self.live_or_load(&params.project, &handle, &params.id)?;
        let hidden = live.harness.hidden_context();
        let Some(about) = params
            .comment
            .filter(|c| c.reference || !c.words.trim().is_empty())
        else {
            sessions::set_comment(&handle.project(), &params.id, params.n, None)?;
            return Ok(SessionContext {
                hidden,
                text: String::new(),
            });
        };
        if !params.pictures.is_empty() {
            let pictures = params
                .pictures
                .iter()
                .map(|p| {
                    base64::engine::general_purpose::STANDARD
                        .decode(p.jpeg.trim())
                        .map(|bytes| (p.name.clone(), bytes))
                        .map_err(|e| {
                            rpc_error(
                                RpcErrorCode::Invalid,
                                format!("picture {:?} isn't base64: {e}", p.name),
                            )
                        })
                })
                .collect::<RpcResult<Vec<_>>>()?;
            sessions::set_comment_pictures(&handle.project(), &params.id, params.n, &pictures)?;
        }
        let mut parts = vec![prompts::comments::context(params.n, &about)];
        if let Some(line) = sessions::comment_pictures_line(&handle.project(), &params.id, params.n)
        {
            parts.push(line);
        }
        if let Some(frame) = &params.frame
            && let Some(line) =
                sessions::set_comment_frame(&handle.project(), &params.id, params.n, frame)?
        {
            parts.push(line);
        }
        if !params.mentions.is_empty() {
            let h = Arc::clone(&handle);
            let mentions = params.mentions;
            let mentioned = blocking(move || {
                let index = h.index.lock().expect("index lock poisoned");
                Ok(mosim_engine::mention::describe_under(
                    &h.project(),
                    &index,
                    &mentions,
                    prompts::comments::MENTIONS_HEADER,
                )?)
            })
            .await?;
            parts.push(mentioned.trim_end().to_owned());
        }
        let text = parts
            .into_iter()
            .filter(|p| !p.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if hidden {
            sessions::set_comment(&handle.project(), &params.id, params.n, Some(&text))?;
        }
        Ok(SessionContext { hidden, text })
    }

    pub(crate) async fn session_resume(
        self: &Arc<Self>,
        params: SessionIdParams,
    ) -> RpcResult<SessionRecord> {
        self.session_reply(SessionReplyParams {
            project: params.project,
            id: params.id,
            text: prompts::task_reply::CONTINUE.to_owned(),
            mentions: Vec::new(),
            context: None,
        })
        .await
    }

    pub(crate) async fn session_stop(
        self: &Arc<Self>,
        params: SessionIdParams,
    ) -> RpcResult<SessionRecord> {
        let handle = self.project(&params.project)?;
        let live = self.live_or_load(&params.project, &handle, &params.id)?;
        let running = live.running();
        if running {
            let who = if params.by.is_some() {
                "the agent that started it"
            } else {
                "you"
            };
            Self::note(&handle, &params.id, "info", &format!("stopped by {who}"));
            Self::kill(&live);
        }
        let status = live.record().status;
        // A running turn settles through `on_exit`; a waiting CLI ends here.
        if status == SessionStatus::Waiting || (!running && status.is_active()) {
            live.update(|r| {
                r.status = SessionStatus::Stopped;
                r.ended = Some(sessions::now());
            });
            Self::persist(&handle, &live);
        }
        if !running || status == SessionStatus::Waiting {
            self.finish(&handle, &live).await;
        }
        Ok(live.record())
    }

    /// The user accepted what these sessions made: the ones still waiting for a reply are done,
    /// and their CLI closes.
    pub(crate) fn close_accepted(
        self: &Arc<Self>,
        project: &str,
        accepted: impl Fn(&SessionRecord) -> bool,
    ) {
        let Ok(handle) = self.project(project) else {
            return;
        };
        for record in sessions::shown(&handle.project()) {
            if record.status != SessionStatus::Waiting || !accepted(&record) {
                continue;
            }
            let Ok(live) = self.live_or_load(project, &handle, &record.id) else {
                continue;
            };
            if live.record().status != SessionStatus::Waiting {
                continue;
            }
            live.update(|r| {
                r.status = SessionStatus::Done;
                r.question = None;
                r.ended = Some(sessions::now());
            });
            Self::persist(&handle, &live);
            Self::note(&handle, &record.id, "good", "accepted by you");
            self.close_cli(&handle, &live);
            self.forget(&live);
            self.publish_session(project, &record.id);
        }
    }

    pub(crate) async fn session_undo(
        self: &Arc<Self>,
        params: SessionUndoParams,
    ) -> RpcResult<Vec<String>> {
        let handle = self.project(&params.project)?;
        if self
            .sessions
            .get(&params.id)
            .is_some_and(|l| l.record().status.is_active())
        {
            return Err(invalid("stop the session before undoing its changes"));
        }
        let project = handle.project();
        let id = params.id.clone();
        let restored = blocking(move || Ok(sessions::undo(&project, &id, params.turn)?)).await?;
        let _ = sessions::append_mosim(
            &handle.project(),
            &params.id,
            "info",
            &format!(
                "undone: {}",
                if restored.is_empty() {
                    "nothing to put back".to_owned()
                } else {
                    restored.join(", ")
                }
            ),
        );
        self.publish_session(&params.project, &params.id);
        Ok(restored)
    }

    /// The session's terminal, with its CLI running: the live one, or the conversation opened
    /// again there for the user to type into.
    pub(crate) async fn session_terminal(
        self: &Arc<Self>,
        params: SessionIdParams,
    ) -> RpcResult<PtyInfo> {
        let handle = self.project(&params.project)?;
        let live = self.live_or_load(&params.project, &handle, &params.id)?;
        // A removed session never opens again by itself (a view still showing it as it goes
        // would bring it back); a reply or resume can.
        if live.record().removed {
            self.forget(&live);
            return Err(rpc_error(
                RpcErrorCode::NotFound,
                "this session was removed",
            ));
        }
        let id = pty_id(&params.id);
        let _waking = live.waking.lock().await;
        if !live.running() || !self.ptys.get(&id).is_some_and(|p| p.alive()) {
            if live.record().status == SessionStatus::Checking {
                return Err(invalid(
                    "Mosim is checking this session's work; open it when it's done",
                ));
            }
            {
                let project = handle.project();
                let s = self.settings();
                blocking(move || cost::check_day_budget(&project, &s).map_err(invalid)).await?;
            }
            self.resume(&handle, &live, "").await?;
        }
        self.ptys
            .list()
            .into_iter()
            .find(|p| p.id == id)
            .ok_or_else(|| rpc_error(RpcErrorCode::NotFound, "no such terminal"))
    }

    /// Removes a session and every session started in it (the art agents a coding agent
    /// started, and theirs in turn). Each one's CLI stops, it leaves the lists (its spend still
    /// counts), and its files go: Mosim's and the CLI's own conversation. Returns the ids
    /// removed.
    pub(crate) async fn session_remove(
        self: &Arc<Self>,
        params: SessionIdParams,
    ) -> RpcResult<Vec<String>> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        let root = params.id.clone();
        let tree = blocking(move || Ok(sessions::tree(&sessions::list(&project), &root))).await?;
        // The ones it started first, so the one asked for goes last.
        for id in tree.iter().rev() {
            self.remove_one(&params.project, &handle, id).await?;
        }
        Ok(tree)
    }

    async fn remove_one(
        self: &Arc<Self>,
        project_id: &str,
        handle: &ProjectHandle,
        id: &str,
    ) -> RpcResult<()> {
        let live = self
            .sessions
            .live
            .lock()
            .expect("sessions lock poisoned")
            .remove(id);
        // Out of the runner first, so nothing reacting to its CLI ending saves it back; then
        // the CLI ends before its files go (it writes its conversation until it exits).
        if let Some(live) = &live {
            live.update(|r| r.removed = true);
            Self::kill(live);
        }
        if let Some(pty) = self.ptys.get(&pty_id(id)) {
            pty.kill();
        }
        self.wait_closed(id).await;
        if self.ptys.remove(&pty_id(id)).is_some() {
            self.publish_terminals();
        }
        let log = conversation_log(handle, live.as_deref(), id);
        let (project, id_owned) = (handle.project(), id.to_owned());
        blocking(move || {
            let record = sessions::remove(&project, &id_owned)?;
            if let (Some(log), Some(cli), Some(harness)) = (
                log,
                record.cli_session.as_deref(),
                harness::get(&record.harness),
            ) {
                for path in harness.conversation_files(&log, cli) {
                    sessions::remove_path(&path);
                }
            }
            Ok(())
        })
        .await?;
        self.publish_session_now(project_id, id).await;
        Ok(())
    }

    /// What a session's terminal showed, saved when its CLI last stopped (for sessions whose
    /// terminal is gone, as after a restart). Empty when there is none.
    pub(crate) async fn session_log(
        self: &Arc<Self>,
        params: SessionIdParams,
    ) -> RpcResult<String> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let dir = sessions::session_dir(&handle.project(), &params.id)?;
            let bytes = std::fs::read(dir.join("terminal.log")).unwrap_or_default();
            Ok(String::from_utf8_lossy(&bytes).into_owned())
        })
        .await
    }

    pub(crate) async fn cost_report(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<cost::CostReport> {
        let handle = self.project(&params.project)?;
        let settings = self.settings();
        blocking(move || Ok(cost::report(&handle.project(), &settings))).await
    }

    pub(crate) async fn harness_list(
        self: &Arc<Self>,
        _: crate::api::Empty,
    ) -> RpcResult<Vec<harness::HarnessInfo>> {
        let custom = self.settings().harness_paths;
        blocking(move || Ok(harness::infos(&custom))).await
    }

    /// A session's transcript (also its topic's state).
    pub(crate) async fn session_view(
        self: &Arc<Self>,
        params: SessionIdParams,
    ) -> RpcResult<transcript::SessionView> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(transcript::view(&handle.project(), &params.id)?)).await
    }
}

/// Where the CLI keeps the session's conversation, when it said.
fn conversation_log(handle: &ProjectHandle, live: Option<&Live>, id: &str) -> Option<PathBuf> {
    live.and_then(|l| l.tail.lock().expect("tail lock poisoned").log.clone())
        .or_else(|| load_tail(&sessions::session_dir(&handle.project(), id).ok()?).log)
}

/// The CLI said where it keeps the session's conversation, and there's nothing there: it was
/// opened and never sent a message. Unknown (the CLI never said) counts as saved.
fn conversation_unsaved(handle: &ProjectHandle, live: &Live) -> bool {
    conversation_log(handle, Some(live), &live.record().id).is_some_and(|p| !p.exists())
}

fn load_brief(handle: &ProjectHandle, id: &str) -> SavedBrief {
    sessions::session_dir(&handle.project(), id)
        .ok()
        .and_then(|d| mosim_project::fsutil::read_json(&d.join("brief.json")).ok())
        .unwrap_or_default()
}

/// What the game's build says after a session that changed its code (blocking): the gate
/// (typecheck, tests, build from `project.json`). Its output goes with the failure.
fn game_build_problem(
    handle: &ProjectHandle,
    settings: &Settings,
    record: &SessionRecord,
) -> Option<String> {
    let project = handle.project();
    let content = format!("{}/", project.config.content);
    let code = record
        .touched
        .iter()
        .any(|t| !t.starts_with(&content) && !t.starts_with(".mosim/"));
    if !code || project.config.gate.is_empty() {
        return None;
    }
    handle.mark_running(&[CheckKind::Gate]);
    let state = match handle.run_checks(&[CheckKind::Gate], settings) {
        Ok(state) => state,
        Err(err) => {
            handle.clear_running(&[CheckKind::Gate]);
            tracing::warn!(err = err.message, "could not build the game");
            return None;
        }
    };
    let report = state
        .reports
        .iter()
        .find(|r| r.kind == CheckKind::Gate && r.status == CheckStatus::Fail)?;
    let tail = report
        .steps
        .iter()
        .find(|s| !s.ok)
        .map(|s| harness::clip(s.tail.trim(), 1500))
        .unwrap_or_default();
    Some(format!(
        "the game's build failed: {}\n{tail}",
        report.summary
    ))
}

/// The attachments that are image files inside the project, as absolute paths (an art
/// request's references go to the art agent as images, not only as names in the brief).
fn attached_images(root: &std::path::Path, attachments: &[String]) -> Vec<std::path::PathBuf> {
    const IMAGES: [&str; 4] = ["png", "jpg", "jpeg", "webp"];
    attachments
        .iter()
        .filter(|a| {
            std::path::Path::new(a)
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| IMAGES.contains(&e.to_ascii_lowercase().as_str()))
        })
        .filter_map(|a| mosim_project::fsutil::join_inside(root, a).ok())
        .filter(|p| p.is_file())
        .collect()
}
