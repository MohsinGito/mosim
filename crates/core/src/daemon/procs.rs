//! Processes the daemon runs for a game (doc 11, Processes): the dev servers and backends from
//! `project.json` `run`, with their logs ring-buffered (last 5k lines), and clean process-tree
//! kills on every OS (process groups on macOS/Linux, `taskkill /T` on Windows).

use std::collections::{HashMap, VecDeque};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use ts_rs::TS;

use super::handlers::blocking;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{Ack, ProcParams, ProjectRef, RpcErrorCode};

const MAX_LINES: usize = 5000;
/// Lines carried by the `procs` topic per process.
const TOPIC_LINES: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ProcStatus {
    #[default]
    Stopped,
    Running,
    Exited,
    Failed,
}

/// A run command and its process, for the `project/<id>/procs` topic.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProcInfo {
    pub name: String,
    pub cmd: String,
    /// The port this run uses: the one Mosim gave it while running (another when the
    /// project's was taken), else the project's.
    pub port: Option<u16>,
    pub status: ProcStatus,
    pub pid: Option<u32>,
    pub started: Option<f64>,
    pub exit_code: Option<i32>,
    /// Something answers on `port` (this process, or one started outside Mosim when this one
    /// isn't running).
    pub port_open: bool,
    /// The last lines of output.
    pub lines: Vec<String>,
}

#[derive(Default)]
struct Proc {
    pid: Option<u32>,
    status: ProcStatus,
    started: Option<f64>,
    exit_code: Option<i32>,
    lines: VecDeque<String>,
    /// The command it runs (for the ledger).
    cmd: String,
    /// The port Mosim gave this run.
    port: Option<u16>,
    /// Bumped on every start, so an old process's exit doesn't overwrite a new one.
    generation: u64,
}

/// Every process the daemon runs, keyed `(project, name)`.
#[derive(Default)]
pub struct Procs {
    map: Mutex<HashMap<(String, String), Proc>>,
    /// `procs/<daemon pid>.json` in the data dir: the process groups this daemon started, so a later
    /// daemon can stop ones left running when this one ended without cleaning up (a crash or
    /// kill -9).
    ledger: Option<std::path::PathBuf>,
    /// Each watched project's last published ports, so the port watcher only publishes changes.
    seen: Mutex<HashMap<String, Ports>>,
}

/// Each run command's port and whether it answers.
type Ports = Vec<(Option<u16>, bool)>;

/// A started process group, as written to the ledger.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Started {
    pid: u32,
    cmd: String,
}

/// Kills a process and everything it started.
pub use mosim_engine::util::kill_tree;

/// Reaps the ledger of every daemon in `dir` that is no longer running (other live daemons, like a
/// browser-mode core beside the app's, keep theirs).
fn reap_ended(dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(pid) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .and_then(|s| s.parse::<u32>().ok())
        else {
            continue;
        };
        if pid != std::process::id() && !alive(pid) {
            reap_orphans(&path);
        }
    }
}

