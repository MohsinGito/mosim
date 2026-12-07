//! Terminals (doc 10 Agents · Terminals, doc 11 `pty`): plain shells in the project, and the
//! terminal every agent session runs its CLI in (id `s-<session>`; a resume starts the CLI
//! again in the same terminal).
//!
//! Each terminal runs an emulator at the PTY's size, with its own scrollback: it is what the
//! terminal shows. A window that attaches gets the emulator's state (scrollback rows, then the
//! exact screen and modes), like a terminal host restoring a session, never a replay of raw
//! bytes (full-screen CLIs draw by diff, so a replay leaves stale rows). After that, the window
//! streams the raw output on from the offset it got to; the last [`RECENT`] bytes are kept for
//! that, and a window further behind gets the state again instead of the backlog.
//!
//! Typing for the user (a reply, a comment's tag) goes through [`Pty::type_keys`]: it waits for
//! the program's line editor (bracketed paste on), pastes, and sends Enter once the program has
//! drawn the paste — no timers guessing when the program is ready.

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use ts_rs::TS;

use super::handlers::blocking;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{Ack, PtyIdParams, PtyOpenParams, PtyResizeParams, PtyTypeParams, RpcErrorCode};

/// Raw output kept for windows streaming on from an offset.
const RECENT: usize = 512 * 1024;
/// Rows the emulator keeps above the screen (what an attaching window can scroll back to).
const HISTORY_ROWS: usize = 5_000;
/// Longest wait for a program's line editor before typing anyway.
const READY_WAIT: Duration = Duration::from_secs(20);
/// Longest wait for a program to draw a paste before sending Enter.
const ECHO_WAIT: Duration = Duration::from_secs(1);
/// Turns off what a program that ended left on (alternate screen, mouse, bracketed paste,
/// hidden cursor, colours), as a terminal host does for a pane whose program exited.
const MODE_RESET: &[u8] =
    b"\x1b[?1049l\x1b[?2004l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1l\x1b>\x1b[?25h\x1b[0m";

/// A terminal's output: the recent raw bytes, the offset just past the last one, and the
/// emulator they drive.
struct Output {
    recent: VecDeque<u8>,
    end: u64,
    term: vt100::Parser,
}

/// Rows and cols as the emulator takes them (it has no empty sizes).
fn screen_size(rows: u16, cols: u16) -> (std::num::NonZeroU16, std::num::NonZeroU16) {
    let n = |v: u16| std::num::NonZeroU16::new(v.max(1)).unwrap_or(std::num::NonZeroU16::MIN);
    (n(rows), n(cols))
}

impl Output {
    fn new(rows: u16, cols: u16) -> Self {
        let (rows, cols) = screen_size(rows, cols);
        Self {
            recent: VecDeque::new(),
            end: 0,
            term: vt100::Parser::new(rows, cols, HISTORY_ROWS),
        }
    }

    /// Appends output; returns the new end offset.
    fn push(&mut self, chunk: &[u8]) -> u64 {
        self.term.process(chunk);
        self.recent.extend(chunk);
        self.end += chunk.len() as u64;
        let over = self.recent.len().saturating_sub(RECENT);
        // Any cut is safe: a window reading on gets bytes right after its own, and one behind
        // the cut gets the state.
        self.recent.drain(..over);
        self.end
    }

    fn resize(&mut self, rows: u16, cols: u16) {
        let (rows, cols) = screen_size(rows, cols);
        self.term.screen_mut().set_size(rows, cols);
    }

    /// The PTY's size as (rows, cols).
    fn size(&self) -> (u16, u16) {
        let (rows, cols) = self.term.screen().size();
        (rows.get(), cols.get())
    }

    /// Whether the program has its line editor up (it turned bracketed paste on).
    fn takes_input(&self) -> bool {
        self.term.screen().bracketed_paste()
    }

