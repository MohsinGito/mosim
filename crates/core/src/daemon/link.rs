//! The live link (plan doc 04): running games connect to `GET /link?project=<id>&session=<s>`
//! with a small JSON protocol. Each connection is a session (Game view and Scene view each run
//! the game). What the runtime reports (hello, tree, rects, lint, logs, perf, status) is kept per
//! session and published on the `project/<id>/link` topic; `link.send` forwards Mosim's commands
//! (select, patch, play/pause, state, moment…) to the runtime.

use mosim_engine::util::now_ms;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use mosim_engine::checks::game::{self, GameIssue};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::mpsc;
use ts_rs::TS;

/// Log lines kept per session (the Game view console).
pub const MAX_LOGS: usize = 300;

/// One console line or error from the game.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LinkLog {
    /// `log`, `info`, `warn`, `error`.
    pub level: String,
    pub message: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stack: Option<String>,
    /// Unix time in milliseconds.
    #[ts(type = "number")]
    pub at: u64,
}

/// What one running game has reported.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LinkSession {
    pub id: String,
    pub connected: bool,
    pub engine: Option<String>,
    pub version: Option<String>,
    /// `game`, `scene`, `actor`, `layout`.
    pub mode: Option<String>,
    /// The hierarchy: `{ id, name, type, parent?, source, visible }` per node.
    pub tree: Vec<Value>,
    /// Node id → screen rect `{ x, y, w, h }` in canvas pixels.
    pub rects: BTreeMap<String, Value>,
    /// Geometry lint from the runtime's layout engine.
    pub lint: Vec<Value>,
    #[ts(as = "Vec<LinkLog>")]
    pub logs: VecDeque<LinkLog>,
    /// `{ fps, ms, draws? }`.
    pub perf: Option<Value>,
    /// `{ scene?, layouts, paused }`.
    pub status: Option<Value>,
    /// Node the user clicked in the canvas.
    pub selected: Option<String>,
    /// The editor tool, when changed by a key pressed in the canvas.
    pub tool: Option<String>,
    /// The 3D gizmo's axes (`local` or `world`), when toggled in the canvas (X).
    pub space: Option<String>,
    /// Situations the game can jump to (doc 18): `{ id, name }` per scenario.
    pub scenarios: Vec<Value>,
    /// The last action run: `{ id, ok, message?, at }`.
    pub ran: Option<Value>,
    /// Live numbers the game reports (doc 18): id → `{ value, unit? }`.
    pub watches: BTreeMap<String, Value>,
    /// The selected code-made object (doc 25): `{ id, info: { type, name, site?, n, count,
    /// values } }`.
    pub props: Option<Value>,
    /// How the game took the last change (doc 25 Part E): `{ level: now | rebuild | restart |
    /// reload, files, count, at }`.
    pub applied: Option<Value>,
    /// The last take the game sent (doc 18, side by side): `{ scenario, seed, events, ms, at }`.
    pub take: Option<Value>,
    /// The last screenshot or clip saved to Studio from this game, or why it failed:
    /// `{ name, kind: shot | clip, path?, error?, at }`.
    pub capture: Option<Value>,
}

/// The last batch of file changes the daemon handled (doc 25 Part E), for the game toolbar.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ChangeBatch {
    /// Content files, relative to the content folder.
    pub content: Vec<String>,
    /// Game code files, relative to the root.
    pub code: Vec<String>,
    /// Asset paths.
    pub assets: Vec<String>,
    /// Content that uses the changed files (`scene:forest`).
    pub dependents: Vec<String>,
    /// A big batch: the games were reloaded once.
    pub reloaded: bool,
    #[ts(type = "number")]
    pub at: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LinkState {
    pub sessions: Vec<LinkSession>,
    pub batch: Option<ChangeBatch>,
}

struct Session {
    info: LinkSession,
    /// The live connection, tagged so a stale socket closing doesn't detach a newer one.
    tx: Option<(u64, mpsc::UnboundedSender<String>)>,
}

/// The link sessions of one project.
#[derive(Default)]
pub struct Links {
    sessions: Mutex<HashMap<String, Session>>,
    batch: Mutex<Option<ChangeBatch>>,
    next_conn: AtomicU64,
    /// Each game's recorder (Studio), made when its encoder first starts.
    recorders: Mutex<HashMap<String, mpsc::Sender<super::recorder::SinkCmd>>>,
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned)
}