/// Whether a process with this pid exists.
#[cfg(unix)]
fn alive(pid: u32) -> bool {
    std::process::Command::new("kill")
        .args(["-0", &pid.to_string()])
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// Without a cheap check, every daemon counts as running (nothing is reaped).
#[cfg(not(unix))]
fn alive(_: u32) -> bool {
    true
}

/// Stops the process groups a previous daemon recorded in `ledger` and left running. A pid only
/// counts while it still leads its own group and runs the recorded command, so a reused pid is
/// never touched.
fn reap_orphans(ledger: &std::path::Path) {
    let Ok(started) = mosim_project::fsutil::read_json::<Vec<Started>>(ledger) else {
        return;
    };
    for s in started {
        if still_ours(&s) {
            tracing::info!(pid = s.pid, cmd = %s.cmd, "stopping a dev server left by the last run");
            kill_tree(s.pid);
        }
    }
    let _ = std::fs::remove_file(ledger);
}

/// Whether `s.pid` is still the group leader running `s.cmd`.
#[cfg(unix)]
fn still_ours(s: &Started) -> bool {
    let Ok(out) = std::process::Command::new("ps")
        .args(["-o", "pgid=,command=", "-p", &s.pid.to_string()])
        .stderr(Stdio::null())
        .output()
    else {
        return false;
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.trim();
    let Some((pgid, command)) = line.split_once(char::is_whitespace) else {
        return false;
    };
    pgid.trim().parse::<u32>().ok() == Some(s.pid) && command.contains(s.cmd.trim())
}

/// Windows has no process groups to check, so nothing is reaped there.
#[cfg(not(unix))]
fn still_ours(_: &Started) -> bool {
    false
}

/// A command run through the platform shell, in its own process group.
#[must_use]
pub fn shell_command(cmd: &str) -> tokio::process::Command {
    #[cfg(windows)]
    let mut c = {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/C", cmd]);
        c
    };
    #[cfg(not(windows))]
    let mut c = {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-c", cmd]);
        c
    };
    own_group(&mut c);
    c
}

/// Puts a child in its own process group so [`kill_tree`] reaches its children.
pub fn own_group(c: &mut tokio::process::Command) {
    #[cfg(unix)]
    c.process_group(0);
    #[cfg(not(unix))]
    let _ = c;
}

/// How long a stopped run gets to let go of its port before Mosim looks for another.
const RELEASE: Duration = Duration::from_secs(3);

/// Whether nothing listens on `port` and Mosim could listen there.
fn port_free(port: u16) -> bool {
    !port_open(port) && std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// The port a run starts on: the project's when free, else (when the command takes Mosim's
/// port) the next free one, so several games and stray copies never collide. `taken` are ports
/// Mosim's other runs hold; `released` waits for a run Mosim just stopped to let go.
fn pick_port(wanted: u16, taken: &[u16], movable: bool, released: bool) -> Result<u16, String> {
    let deadline = std::time::Instant::now() + RELEASE;
    while released && !port_free(wanted) && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    let free = |p: u16| !taken.contains(&p) && port_free(p);
    if free(wanted) {
        return Ok(wanted);
    }
    if !movable {
        return Err(format!(
            "Port {wanted} is used by something Mosim didn't start, and this command can't move \
             to another port. Stop it and try again."
        ));
    }
    (wanted.saturating_add(1)..=wanted.saturating_add(200))
        .find(|&p| free(p))
        .ok_or_else(|| format!("No free port near {wanted}"))
}

/// The processes listening on `port`.
fn listeners(port: u16) -> Vec<u32> {
    #[cfg(unix)]
    let out = std::process::Command::new("lsof")
        .args(["-nP", "-t", &format!("-iTCP:{port}"), "-sTCP:LISTEN"])
        .stderr(Stdio::null())
        .output();
    #[cfg(windows)]
    let out = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            &format!(
                "Get-NetTCPConnection -LocalPort {port} -State Listen | \
                 Select-Object -ExpandProperty OwningProcess"
            ),
        ])
        .stderr(Stdio::null())
        .output();
    out.map(|o| {
        String::from_utf8_lossy(&o.stdout)
            .lines()
            .filter_map(|l| l.trim().parse().ok())
            .filter(|&pid| pid != 0 && pid != std::process::id())
            .collect()
    })
    .unwrap_or_default()
}

/// Stops one process (not its group: a copy started outside Mosim may share a terminal's).
fn kill_one(pid: u32) {
    #[cfg(unix)]
    let _ = std::process::Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .stderr(Stdio::null())
        .status();
    #[cfg(windows)]
    let _ = std::process::Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

fn port_open(port: u16) -> bool {
    use std::net::{SocketAddr, TcpStream};
    let addrs: [SocketAddr; 2] = [
        SocketAddr::from(([127, 0, 0, 1], port)),
        SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, port)),
    ];
    addrs
        .iter()
        .any(|a| TcpStream::connect_timeout(a, Duration::from_millis(80)).is_ok())
}

impl Procs {
    /// Procs that keep a ledger in `dir`, after stopping what ended daemons left running there.
    #[must_use]
    pub fn with_ledger(dir: &std::path::Path) -> Self {
        reap_ended(dir);
        Self {
            map: Mutex::default(),
            ledger: Some(dir.join(format!("{}.json", std::process::id()))),
            seen: Mutex::default(),
        }
    }