    /// Bytes that make a fresh terminal of this size show exactly this one: its scrollback
    /// rows (they scroll off as they're written), then the screen, cursor and input modes.
    /// On the alternate screen the program owns the whole screen, so just that.
    fn state(&self) -> Vec<u8> {
        let screen = self.term.screen();
        let mut out = String::from("\x1b[0m");
        if screen.alternate_screen() {
            out.push_str("\x1b[?1049h");
        } else {
            // Every row, scrollback first, as text and colours ('\n' between unwrapped rows):
            // written into a fresh terminal the last screenful stays on screen and the rest
            // scrolls into its history.
            let mut rows = String::new();
            let mut capture = vt100::capture::BasicFormattedCaptureState::default();
            let _ = screen.write_contents_formatted_basic(
                &mut rows,
                vt100::capture::BasicFormattedCaptureRange::Full(&mut capture),
            );
            out.push_str(&rows.replace('\n', "\r\n"));
            out.push_str("\x1b[0m");
        }
        out.push_str(&screen.state_formatted());
        out.into_bytes()
    }

    /// See [`Pty::read_from`].
    fn read_from(&self, from: Option<u64>) -> (Vec<u8>, u64, bool) {
        let start = self.end - self.recent.len() as u64;
        match from {
            Some(from) if (start..=self.end).contains(&from) => {
                let skip = usize::try_from(from - start).unwrap_or(usize::MAX);
                (
                    self.recent.iter().skip(skip).copied().collect(),
                    self.end,
                    false,
                )
            }
            _ => (self.state(), self.end, true),
        }
    }
}

/// Keystrokes typed for the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Keys {
    /// Text as one bracketed paste (newlines stay in it).
    Paste(String),
    /// One plain typed line (newlines become spaces): the program reads it as typed.
    Line(String),
}

/// A terminal as the Agents tab lists it (topic `terminals`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PtyInfo {
    pub id: String,
    pub project: Option<String>,
    pub title: String,
    pub command: Vec<String>,
    pub started: f64,
    pub exited: bool,
    pub exit_code: Option<u32>,
    /// The agent session running in it (the Agents tab lists those under their session).
    pub session: Option<String>,
}

/// The process side of a terminal: replaced when a session's CLI starts again.
struct Proc {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn portable_pty::ChildKiller + Send + Sync>,
    pid: Option<u32>,
}

pub struct Pty {
    info: Mutex<PtyInfo>,
    proc: Mutex<Proc>,
    output: Mutex<Output>,
    /// The output's end offset, bumped on every write.
    end: watch::Sender<u64>,
    /// Whether the program has its line editor up (see [`Output::takes_input`]).
    ready: watch::Sender<bool>,
    /// Held while typing for the user, so two inputs never interleave.
    typing: tokio::sync::Mutex<()>,
    exited: AtomicBool,
    /// Bumped per process, so an old process's exit doesn't mark the new one.
    generation: AtomicU64,
    /// When something last wrote to the program's input (the user's keys, a reply).
    last_input: Mutex<Instant>,
}

/// Called once with the exit code when a terminal's process ends.
pub type OnExit = Box<dyn FnOnce(Option<u32>) + Send>;

/// What to run in a terminal.
pub struct PtySpawn {
    /// Reuse (or create) this id; `None` makes a new `t<n>`.
    pub id: Option<String>,
    pub project: Option<String>,
    pub title: String,
    /// The user's shell when empty.
    pub command: Vec<String>,
    pub cols: u16,
    pub rows: u16,
    pub env: Vec<(String, String)>,
    pub session: Option<String>,
    pub on_exit: Option<OnExit>,
}

impl Pty {
    fn new(info: PtyInfo, proc: Proc, rows: u16, cols: u16) -> Self {
        Self {
            info: Mutex::new(info),
            proc: Mutex::new(proc),
            output: Mutex::new(Output::new(rows, cols)),
            end: watch::channel(0).0,
            ready: watch::channel(false).0,
            typing: tokio::sync::Mutex::new(()),
            exited: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            last_input: Mutex::new(Instant::now()),
        }
    }