impl Links {
    /// Registers a new connection for `session` and returns its id and outgoing queue.
    pub fn attach(&self, session: &str) -> (u64, mpsc::UnboundedReceiver<String>) {
        let conn = self.next_conn.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::unbounded_channel();
        let mut sessions = self.sessions.lock().expect("links lock poisoned");
        let entry = sessions
            .entry(session.to_owned())
            .or_insert_with(|| Session {
                info: LinkSession {
                    id: session.to_owned(),
                    ..LinkSession::default()
                },
                tx: None,
            });
        entry.info.connected = true;
        entry.tx = Some((conn, tx));
        (conn, rx)
    }

    /// Marks the session disconnected if `conn` is still its connection. Its data stays, so the
    /// console and hierarchy remain readable until the game reconnects.
    pub fn detach(&self, session: &str, conn: u64) {
        let mut sessions = self.sessions.lock().expect("links lock poisoned");
        if let Some(s) = sessions.get_mut(session) {
            if s.tx.as_ref().is_some_and(|(c, _)| *c == conn) {
                s.tx = None;
                s.info.connected = false;
            }
        }
    }

    /// Applies one runtime message. Returns false for messages that aren't understood.
    #[allow(clippy::too_many_lines)]
    pub fn apply(&self, session: &str, msg: &Value) -> bool {
        let mut sessions = self.sessions.lock().expect("links lock poisoned");
        let Some(s) = sessions.get_mut(session) else {
            return false;
        };
        let info = &mut s.info;
        match msg.get("type").and_then(Value::as_str) {
            Some("hello") => {
                info.engine = text(msg, "engine");
                info.version = text(msg, "version");
                info.mode = text(msg, "mode");
                info.tree.clear();
                info.rects.clear();
                info.lint.clear();
                info.status = None;
                info.selected = None;
                info.scenarios.clear();
                info.ran = None;
                info.watches.clear();
                info.props = None;
                info.applied = None;
                info.take = None;
            }
            Some("take") => {
                let mut take = msg.get("take").cloned().unwrap_or(Value::Null);
                if take.is_object() {
                    take["at"] = Value::from(now_ms());
                    info.take = Some(take);
                }
            }
            Some("applied") => {
                let mut applied = msg.clone();
                applied["at"] = Value::from(now_ms());
                info.applied = Some(applied);
            }
            Some("scenarios") => {
                info.scenarios = msg
                    .get("scenarios")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
            }
            Some("action-done") => {
                let mut done = msg.clone();
                done["at"] = Value::from(now_ms());
                info.ran = Some(done);
            }
            Some("watch") => {
                let units = msg.get("units").and_then(Value::as_object);
                for (id, value) in msg
                    .get("values")
                    .and_then(Value::as_object)
                    .into_iter()
                    .flatten()
                {
                    let unit = units
                        .and_then(|u| u.get(id))
                        .cloned()
                        .or_else(|| info.watches.get(id).and_then(|w| w.get("unit").cloned()));
                    let mut entry = serde_json::json!({ "value": value });
                    if let Some(unit) = unit {
                        entry["unit"] = unit;
                    }
                    info.watches.insert(id.clone(), entry);
                }
            }
            Some("tree") => {
                info.tree = msg
                    .get("nodes")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
            }
            Some("rects") => {
                if let Some(rects) = msg.get("rects").and_then(Value::as_object) {
                    for (id, r) in rects {
                        info.rects.insert(id.clone(), r.clone());
                    }
                }
            }
            Some("lint") => {
                info.lint = msg
                    .get("issues")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
            }
            Some(kind @ ("log" | "error")) => {
                if info.logs.len() >= MAX_LOGS {
                    info.logs.pop_front();
                }
                info.logs.push_back(LinkLog {
                    level: if kind == "error" {
                        "error".to_owned()
                    } else {
                        text(msg, "level").unwrap_or_else(|| "log".to_owned())
                    },
                    message: text(msg, "message").unwrap_or_default(),
                    stack: text(msg, "stack"),
                    at: now_ms(),
                });
            }
            Some("perf") => info.perf = Some(msg.clone()),
            Some("props") => {
                info.props = msg
                    .get("id")
                    .is_some_and(Value::is_string)
                    .then(|| msg.clone());
            }
            Some("status") => info.status = Some(msg.clone()),
            Some("select") => info.selected = text(msg, "id"),
            Some("tool") => {
                info.tool = text(msg, "tool");
                if let Some(space) = text(msg, "space") {
                    info.space = Some(space);
                }
            }
            _ => return false,
        }
        true
    }