    /// Rewrites the ledger from the running processes.
    fn save_ledger(&self) {
        let Some(path) = &self.ledger else { return };
        let started: Vec<Started> = {
            let map = self.map.lock().expect("procs lock poisoned");
            map.values()
                .filter_map(|p| {
                    Some(Started {
                        pid: p.pid?,
                        cmd: p.cmd.clone(),
                    })
                })
                .collect()
        };
        let result = if started.is_empty() {
            match std::fs::remove_file(path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
                _ => Ok(()),
            }
        } else {
            path.parent()
                .map_or(Ok(()), std::fs::create_dir_all)
                .map_err(anyhow::Error::from)
                .and_then(|()| {
                    mosim_project::fsutil::write_json(path, &started).map_err(anyhow::Error::from)
                })
        };
        if let Err(e) = result {
            tracing::warn!(error = %e, "could not write the process ledger");
        }
    }

    fn push_line(&self, key: &(String, String), generation: u64, line: String) {
        let mut map = self.map.lock().expect("procs lock poisoned");
        if let Some(p) = map.get_mut(key).filter(|p| p.generation == generation) {
            if p.lines.len() >= MAX_LINES {
                p.lines.pop_front();
            }
            p.lines.push_back(line);
        }
    }

    /// The state of a project's run commands.
    pub fn infos(&self, project: &str, config: &mosim_project::ProjectConfig) -> Vec<ProcInfo> {
        let map = self.map.lock().expect("procs lock poisoned");
        config
            .run
            .iter()
            .map(|(name, run)| {
                let p = map.get(&(project.to_owned(), name.clone()));
                let port = p
                    .filter(|p| p.status == ProcStatus::Running)
                    .and_then(|p| p.port)
                    .or(run.port);
                ProcInfo {
                    name: name.clone(),
                    cmd: run.cmd.clone(),
                    port,
                    status: p.map(|p| p.status).unwrap_or_default(),
                    pid: p.and_then(|p| p.pid),
                    started: p.and_then(|p| p.started),
                    exit_code: p.and_then(|p| p.exit_code),
                    port_open: port.is_some_and(port_open),
                    lines: p
                        .map(|p| {
                            p.lines
                                .iter()
                                .skip(p.lines.len().saturating_sub(TOPIC_LINES))
                                .cloned()
                                .collect()
                        })
                        .unwrap_or_default(),
                }
            })
            .collect()
    }

    /// The ports Mosim's running processes hold, except `(project, name)`'s own.
    fn ports_taken(&self, except: &(String, String)) -> Vec<u16> {
        let map = self.map.lock().expect("procs lock poisoned");
        map.iter()
            .filter(|(k, p)| *k != except && p.status == ProcStatus::Running)
            .filter_map(|(_, p)| p.port)
            .collect()
    }

    /// Whether `generation` is still the live run of `(project, name)`.
    fn is_current(&self, key: &(String, String), generation: u64) -> bool {
        let map = self.map.lock().expect("procs lock poisoned");
        map.get(key)
            .is_some_and(|p| p.generation == generation && p.status == ProcStatus::Running)
    }

    fn stop(&self, project: &str, name: &str) -> bool {
        let mut map = self.map.lock().expect("procs lock poisoned");
        let Some(p) = map.get_mut(&(project.to_owned(), name.to_owned())) else {
            return false;
        };
        let Some(pid) = p.pid.take() else {
            return false;
        };
        p.status = ProcStatus::Stopped;
        p.generation += 1;
        drop(map);
        kill_tree(pid);
        self.save_ledger();
        true
    }

    /// Stops every process of a project (on close) or of every project (on shutdown).
    pub fn stop_all(&self, project: Option<&str>) {
        let keys: Vec<(String, String)> = self
            .map
            .lock()
            .expect("procs lock poisoned")
            .keys()
            .filter(|(p, _)| project.is_none_or(|x| x == p))
            .cloned()
            .collect();
        for (p, n) in keys {
            self.stop(&p, &n);
        }
    }
}

/// How often the port watcher looks.
const WATCH_EVERY: Duration = Duration::from_secs(2);