    /// The output from offset `from` on, with the offset it ends at. With `from` `None`, or
    /// older than what is kept, it is the terminal's state (see [`Output::state`]) and `reset`
    /// is true.
    pub fn read_from(&self, from: Option<u64>) -> (Vec<u8>, u64, bool) {
        self.output
            .lock()
            .expect("pty output lock poisoned")
            .read_from(from)
    }

    /// What the terminal shows, scrollback included, as bytes a terminal replays (session
    /// records save it as the terminal log).
    pub fn screen(&self) -> Vec<u8> {
        self.output
            .lock()
            .expect("pty output lock poisoned")
            .state()
    }

    /// Waits on the output's end offset.
    pub fn watch_end(&self) -> watch::Receiver<u64> {
        self.end.subscribe()
    }

    /// Whether a window is showing this terminal now.
    pub fn watched(&self) -> bool {
        self.end.receiver_count() > 0
    }

    pub fn write(&self, data: &[u8]) {
        if self.exited.load(Ordering::SeqCst) {
            return;
        }
        *self.last_input.lock().expect("pty input lock poisoned") = Instant::now();
        let mut p = self.proc.lock().expect("pty proc lock poisoned");
        let _ = p.writer.write_all(data);
        let _ = p.writer.flush();
    }

    /// Writes off the async runtime: a write blocks while the program isn't reading.
    async fn write_async(self: &Arc<Self>, data: Vec<u8>) {
        let pty = Arc::clone(self);
        let _ = tokio::task::spawn_blocking(move || pty.write(&data)).await;
    }

    /// Types for the user, as a person at the keyboard would: waits for the program's line
    /// editor, types the keys, and with `submit` presses Enter once the program has drawn
    /// them (a paste a program is still taking in would swallow an Enter sent with it).
    pub async fn type_keys(self: &Arc<Self>, keys: Keys, submit: bool) {
        let _turn = self.typing.lock().await;
        let mut ready = self.ready.subscribe();
        if tokio::time::timeout(READY_WAIT, ready.wait_for(|r| *r))
            .await
            .is_err()
        {
            tracing::debug!("terminal input mode never came up; typing anyway");
        }
        let bytes = match keys {
            Keys::Paste(text) => format!("\x1b[200~{text}\x1b[201~"),
            Keys::Line(line) => line.replace(['\n', '\r'], " "),
        };
        let mut drawn = self.end.subscribe();
        drawn.mark_unchanged();
        self.write_async(bytes.into_bytes()).await;
        if submit {
            let _ = tokio::time::timeout(ECHO_WAIT, drawn.changed()).await;
            self.write_async(b"\r".to_vec()).await;
        }
    }

    /// How long since anything wrote to the program's input (since it opened, if nothing did).
    pub fn since_input(&self) -> Duration {
        self.last_input
            .lock()
            .expect("pty input lock poisoned")
            .elapsed()
    }

    /// Its process id (the leader of the process's own session and group).
    pub fn pid(&self) -> Option<u32> {
        self.proc.lock().expect("pty proc lock poisoned").pid
    }

    /// Whether its process is still running.
    pub fn alive(&self) -> bool {
        !self.exited.load(Ordering::SeqCst)
    }

    /// Kills its process (the terminal and its scrollback stay).
    pub fn kill(&self) {
        let _ = self
            .proc
            .lock()
            .expect("pty proc lock poisoned")
            .killer
            .kill();
    }

    fn push(&self, chunk: &[u8]) {
        let (end, ready) = {
            let mut out = self.output.lock().expect("pty output lock poisoned");
            (out.push(chunk), out.takes_input())
        };
        self.end.send_replace(end);
        self.ready
            .send_if_modified(|r| std::mem::replace(r, ready) != ready);
    }
}

#[derive(Default)]
pub struct Ptys {
    map: Mutex<HashMap<String, Arc<Pty>>>,
    next: AtomicU32,
}

impl Ptys {
    /// Takes a terminal out of the list (the caller kills it).
    pub fn remove(&self, id: &str) -> Option<Arc<Pty>> {
        self.map.lock().expect("ptys lock poisoned").remove(id)
    }