    /// Sends a message to one session's game, or to every connected one. Returns how many got it.
    pub fn send(&self, session: Option<&str>, msg: &Value) -> usize {
        let text = msg.to_string();
        let sessions = self.sessions.lock().expect("links lock poisoned");
        sessions
            .iter()
            .filter(|(id, _)| session.is_none_or(|s| s == id.as_str()))
            .filter_map(|(_, s)| s.tx.as_ref())
            .filter(|(_, tx)| tx.send(text.clone()).is_ok())
            .count()
    }

    /// The hierarchies of the running games (game mode, connected), for the trace report.
    #[must_use]
    pub fn game_trees(&self) -> Vec<Vec<Value>> {
        let sessions = self.sessions.lock().expect("links lock poisoned");
        sessions
            .values()
            .filter(|s| s.tx.is_some() && s.info.mode.as_deref() == Some("game"))
            .map(|s| s.info.tree.clone())
            .collect()
    }

    /// Forgets a session's canvas selection (a Game view "Pick" waits for the next one).
    pub fn clear_selected(&self, session: &str) {
        if let Some(s) = self
            .sessions
            .lock()
            .expect("links lock poisoned")
            .get_mut(session)
        {
            s.info.selected = None;
        }
    }

    /// Notes the last screenshot or clip saved from a session (or why it wasn't).
    pub fn set_capture(&self, session: &str, capture: Value) {
        if let Some(s) = self
            .sessions
            .lock()
            .expect("links lock poisoned")
            .get_mut(session)
        {
            s.info.capture = Some(capture);
        }
    }

    /// The recorder of a game's session, while its link is open.
    pub(super) fn recorder(&self, session: &str) -> Option<mpsc::Sender<super::recorder::SinkCmd>> {
        self.recorders
            .lock()
            .expect("links lock poisoned")
            .get(session)
            .cloned()
    }

    fn set_recorder(&self, session: &str, tx: Option<mpsc::Sender<super::recorder::SinkCmd>>) {
        let mut map = self.recorders.lock().expect("links lock poisoned");
        match tx {
            Some(tx) => map.insert(session.to_owned(), tx),
            None => map.remove(session),
        };
    }

    /// Ids of the sessions with a live connection.
    #[must_use]
    pub fn connected(&self) -> Vec<String> {
        let sessions = self.sessions.lock().expect("links lock poisoned");
        let mut ids: Vec<String> = sessions
            .iter()
            .filter(|(_, s)| s.tx.is_some())
            .map(|(id, _)| id.clone())
            .collect();
        ids.sort();
        ids
    }

    /// Clears a session's console.
    pub fn clear_logs(&self, session: &str) {
        if let Some(s) = self
            .sessions
            .lock()
            .expect("links lock poisoned")
            .get_mut(session)
        {
            s.info.logs.clear();
        }
    }

    /// Keeps the last batch of file changes for the game toolbar.
    pub fn set_batch(&self, batch: ChangeBatch) {
        *self.batch.lock().expect("links lock poisoned") = Some(batch);
    }

    #[must_use]
    pub fn state(&self) -> LinkState {
        let sessions = self.sessions.lock().expect("links lock poisoned");
        let mut list: Vec<LinkSession> = sessions.values().map(|s| s.info.clone()).collect();
        list.sort_by(|a, b| a.id.cmp(&b.id));
        LinkState {
            sessions: list,
            batch: self.batch.lock().expect("links lock poisoned").clone(),
        }
    }
}

/// An `issue` message from the runtime: `{ code, message, ref?, node?, file? }`.
fn game_issue(msg: &Value) -> GameIssue {
    GameIssue {
        code: text(msg, "code").unwrap_or_else(|| "runtime".to_owned()),
        message: text(msg, "message").unwrap_or_default(),
        r#ref: text(msg, "ref"),
        node: text(msg, "node"),
        file: text(msg, "file"),
        at: now_ms(),
    }
}

/// A drag in the game's editor: same path as an inspector edit, unsaved until Save.
async fn canvas_edit(
    daemon: &std::sync::Arc<super::Daemon>,
    handle: &std::sync::Arc<super::ProjectHandle>,
    session: &str,
    value: &Value,
) {
    let file = text(value, "file").unwrap_or_default();
    let ops = value
        .get("ops")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let group = text(value, "group");
    if let Err(err) = daemon
        .apply_edit(
            handle,
            &file,
            ops,
            group,
            "Edit in canvas",
            Some(session),
            true,
        )
        .await
    {
        tracing::warn!(file, err = err.message, "live edit rejected");
    }
}