/// Notices ports that open or close on their own (a copy started or stopped outside Mosim, a
/// server that crashed its listener) and republishes those projects' processes.
pub(crate) fn watch_ports(daemon: &Arc<Daemon>) {
    if tokio::runtime::Handle::try_current().is_err() {
        return;
    }
    let weak = Arc::downgrade(daemon);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(WATCH_EVERY).await;
            let Some(daemon) = weak.upgrade() else { return };
            for topic in daemon.hub.watched_with_prefix("project/") {
                let Some(id) = topic
                    .strip_prefix("project/")
                    .and_then(|r| r.strip_suffix("/procs"))
                else {
                    continue;
                };
                let Ok(handle) = daemon.project(id) else {
                    continue;
                };
                let config = handle.project().config;
                let d = Arc::clone(&daemon);
                let key = id.to_owned();
                let ports = tokio::task::spawn_blocking(move || {
                    d.procs
                        .infos(&key, &config)
                        .into_iter()
                        .map(|p| (p.port, p.port_open))
                        .collect::<Vec<_>>()
                })
                .await
                .unwrap_or_default();
                let changed = {
                    let mut seen = daemon.procs.seen.lock().expect("procs lock poisoned");
                    seen.insert(id.to_owned(), ports.clone())
                        .is_some_and(|old| old != ports)
                };
                if changed {
                    daemon.publish_procs(id).await;
                }
            }
        }
    });
}

/// Publishes once the port answers, so the UI (and the game frame waiting on it) knows the
/// server is up even when it prints nothing more. Gives up when this run ends or after 3 min.
fn watch_port(daemon: Arc<Daemon>, key: (String, String), generation: u64, port: u16) {
    tokio::spawn(async move {
        let deadline = std::time::Instant::now() + Duration::from_secs(180);
        while std::time::Instant::now() < deadline && daemon.procs.is_current(&key, generation) {
            if tokio::task::spawn_blocking(move || port_open(port))
                .await
                .unwrap_or(false)
            {
                daemon.publish_procs(&key.0).await;
                return;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    });
}

/// Records how a run ended, unless a newer run of the same command replaced it.
fn watch_exit(
    daemon: Arc<Daemon>,
    key: (String, String),
    generation: u64,
    mut child: tokio::process::Child,
) {
    tokio::spawn(async move {
        let status = child.wait().await;
        {
            let mut map = daemon.procs.map.lock().expect("procs lock poisoned");
            if let Some(p) = map.get_mut(&key).filter(|p| p.generation == generation) {
                p.pid = None;
                p.exit_code = status
                    .as_ref()
                    .ok()
                    .and_then(std::process::ExitStatus::code);
                p.status = match status {
                    Ok(s) if s.success() => ProcStatus::Exited,
                    _ => ProcStatus::Failed,
                };
                p.lines
                    .push_back(format!("[exited {}]", p.exit_code.unwrap_or(-1)));
            }
        }
        daemon.procs.save_ledger();
        daemon.publish_procs(&key.0).await;
    });
}

fn pump<R: AsyncRead + Unpin + Send + 'static>(
    daemon: Arc<Daemon>,
    key: (String, String),
    generation: u64,
    reader: R,
) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        let mut last_publish = std::time::Instant::now();
        loop {
            // A quiet stream still flushes its last lines (Vite goes silent after "ready").
            let next = tokio::time::timeout(Duration::from_millis(300), lines.next_line()).await;
            match next {
                Ok(Ok(Some(line))) => {
                    daemon.procs.push_line(&key, generation, strip_ansi(&line));
                    if last_publish.elapsed() > Duration::from_millis(250) {
                        last_publish = std::time::Instant::now();
                        daemon.publish_procs(&key.0).await;
                    }
                }
                Ok(_) => break,
                Err(_) => {
                    if last_publish.elapsed() > Duration::from_millis(250) {
                        last_publish = std::time::Instant::now();
                        daemon.publish_procs(&key.0).await;
                    }
                }
            }
        }
        daemon.publish_procs(&key.0).await;
    });
}

/// Removes terminal colour codes from a log line.
#[must_use]
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

/// The run command with Mosim's dev link, when it starts Vite (doc 29).
fn linked_command(
    game: &mosim_project::Project,
    cmd: &str,
) -> Option<mosim_engine::runtime_pkg::DevCommand> {
    match mosim_engine::runtime_pkg::ensure_link(game) {
        Ok(config) => mosim_engine::runtime_pkg::dev_command(game, cmd, &config),
        Err(e) => {
            tracing::warn!(error = %e, "could not write the dev link");
            None
        }
    }
}