    pub fn get(&self, id: &str) -> Option<Arc<Pty>> {
        self.map
            .lock()
            .expect("ptys lock poisoned")
            .get(id)
            .cloned()
    }

    pub fn list(&self) -> Vec<PtyInfo> {
        let mut list: Vec<PtyInfo> = self
            .map
            .lock()
            .expect("ptys lock poisoned")
            .values()
            .map(|p| p.info.lock().expect("pty info lock poisoned").clone())
            .collect();
        list.sort_by(|a, b| a.started.total_cmp(&b.started));
        list
    }

    /// Kills a project's terminals (it was closed).
    pub fn close_project(&self, project: &str) {
        let mut map = self.map.lock().expect("ptys lock poisoned");
        let ids: Vec<String> = map
            .iter()
            .filter(|(_, p)| {
                p.info
                    .lock()
                    .expect("pty info lock poisoned")
                    .project
                    .as_deref()
                    == Some(project)
            })
            .map(|(id, _)| id.clone())
            .collect();
        let gone: Vec<Arc<Pty>> = ids.iter().filter_map(|id| map.remove(id)).collect();
        drop(map);
        for p in gone {
            p.kill();
        }
    }

    /// Kills every terminal (shutdown).
    pub fn close_all(&self) {
        let all: Vec<Arc<Pty>> = self
            .map
            .lock()
            .expect("ptys lock poisoned")
            .drain()
            .map(|(_, p)| p)
            .collect();
        for p in all {
            p.kill();
        }
    }
}

fn default_shell() -> Vec<String> {
    #[cfg(windows)]
    {
        vec![std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".to_owned())]
    }
    #[cfg(not(windows))]
    {
        vec![std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_owned())]
    }
}

impl Daemon {
    pub(crate) fn publish_terminals(&self) {
        if self.hub.is_watched("terminals")
            && let Ok(v) = serde_json::to_value(self.ptys.list())
        {
            self.hub.publish("terminals", v);
        }
    }