/// Serves one game's link socket until it closes.
#[allow(clippy::too_many_lines)]
pub async fn serve(
    daemon: std::sync::Arc<super::Daemon>,
    handle: std::sync::Arc<super::ProjectHandle>,
    session: String,
    socket: axum::extract::ws::WebSocket,
) {
    use axum::extract::ws::Message;
    use futures_util::{SinkExt as _, StreamExt as _};

    let (mut sink, mut stream) = socket.split();
    let (conn, mut outbox) = handle.links.attach(&session);
    daemon.publish_parts(&handle, &["link"]).await;
    let writer = tokio::spawn(async move {
        while let Some(text) = outbox.recv().await {
            if sink.send(Message::Text(text.into())).await.is_err() {
                break;
            }
        }
    });
    // The clip this game is recording, written piece by piece (Studio captures, the
    // `MediaRecorder` fallback).
    let mut clip: Option<Clip> = None;
    // The game's recorder (encoded chunks as binary frames), made on its first `rec-config`.
    let mut recorder: Option<mpsc::Sender<super::recorder::SinkCmd>> = None;
    while let Some(Ok(message)) = stream.next().await {
        let frame = match message {
            Message::Text(frame) => frame,
            Message::Binary(bytes) => {
                let Some(tx) = &recorder else { continue };
                match mosim_media::Chunk::parse(&bytes) {
                    // Never wait on the disk here: a full queue drops the chunk (and says so).
                    Ok(chunk) => {
                        if tx.try_send(super::recorder::SinkCmd::Chunk(chunk)).is_err() {
                            tracing::warn!("recorder queue full: chunk dropped");
                        }
                    }
                    Err(e) => tracing::debug!(err = %e, "binary link frame ignored"),
                }
                continue;
            }
            Message::Close(_) => break,
            _ => continue,
        };
        let Ok(value) = serde_json::from_str::<Value>(&frame) else {
            continue;
        };
        if value.get("type").and_then(Value::as_str) == Some("command") {
            // Undo/redo pressed while the canvas has focus.
            let project = crate::api::ProjectRef {
                project: handle.id.clone(),
            };
            let result = match text(&value, "name").as_deref() {
                Some("undo") => daemon.content_undo(project).await,
                Some("redo") => daemon.content_redo(project).await,
                _ => continue,
            };
            if let Err(err) = result {
                tracing::warn!(err = err.message, "link command failed");
            }
            continue;
        }
        match value.get("type").and_then(Value::as_str) {
            // A page load (or a content reload) starts a new run: what the last one reported
            // is replaced as it recurs.
            Some("hello" | "issue-reset") => {
                if let Err(err) = game::replace_run(&handle.project(), &session, Vec::new()) {
                    tracing::warn!(err = %err, "game issues");
                }
            }
            // Dev plays for Retention (doc 22): the game's own funnel, from Play.
            Some("retention") => {
                daemon.retention_events(&handle, value).await;
                continue;
            }
            // A quit strip: the last seconds before a session ended without moving on.
            Some("retention-strip") => {
                daemon.retention_strip(&handle, value).await;
                continue;
            }
            Some("issue") => {
                if let Err(err) = game::record(&handle.project(), &session, game_issue(&value)) {
                    tracing::warn!(err = %err, "game issues");
                }
                continue;
            }
            _ => {}
        }
        if let Some(cmd) = super::recorder::control(&value) {
            let tx = recorder.get_or_insert_with(|| {
                let tx = recorder_for(&daemon, &handle, &session);
                handle.links.set_recorder(&session, Some(tx.clone()));
                tx
            });
            if tx.send(cmd).await.is_err() {
                tracing::warn!("recorder stopped");
            }
            continue;
        }
        if let Some(kind @ ("capture-shot" | "record-piece" | "record-end" | "capture-failed")) =
            value.get("type").and_then(Value::as_str)
        {
            let note = capture_message(&handle, kind, &value, &mut clip);
            if let Some(note) = note {
                handle.links.set_capture(&session, note);
                daemon.publish_parts(&handle, &["link", "studio"]).await;
            }
            continue;
        }
        if value.get("type").and_then(Value::as_str) == Some("scenario-shot") {
            // Scene view's open game pictured the Scenario it settled on (doc 29).
            daemon.scenario_live_shot(&handle, &value).await;
            continue;
        }
        if value.get("type").and_then(Value::as_str) == Some("scenario-trace") {
            // What a Scenario used while the editor's game ran it (doc 29).
            daemon.scenario_trace(&handle, &value).await;
            continue;
        }
        if value.get("type").and_then(Value::as_str) == Some("code-edit") {
            daemon.code_edit_from_link(&handle, &session, value).await;
            continue;
        }
        if value.get("type").and_then(Value::as_str) == Some("patch") {
            canvas_edit(&daemon, &handle, &session, &value).await;
            continue;
        }
        if handle.links.apply(&session, &value) {
            daemon.publish_parts(&handle, &["link"]).await;
        }
    }
    writer.abort();
    // A game closed or reloaded mid-clip: keep what was recorded.
    if let Some(c) = clip.take() {
        handle
            .links
            .set_capture(&session, c.finish(&handle.project()));
        daemon.publish_parts(&handle, &["studio"]).await;
    }
    // Dropping the queue ends the recorder, which keeps what was recorded.
    if recorder.take().is_some() {
        handle.links.set_recorder(&session, None);
    }
    handle.links.detach(&session, conn);
    daemon.publish_parts(&handle, &["link"]).await;
}