/// `node_modules/.bin` first on `PATH` (as package managers do), and the game's own Vite
/// config when its script names one.
fn with_link_env(cmd: &mut tokio::process::Command, l: &mosim_engine::runtime_pkg::DevCommand) {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let joined =
        std::env::join_paths(std::iter::once(l.bin.clone()).chain(std::env::split_paths(&path)))
            .unwrap_or(path);
    cmd.env("PATH", joined);
    if let Some(c) = &l.game_config {
        cmd.env(mosim_engine::runtime_pkg::GAME_CONFIG_ENV, c);
    }
}

impl Daemon {
    pub(crate) async fn publish_procs(self: &Arc<Self>, project: &str) {
        if let Ok(handle) = self.project(project) {
            self.publish_parts(&handle, &["procs"]).await;
        }
    }

    /// The port a run starts on (see [`pick_port`]), pinned on a linked command.
    async fn run_port(
        &self,
        key: &(String, String),
        wanted: u16,
        linked: &mut Option<mosim_engine::runtime_pkg::DevCommand>,
        released: bool,
    ) -> RpcResult<u16> {
        let taken = self.procs.ports_taken(key);
        let movable = linked.is_some();
        let port =
            tokio::task::spawn_blocking(move || pick_port(wanted, &taken, movable, released))
                .await
                .map_err(|e| rpc_error(RpcErrorCode::Internal, e.to_string()))?
                .map_err(|e| rpc_error(RpcErrorCode::Invalid, e))?;
        if let Some(l) = linked {
            l.cmd = mosim_engine::runtime_pkg::on_port(&l.cmd, port);
        }
        Ok(port)
    }

    /// Starts a run command (stops its old process first).
    pub(crate) async fn start_proc(self: &Arc<Self>, project: &str, name: &str) -> RpcResult<()> {
        let handle = self.project(project)?;
        let game = handle.project();
        // The game plays its content with Mosim's runtime copy: bring it up to this Mosim's
        // before the game runs, so the editor and the game speak the same version.
        let runtime = mosim_engine::runtime_pkg::state(&game);
        if runtime.wired && runtime.copied && !runtime.current {
            if let Err(e) = mosim_engine::runtime_pkg::write(&game) {
                tracing::warn!(project, error = %e, "could not update the game's runtime copy");
            }
        }
        let config = &game.config;
        let run = config.run.get(name).cloned().ok_or_else(|| {
            rpc_error(
                RpcErrorCode::NotFound,
                format!("project.json has no run command {name:?}"),
            )
        })?;
        let key = (project.to_owned(), name.to_owned());
        let released = self.procs.stop(project, name);
        // A plain game (doc 29) gets Mosim's dev link from Mosim's own Vite config; the game's
        // files stay as they are.
        let mut linked = (!runtime.wired)
            .then(|| linked_command(&game, &run.cmd))
            .flatten();
        // Mosim hands out the port: the project's, or the next free one when it is taken and the
        // command takes Mosim's (a linked Vite does). Others keep theirs (`PORT` is a hint).
        let port = match run.port {
            Some(wanted) => Some(self.run_port(&key, wanted, &mut linked, released).await?),
            None => None,
        };
        let mut cmd = shell_command(linked.as_ref().map_or(&run.cmd, |l| &l.cmd));
        if let Some(l) = &linked {
            with_link_env(&mut cmd, l);
        }
        cmd.current_dir(handle.root())
            .env_remove("MOSIM_TOKEN")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(false);
        if let Some(port) = port {
            cmd.env("PORT", port.to_string());
        }
        let mut child = cmd.spawn().map_err(|e| {
            rpc_error(
                RpcErrorCode::Internal,
                format!("could not start {:?}: {e}", run.cmd),
            )
        })?;
        let generation = {
            let mut map = self.procs.map.lock().expect("procs lock poisoned");
            let p = map.entry(key.clone()).or_default();
            p.generation += 1;
            p.pid = child.id();
            p.status = ProcStatus::Running;
            p.started = Some(mosim_engine::sessions::now());
            p.exit_code = None;
            p.port = port;
            // What actually runs, so a later daemon recognises it in the ledger.
            p.cmd = linked
                .as_ref()
                .map_or_else(|| run.cmd.clone(), |l| l.cmd.clone());
            p.lines.push_back(format!("$ {}", run.cmd));
            if let Some(l) = &linked {
                p.lines
                    .push_back(format!("[mosim] with the dev link: {}", l.cmd));
            }
            if let (Some(wanted), Some(port)) = (run.port, port)
                && wanted != port
            {
                p.lines.push_back(format!(
                    "[mosim] port {wanted} is in use, so this run uses {port}"
                ));
            }
            p.generation
        };
        self.procs.save_ledger();
        if let Some(out) = child.stdout.take() {
            pump(Arc::clone(self), key.clone(), generation, out);
        }
        if let Some(err) = child.stderr.take() {
            pump(Arc::clone(self), key.clone(), generation, err);
        }
        if let Some(port) = port {
            watch_port(Arc::clone(self), key.clone(), generation, port);
        }
        watch_exit(Arc::clone(self), key, generation, child);
        self.publish_procs(project).await;
        Ok(())
    }