    /// Runs a command in a terminal: a new one, or (with an id that exists) the same terminal
    /// again once its last process ended, its scrollback kept.
    #[allow(clippy::too_many_lines)]
    pub(crate) fn spawn_pty(self: &Arc<Self>, spawn: PtySpawn) -> RpcResult<PtyInfo> {
        let cwd = match spawn.project.as_deref() {
            Some(p) => self.project(p)?.root(),
            None => dirs::home_dir().unwrap_or_default(),
        };
        let command = if spawn.command.is_empty() {
            default_shell()
        } else {
            spawn.command
        };
        let failed = |e: String| {
            rpc_error(
                RpcErrorCode::Internal,
                format!("could not open a terminal: {e}"),
            )
        };
        let existing = spawn.id.as_deref().and_then(|id| self.ptys.get(id));
        if existing.as_ref().is_some_and(|p| p.alive()) {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                "that terminal is still running",
            ));
        }
        // Started again, it keeps the size its windows gave the terminal.
        let (rows, cols) = existing
            .as_ref()
            .map_or((spawn.rows.max(4), spawn.cols.max(10)), |p| {
                p.output.lock().expect("pty output lock poisoned").size()
            });
        let pair = native_pty_system()
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| failed(e.to_string()))?;
        let mut builder = CommandBuilder::new(&command[0]);
        builder.args(&command[1..]);
        builder.cwd(&cwd);
        builder.env_remove("MOSIM_TOKEN");
        builder.env("TERM", "xterm-256color");
        builder.env("COLORTERM", "truecolor");
        for (k, v) in spawn.env {
            builder.env(k, v);
        }
        let mut child = pair
            .slave
            .spawn_command(builder)
            .map_err(|e| failed(e.to_string()))?;
        drop(pair.slave);
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| failed(e.to_string()))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| failed(e.to_string()))?;
        let proc = Proc {
            writer,
            master: pair.master,
            killer: child.clone_killer(),
            pid: child.process_id(),
        };
        let id = spawn
            .id
            .unwrap_or_else(|| format!("t{}", self.ptys.next.fetch_add(1, Ordering::SeqCst) + 1));
        let info = PtyInfo {
            id: id.clone(),
            project: spawn.project,
            title: if spawn.title.trim().is_empty() {
                format!("shell {}", id.trim_start_matches('t'))
            } else {
                spawn.title
            },
            command,
            started: mosim_engine::sessions::now(),
            exited: false,
            exit_code: None,
            session: spawn.session,
        };
        let (pty, generation) = if let Some(pty) = existing {
            *pty.info.lock().expect("pty info lock poisoned") = info.clone();
            *pty.proc.lock().expect("pty proc lock poisoned") = proc;
            let generation = pty.generation.fetch_add(1, Ordering::SeqCst) + 1;
            pty.exited.store(false, Ordering::SeqCst);
            if info.session.is_some() {
                // An agent's conversation opened again: a full reset, as a fresh terminal (the
                // CLI draws the conversation itself).
                pty.push(b"\x1bc");
            } else {
                pty.push(b"\r\n\x1b[2m[started again]\x1b[0m\r\n");
            }
            (pty, generation)
        } else {
            let pty = Arc::new(Pty::new(info.clone(), proc, rows, cols));
            self.ptys
                .map
                .lock()
                .expect("ptys lock poisoned")
                .insert(id.clone(), Arc::clone(&pty));
            (pty, 0)
        };

        // Output: a blocking reader thread feeding scrollback and the broadcast.
        let pty2 = Arc::clone(&pty);
        std::thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => pty2.push(&buf[..n]),
                }
            }
        });
        // Exit: wait on the child, then mark the terminal (unless a newer process took it).
        let daemon = Arc::clone(self);
        let on_exit = spawn.on_exit;
        std::thread::spawn(move || {
            let code = child.wait().ok().map(|s| s.exit_code());
            if pty.generation.load(Ordering::SeqCst) == generation {
                pty.exited.store(true, Ordering::SeqCst);
                let agent = {
                    let mut info = pty.info.lock().expect("pty info lock poisoned");
                    info.exited = true;
                    info.exit_code = code;
                    info.session.is_some()
                };
                // An agent's terminal opens its conversation again by itself; no marker between.
                // Its modes went with it; a shell's terminal also says it ended.
                pty.push(MODE_RESET);
                if !agent {
                    pty.push(b"\r\n\x1b[2m[process exited]\x1b[0m\r\n");
                }
                daemon.publish_terminals();
            }
            if let Some(on_exit) = on_exit {
                on_exit(code);
            }
        });
        self.publish_terminals();
        Ok(info)
    }

    pub(crate) async fn pty_open(self: &Arc<Self>, params: PtyOpenParams) -> RpcResult<PtyInfo> {
        let daemon = Arc::clone(self);
        blocking(move || {
            daemon.spawn_pty(PtySpawn {
                id: None,
                project: params.project,
                title: params.title.unwrap_or_default(),
                command: params.command.unwrap_or_default(),
                cols: params.cols.unwrap_or(100),
                rows: params.rows.unwrap_or(30),
                env: Vec::new(),
                session: None,
                on_exit: None,
            })
        })
        .await
    }

    pub(crate) async fn pty_resize(self: &Arc<Self>, params: PtyResizeParams) -> RpcResult<Ack> {
        let pty = self
            .ptys
            .get(&params.id)
            .ok_or_else(|| rpc_error(RpcErrorCode::NotFound, "no such terminal"))?;
        blocking(move || {
            let (rows, cols) = (params.rows.max(4), params.cols.max(10));
            // Output read meanwhile is drawn at the new size: resize both under the output lock.
            let mut out = pty.output.lock().expect("pty output lock poisoned");
            let ok = pty
                .proc
                .lock()
                .expect("pty proc lock poisoned")
                .master
                .resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .is_ok();
            if ok {
                out.resize(rows, cols);
            }
            Ok(Ack { ok })
        })
        .await
    }

    /// Types text in a terminal for the user once its program takes input (see
    /// [`Pty::type_keys`]); with `submit`, it's sent.
    pub(crate) async fn pty_type(self: &Arc<Self>, params: PtyTypeParams) -> RpcResult<Ack> {
        let pty = self
            .ptys
            .get(&params.id)
            .filter(|p| p.alive())
            .ok_or_else(|| rpc_error(RpcErrorCode::NotFound, "no such terminal"))?;
        pty.type_keys(Keys::Paste(params.text), params.submit).await;
        Ok(Ack { ok: true })
    }

    pub(crate) async fn pty_close(self: &Arc<Self>, params: PtyIdParams) -> RpcResult<Ack> {
        let daemon = Arc::clone(self);
        blocking(move || {
            let pty = daemon
                .ptys
                .map
                .lock()
                .expect("ptys lock poisoned")
                .remove(&params.id);
            if let Some(pty) = &pty {
                pty.kill();
            }
            daemon.publish_terminals();
            Ok(Ack { ok: pty.is_some() })
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::Output;

    fn fresh(rows: u16, cols: u16) -> vt100::Parser {
        let (rows, cols) = super::screen_size(rows, cols);
        vt100::Parser::new(rows, cols, super::HISTORY_ROWS)
    }

    /// A screen drawn by diff (cursor moves over rows drawn before) rebuilds exactly in a fresh
    /// emulator, where replaying the bytes would not.
    #[test]
    fn the_state_rebuilds_a_full_screen_drawn_by_diff() {
        let mut out = Output::new(4, 20);
        out.push(b"\x1b[?1049h\x1b[?1006h\x1b[?1003h\x1b[2J\x1b[Hrow one\r\nrow two");
        out.push(b"\x1b[1;5HONE");
        let (state, _, reset) = out.read_from(None);
        assert!(reset);
        let mut term = fresh(4, 20);
        term.process(&state);
        let screen = term.screen();
        assert!(screen.alternate_screen());
        assert_eq!(screen.contents(), "row ONE\nrow two");
        assert_eq!(
            screen.mouse_protocol_mode(),
            vt100::MouseProtocolMode::AnyMotion
        );
    }

    /// Scrollback comes back as rows in the history and the screen as it was, cursor and
    /// input modes included, with no row twice.
    #[test]
    fn the_state_rebuilds_scrollback_and_screen() {
        let mut out = Output::new(3, 10);
        for i in 0..8 {
            out.push(format!("line {i}\r\n").as_bytes());
        }
        out.push(b"\x1b[?2004h\x1b[31m$ ab\x1b[1D");
        let mut term = fresh(3, 10);
        term.process(&out.state());
        let (want, got) = (out.term.screen(), term.screen());
        assert_eq!(got.contents(), want.contents());
        assert_eq!(got.cursor_position(), want.cursor_position());
        assert!(got.bracketed_paste());
        assert_eq!(got.scrollback_len(), want.scrollback_len());
        term.screen_mut().set_scrollback(usize::MAX);
        assert!(term.screen().contents().starts_with("line 0\nline 1"));
    }

    /// A window streams on from its offset; one behind what's kept gets the state.
    #[test]
    fn reads_go_on_from_an_offset() {
        let mut out = Output::new(4, 20);
        let mid = out.push(b"hello ");
        let end = out.push(b"world");
        assert_eq!(out.read_from(Some(mid)), (b"world".to_vec(), end, false));
        assert_eq!(out.read_from(Some(end)), (Vec::new(), end, false));
        for _ in 0..=(super::RECENT / 1024) {
            out.push(&[b'x'; 1024]);
        }
        assert!(out.read_from(Some(mid)).2);
    }

    /// A program is ready for typing once it turns bracketed paste on.
    #[test]
    fn input_is_ready_with_bracketed_paste() {
        let mut out = Output::new(4, 20);
        out.push(b"loading");
        assert!(!out.takes_input());
        out.push(b"\x1b[?2004h> ");
        assert!(out.takes_input());
        out.push(super::MODE_RESET);
        assert!(!out.takes_input());
    }
}