/// A recorder for one game link: its saved/failed notes show on the session and refresh Studio.
fn recorder_for(
    daemon: &std::sync::Arc<super::Daemon>,
    handle: &std::sync::Arc<super::ProjectHandle>,
    session: &str,
) -> mpsc::Sender<super::recorder::SinkCmd> {
    let rt = tokio::runtime::Handle::current();
    let (daemon, h, session) = (daemon.clone(), handle.clone(), session.to_owned());
    let notify: super::recorder::Notify = std::sync::Arc::new(move |note| {
        h.links.set_capture(&session, note);
        let (daemon, h) = (daemon.clone(), h.clone());
        rt.spawn(async move { daemon.publish_parts(&h, &["link", "studio"]).await });
    });
    super::recorder::spawn(handle.project(), notify)
}

/// A clip being recorded: pieces are appended to `<name>.<ext>.part`, renamed when it ends.
struct Clip {
    name: String,
    path: std::path::PathBuf,
    file: std::fs::File,
    next: u64,
}

impl Clip {
    fn part(&self) -> std::path::PathBuf {
        let mut name = self.path.clone().into_os_string();
        name.push(".part");
        std::path::PathBuf::from(name)
    }

    fn finish(self, project: &mosim_project::Project) -> Value {
        let part = self.part();
        drop(self.file);
        let saved = self.next > 0 && std::fs::rename(&part, &self.path).is_ok();
        if !saved {
            let _ = std::fs::remove_file(&part);
        }
        capture_note(
            project,
            &self.name,
            "clip",
            saved.then_some(self.path.as_path()),
            (!saved).then_some("nothing was recorded"),
        )
    }
}

pub(super) fn capture_note(
    project: &mosim_project::Project,
    name: &str,
    kind: &str,
    path: Option<&std::path::Path>,
    error: Option<&str>,
) -> Value {
    let mut v = serde_json::json!({ "name": name, "kind": kind, "at": now_ms() });
    if let Some(p) = path.and_then(|p| project.relative(p)) {
        v["path"] = Value::String(p);
    }
    if let Some(e) = error {
        v["error"] = Value::String(e.to_owned());
    }
    v
}