    /// The game's run commands: status, port and last lines of output (`mosim run list`).
    pub(crate) async fn proc_list(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<Vec<ProcInfo>> {
        let config = self.project(&params.project)?.project().config;
        let daemon = Arc::clone(self);
        blocking(move || Ok(daemon.procs.infos(&params.project, &config))).await
    }

    pub(crate) async fn proc_start(self: &Arc<Self>, params: ProcParams) -> RpcResult<Ack> {
        self.start_proc(&params.project, &params.name).await?;
        Ok(Ack { ok: true })
    }

    pub(crate) async fn proc_stop(self: &Arc<Self>, params: ProcParams) -> RpcResult<Ack> {
        let stopped = self.procs.stop(&params.project, &params.name);
        self.publish_procs(&params.project).await;
        Ok(Ack { ok: stopped })
    }

    pub(crate) async fn proc_restart(self: &Arc<Self>, params: ProcParams) -> RpcResult<Ack> {
        // Starting stops the old process and waits for it to let go of its port.
        self.start_proc(&params.project, &params.name).await?;
        Ok(Ack { ok: true })
    }

    /// Stops whatever Mosim didn't start that listens on a run command's port, then starts
    /// Mosim's own.
    pub(crate) async fn proc_free(self: &Arc<Self>, params: ProcParams) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let port = handle
            .project()
            .config
            .run
            .get(&params.name)
            .and_then(|r| r.port);
        self.procs.stop(&params.project, &params.name);
        if let Some(port) = port {
            blocking(move || {
                for pid in listeners(port) {
                    tracing::info!(
                        pid,
                        port,
                        "stopping a process Mosim didn't start on the port"
                    );
                    kill_one(pid);
                }
                let deadline = std::time::Instant::now() + RELEASE;
                while !port_free(port) && std::time::Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(100));
                }
                Ok(())
            })
            .await?;
        }
        self.start_proc(&params.project, &params.name).await?;
        Ok(Ack { ok: true })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn a_new_daemon_stops_servers_the_last_one_left() {
        let dir = tempfile::tempdir().unwrap();
        // A daemon that has ended (no process has pid u32::MAX - 1), and a live one.
        let ledger = dir.path().join(format!("{}.json", u32::MAX - 1));
        let live = dir.path().join(format!("{}.json", std::process::id()));
        // Left running: its own group, as `start_proc` makes them.
        let cmd = "sleep 30 && echo mosim-orphan";
        let mut child = shell_command(cmd).spawn().unwrap();
        let pid = child.id().unwrap();
        // A pid that isn't running what the ledger says is left alone.
        let stranger = Started {
            pid: std::process::id(),
            cmd: "not-this-command".into(),
        };
        mosim_project::fsutil::write_json(
            &ledger,
            &[
                Started {
                    pid,
                    cmd: cmd.into(),
                },
                stranger.clone(),
            ],
        )
        .unwrap();
        assert!(still_ours(&Started {
            pid,
            cmd: cmd.into()
        }));
        assert!(!still_ours(&stranger));

        // The live daemon's list (here: this test's own pid, so it reads as "this daemon") stays.
        std::fs::write(&live, "[]").unwrap();
        let _procs = Procs::with_ledger(dir.path());
        let status = tokio::time::timeout(Duration::from_secs(5), child.wait())
            .await
            .expect("the orphan was stopped")
            .unwrap();
        assert!(!status.success());
        assert!(!ledger.exists());
        assert!(live.exists());
    }
}