/// Saves a screenshot or clip piece the game sent into Studio's captures. Returns the note to
/// show when one was saved or failed.
fn capture_message(
    handle: &super::ProjectHandle,
    kind: &str,
    msg: &Value,
    clip: &mut Option<Clip>,
) -> Option<Value> {
    use std::io::Write as _;

    use base64::Engine as _;
    let project = handle.project();
    let name = text(msg, "name").unwrap_or_default();
    let b64 = |s: &str| base64::engine::general_purpose::STANDARD.decode(s).ok();
    match kind {
        "capture-shot" => {
            let png = text(msg, "png")
                .and_then(|d| d.strip_prefix("data:image/png;base64,").and_then(b64));
            let saved = png.and_then(|png| {
                let path = mosim_engine::studio::capture_path(&project, &name, "png").ok()?;
                mosim_project::fsutil::write_atomic(&path, &png).ok()?;
                Some(path)
            });
            Some(capture_note(
                &project,
                &name,
                "shot",
                saved.as_deref(),
                saved.is_none().then_some("couldn't save the picture"),
            ))
        }
        "record-piece" => {
            let seq = msg.get("seq").and_then(Value::as_u64).unwrap_or(0);
            let data = text(msg, "data").and_then(|d| b64(&d))?;
            if seq == 0 || clip.as_ref().is_some_and(|c| c.name != name) {
                if let Some(old) = clip.take() {
                    old.finish(&project);
                }
                // MP4 where the game's browser records it, else WebM.
                let ext = match text(msg, "ext").as_deref() {
                    Some("mp4") => "mp4",
                    _ => "webm",
                };
                let path = mosim_engine::studio::capture_path(&project, &name, ext).ok()?;
                let mut part = path.clone().into_os_string();
                part.push(".part");
                let file = std::fs::File::create(&part).ok()?;
                *clip = Some(Clip {
                    name: name.clone(),
                    path,
                    file,
                    next: 0,
                });
            }
            let c = clip.as_mut()?;
            if seq != c.next {
                tracing::debug!(seq, want = c.next, "clip piece out of order");
                return None;
            }
            if let Err(e) = c.file.write_all(&data) {
                tracing::warn!(err = %e, "clip piece not written");
                return None;
            }
            c.next += 1;
            None
        }
        "record-end" => match clip.take() {
            Some(c) if c.name == name => Some(c.finish(&project)),
            other => {
                *clip = other;
                Some(capture_note(
                    &project,
                    &name,
                    "clip",
                    None,
                    Some("nothing was recorded"),
                ))
            }
        },
        _ => Some(capture_note(
            &project,
            &name,
            "shot",
            None,
            Some(text(msg, "error").as_deref().unwrap_or("failed")),
        )),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn keeps_session_state() {
        let links = Links::default();
        let (conn, mut rx) = links.attach("game");
        assert!(links.apply(
            "game",
            &json!({ "type": "hello", "engine": "phaser", "version": "4", "mode": "game" })
        ));
        assert!(links.apply("game", &json!({ "type": "tree", "nodes": [{ "id": "a" }] })));
        assert!(links.apply(
            "game",
            &json!({ "type": "rects", "rects": { "a": { "x": 1 } } })
        ));
        assert!(links.apply(
            "game",
            &json!({ "type": "log", "level": "warn", "message": "hi" })
        ));
        assert!(!links.apply("game", &json!({ "type": "nope" })));
        assert!(links.apply(
            "game",
            &json!({ "type": "scenarios", "scenarios": [{ "id": "jump-pit", "name": "Jump over the pit" }] })
        ));
        assert!(links.apply(
            "game",
            &json!({ "type": "watch", "values": { "air": 0.6 }, "units": { "air": "s" } })
        ));
        assert!(links.apply(
            "game",
            &json!({ "type": "watch", "values": { "air": 0.8 } })
        ));
        assert!(links.apply(
            "game",
            &json!({ "type": "applied", "level": "rebuild", "files": ["actors/hero.actor.json"], "count": 3 })
        ));
        assert_eq!(
            links.state().sessions[0].applied.as_ref().unwrap()["count"],
            3
        );
        assert!(links.apply(
            "game",
            &json!({ "type": "take", "take": { "scenario": "pit", "seed": 7, "events": [], "ms": 900 } })
        ));
        assert_eq!(
            links.state().sessions[0].take.as_ref().unwrap()["scenario"],
            "pit"
        );

        let state = links.state();
        let s = &state.sessions[0];
        assert_eq!(s.scenarios.len(), 1);
        assert_eq!(s.watches["air"], json!({ "value": 0.8, "unit": "s" }));
        assert!(s.connected);
        assert_eq!(s.engine.as_deref(), Some("phaser"));
        assert_eq!(s.tree.len(), 1);
        assert_eq!(s.logs[0].level, "warn");

        assert_eq!(links.send(Some("game"), &json!({ "type": "pause" })), 1);
        assert_eq!(rx.try_recv().unwrap(), r#"{"type":"pause"}"#);
        assert_eq!(links.send(Some("scene"), &json!({ "type": "pause" })), 0);

        // A newer connection for the same session survives the old one closing.
        let (newer, _rx2) = links.attach("game");
        links.detach("game", conn);
        assert!(links.state().sessions[0].connected);
        links.detach("game", newer);
        assert!(!links.state().sessions[0].connected);
        assert_eq!(links.state().sessions[0].tree.len(), 1);
    }
}
