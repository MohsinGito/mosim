//! Devices and toolchains (doc 16, B2/B3). Topics:
//!
//! - `devices`: every device the platforms see, kept live by their watch commands
//!   (`adb track-devices`) while someone listens, plus Wi-Fi pairing and running captures.
//! - `toolchains`: every platform's tools, the install running, and licences to accept.
//! - `project/<id>/device/<device>/<target>`: the target's app on a device: its log (the
//!   platform's, merged with the runtime's over the live link, frames source-mapped) and stats.
//!   Followed only while subscribed.
//!
//! The work is blocking (tools, `adb`), so it runs on threads that publish straight to the hub.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead as _, BufReader};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mosim_build::devices::{
    self as dev, ActionCtx, Device, DeviceAction, DeviceKind, DeviceStats, LogLevel, LogLine,
};
use mosim_build::platform::Reach;
use mosim_build::toolchain::{self, Licence, Progress, ToolState, ToolStatus};
use mosim_build::{PlatformId, Target, platform};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::handlers::blocking;
use super::{Daemon, ProjectHandle, RpcResult, internal, rpc_error};
use crate::api::{
    Ack, DeviceActionParams, DeviceActionResult, DeviceConnectParams, DeviceLogsParams,
    DevicePairParams, LicenceAcceptParams, RepairParams, RepairResult, RpcErrorCode,
    ToolLocateParams, ToolParams,
};

/// Lines a device log keeps (like dev servers' ring buffer).
const LOG_LINES: usize = 5000;
/// Lines the topic sends (the newest).
const TOPIC_LINES: usize = 1500;
/// The device-side port the live link is reached on (reversed to the daemon's real port).
pub const DEVICE_LINK_PORT: u16 = 7420;
/// How long a device watch outlives its last listener.
const WATCH_LINGER: Duration = Duration::from_secs(60);

/// Wi-Fi pairing by QR code, while it waits for the phone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Pairing {
    /// The QR code as SVG.
    pub svg: String,
    /// `waiting`, `paired` or `failed`.
    pub status: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DevicesState {
    pub devices: Vec<Device>,
    /// The devices list has been read at least once.
    pub ready: bool,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pairing: Option<Pairing>,
    /// Devices recording their screen.
    pub recording: Vec<String>,
    /// Devices shown in a mirror window.
    pub mirroring: Vec<String>,
}

/// A toolchain install, running or the last one.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ToolJob {
    /// The tool asked for; `steps` lists what it takes (the tools it needs first).
    pub tool: String,
    pub current: String,
    pub label: String,
    pub running: bool,
    #[ts(type = "number")]
    pub done: u64,
    #[ts(optional, type = "number")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    pub lines: Vec<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Stopped to show licences: accept them and install again.
    pub needs_licences: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ToolchainsState {
    pub tools: Vec<ToolStatus>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job: Option<ToolJob>,
    /// Licences waiting for the user, in full.
    pub licences: Vec<Licence>,
}

/// The `project/<id>/device/<device>/<target>` topic.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeviceLogs {
    pub device: String,
    pub target: String,
    pub lines: Vec<LogLine>,
    pub stats: DeviceStats,
    /// The app is running (its log is followed).
    pub running: bool,
    /// The game's live link session is connected (`device-<target>`).
    pub link: bool,
    /// What's going on when there are no lines yet.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Default)]
struct Follower {
    logs: DeviceLogs,
    buffer: VecDeque<LogLine>,
    seq: u64,
    dirty: bool,
}

/// Device and toolchain state shared by the daemon.
#[derive(Default)]
pub struct Devices {
    state: Mutex<DevicesState>,
    watching: AtomicBool,
    last_watched: Mutex<Option<Instant>>,
    /// Recordings and mirror windows: `(device, "record" | "mirror")`.
    children: Mutex<HashMap<(String, &'static str), Child>>,
    tools: Mutex<ToolchainsState>,
    tool_cancel: Mutex<Option<Arc<AtomicBool>>>,
    tool_pid: Mutex<Option<u32>>,
    followers: Mutex<HashMap<String, Arc<Mutex<Follower>>>>,
}

impl Devices {
    /// Stops recordings, mirrors and installs (on shutdown).
    pub fn kill_all(&self) {
        for (_, mut child) in self.children.lock().expect("devices lock").drain() {
            let _ = child.kill();
        }
        if let Some(flag) = self.tool_cancel.lock().expect("devices lock").as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
        if let Some(pid) = *self.tool_pid.lock().expect("devices lock") {
            super::procs::kill_tree(pid);
        }
    }

    fn find(&self, id: &str) -> Option<Device> {
        self.state
            .lock()
            .expect("devices lock")
            .devices
            .iter()
            .find(|d| d.id == id)
            .cloned()
    }

    fn mark_children(&self, state: &mut DevicesState) {
        let mut children = self.children.lock().expect("devices lock");
        children.retain(|_, c| matches!(c.try_wait(), Ok(None)));
        state.recording = children
            .keys()
            .filter(|(_, k)| *k == "record")
            .map(|(d, _)| d.clone())
            .collect();
        state.mirroring = children
            .keys()
            .filter(|(_, k)| *k == "mirror")
            .map(|(d, _)| d.clone())
            .collect();
    }
}

fn json<T: Serialize>(v: &T) -> serde_json::Value {
    serde_json::to_value(v).unwrap_or_default()
}

/// The device a request names: from the live list, else a fresh read.
fn lookup(daemon: &Daemon, id: &str) -> RpcResult<Device> {
    if let Some(d) = daemon.devices.find(id) {
        return Ok(d);
    }
    dev::all().into_iter().find(|d| d.id == id).ok_or_else(|| {
        rpc_error(
            RpcErrorCode::NotFound,
            format!("device {id} isn't connected"),
        )
    })
}

impl Daemon {
    // -----------------------------------------------------------------------------------------
    // The devices topic

    /// Topic `devices`. Starts the watch on first use.
    pub(crate) async fn devices_snapshot(self: &Arc<Self>) -> RpcResult<DevicesState> {
        self.ensure_device_watch();
        let ready = self.devices.state.lock().expect("devices lock").ready;
        if !ready {
            let daemon = Arc::clone(self);
            blocking(move || {
                daemon.refresh_devices(false);
                Ok(())
            })
            .await?;
        }
        let mut state = self.devices.state.lock().expect("devices lock").clone();
        self.devices.mark_children(&mut state);
        Ok(state)
    }

    /// Reads every platform's devices (blocking) and publishes when the list changed.
    fn refresh_devices(self: &Arc<Self>, publish: bool) {
        let list = dev::all();
        let changed = {
            let mut state = self.devices.state.lock().expect("devices lock");
            let changed = state.devices != list || !state.ready;
            state.devices = list;
            state.ready = true;
            changed
        };
        if changed && publish {
            self.publish_devices();
        }
    }

    fn publish_devices(&self) {
        let mut state = self.devices.state.lock().expect("devices lock").clone();
        self.devices.mark_children(&mut state);
        self.hub.publish("devices", json(&state));
    }

    /// Follows each platform's device watch while `devices` (or a device log) has listeners.
    fn ensure_device_watch(self: &Arc<Self>) {
        *self.devices.last_watched.lock().expect("devices lock") = Some(Instant::now());
        if self.devices.watching.swap(true, Ordering::SeqCst) {
            return;
        }
        let daemon = Arc::clone(self);
        std::thread::spawn(move || {
            let (tx, rx) = std::sync::mpsc::channel::<()>();
            let mut watchers: Vec<Child> = Vec::new();
            let mut started: Vec<PlatformId> = Vec::new();
            let mut last_full = Instant::now();
            loop {
                // (Re)start watch commands (a platform's tools may have been installed since).
                for p in platform::all() {
                    if started.contains(&p.id()) {
                        continue;
                    }
                    let Some(mut cmd) = p.watch_devices() else {
                        continue;
                    };
                    cmd.stdout(Stdio::piped()).stderr(Stdio::null());
                    if let Ok(mut child) = cmd.spawn() {
                        if let Some(out) = child.stdout.take() {
                            let tx = tx.clone();
                            std::thread::spawn(move || {
                                for _ in BufReader::new(out).lines().map_while(Result::ok) {
                                    if tx.send(()).is_err() {
                                        break;
                                    }
                                }
                            });
                        }
                        watchers.push(child);
                        started.push(p.id());
                    }
                }
                match rx.recv_timeout(Duration::from_secs(2)) {
                    Ok(()) => {
                        // A burst of lines is one change.
                        std::thread::sleep(Duration::from_millis(300));
                        while rx.try_recv().is_ok() {}
                        daemon.refresh_devices(true);
                    }
                    Err(_) if last_full.elapsed() > Duration::from_secs(15) => {
                        last_full = Instant::now();
                        daemon.refresh_devices(true);
                    }
                    Err(_) => {}
                }
                watchers.retain_mut(|c| matches!(c.try_wait(), Ok(None)));
                if watchers.is_empty() {
                    started.clear();
                }
                let listened = daemon.hub.is_watched("devices")
                    || !daemon
                        .hub
                        .watched_with_prefix("project/")
                        .iter()
                        .all(|t| !t.contains("/device/"));
                if listened {
                    *daemon.devices.last_watched.lock().expect("devices lock") =
                        Some(Instant::now());
                }
                let idle = daemon
                    .devices
                    .last_watched
                    .lock()
                    .expect("devices lock")
                    .is_none_or(|at| at.elapsed() > WATCH_LINGER);
                if idle {
                    break;
                }
            }
            for mut c in watchers {
                let _ = c.kill();
            }
            daemon.devices.watching.store(false, Ordering::SeqCst);
        });
    }

    /// The game URL a device or browser loads: the dev server with the live link, on ports the
    /// device reaches (`adb reverse` maps them for phones; a simulator, a browser or a desktop app
    /// is on this computer and reaches the daemon's own port). Starts the dev server if needed.
    pub(crate) async fn device_dev_url(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        target: &str,
        reach: Reach,
    ) -> RpcResult<(String, u16)> {
        let config = handle.project().config;
        let (name, run) = config
            .run
            .get_key_value("client")
            .or_else(|| config.run.iter().next())
            .ok_or_else(|| {
                rpc_error(
                    RpcErrorCode::Invalid,
                    "no dev server in project.json (run.client with a port): dev builds load the game from it",
                )
            })?;
        let port = run.port.ok_or_else(|| {
            rpc_error(
                RpcErrorCode::Invalid,
                format!("run.{name} in project.json has no port"),
            )
        })?;
        let running = self
            .procs
            .infos(&handle.id, &config)
            .iter()
            .any(|p| p.name == *name && (p.port_open || p.pid.is_some()));
        if !running {
            self.start_proc(&handle.id, name).await?;
        }
        let token = {
            let project = handle.project();
            blocking(move || Ok(dev::link_token(&project))).await?
        };
        let link_port = if reach == Reach::Reverse {
            DEVICE_LINK_PORT
        } else {
            self.config.port
        };
        let mut link = format!(
            "ws://localhost:{link_port}/link?project={}&session=device-{target}",
            handle.id
        );
        link.push_str("&token=");
        link.push_str(&token);
        let base = run
            .url
            .clone()
            .unwrap_or_else(|| format!("http://localhost:{port}/"));
        let sep = if base.contains('?') { '&' } else { '?' };
        Ok((
            format!("{base}{sep}mosim=game&mosimLink={}", encode(&link)),
            port,
        ))
    }

    // -----------------------------------------------------------------------------------------
    // Actions

    #[allow(clippy::too_many_lines)]
    pub(crate) async fn device_action(
        self: &Arc<Self>,
        params: DeviceActionParams,
    ) -> RpcResult<DeviceActionResult> {
        let handle = match &params.project {
            Some(p) => Some(self.project(p)?),
            None => None,
        };
        let dev_url = match (&handle, &params.target, params.action) {
            (Some(h), Some(t), DeviceAction::Launch | DeviceAction::Restart)
                if params.device.starts_with("browser:") =>
            {
                Some(self.device_dev_url(h, t, Reach::Local).await?.0)
            }
            _ => None,
        };
        let daemon = Arc::clone(self);
        let result = blocking(move || {
            let device = lookup(&daemon, &params.device)?;
            let plugin = platform::get(device.platform)
                .ok_or_else(|| rpc_error(RpcErrorCode::Invalid, "unknown platform"))?;
            let project = handle.as_ref().map(|h| h.project());
            let target: Option<Target> = match (&project, &params.target) {
                (Some(p), Some(t)) => Some(mosim_build::target::load(p, t)?),
                _ => None,
            };
            let artifact = match (&project, &target) {
                (Some(p), Some(t)) if params.action == DeviceAction::Install => {
                    newest_installable(p, &t.id, params.build.as_deref(), plugin, &device)
                }
                _ => None,
            };
            let media = project
                .as_ref()
                .map_or_else(|| toolchain::home().join("captures"), dev::media_dir);
            let key = (
                device.id.clone(),
                match params.action {
                    DeviceAction::Mirror => "mirror",
                    _ => "record",
                },
            );
            if params.action == DeviceAction::Mirror {
                if let Some(mut child) = daemon
                    .devices
                    .children
                    .lock()
                    .expect("devices lock")
                    .remove(&key)
                {
                    let _ = child.kill();
                    return Ok(DeviceActionResult {
                        message: "Mirror closed".into(),
                        file: None,
                    });
                }
            }
            let ctx = ActionCtx {
                device: &device,
                target: target.as_ref(),
                artifact: artifact.as_deref(),
                media_dir: &media,
                dev_url: dev_url.as_deref(),
            };
            let outcome = plugin.action(&ctx, params.action)?;
            if params.action == DeviceAction::StopRecord {
                if let Some(mut child) = daemon
                    .devices
                    .children
                    .lock()
                    .expect("devices lock")
                    .remove(&key)
                {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
            if let Some(child) = outcome.child {
                daemon
                    .devices
                    .children
                    .lock()
                    .expect("devices lock")
                    .insert(key, child);
            }
            let file = outcome.file.map(|f| {
                project
                    .as_ref()
                    .and_then(|p| p.relative(&f))
                    .unwrap_or_else(|| f.display().to_string())
            });
            Ok(DeviceActionResult {
                message: outcome.message,
                file,
            })
        })
        .await?;
        self.publish_devices();
        if matches!(params.action, DeviceAction::Shot | DeviceAction::StopRecord) {
            if let Some(h) = params.project.as_deref().and_then(|p| self.project(p).ok()) {
                self.publish_parts(&h, &["studio"]).await;
            }
        }
        if params.action == DeviceAction::Boot {
            let daemon = Arc::clone(self);
            std::thread::spawn(move || daemon.refresh_devices(true));
        }
        Ok(result)
    }

    pub(crate) async fn device_pair(self: &Arc<Self>, params: DevicePairParams) -> RpcResult<Ack> {
        blocking(move || {
            platform::android::pair(
                params.host.trim(),
                params.code.trim(),
                params.connect.as_deref().map(str::trim),
            )?;
            Ok(())
        })
        .await?;
        let daemon = Arc::clone(self);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(2));
            daemon.refresh_devices(true);
        });
        Ok(Ack { ok: true })
    }

    pub(crate) async fn device_connect(
        self: &Arc<Self>,
        params: DeviceConnectParams,
    ) -> RpcResult<Ack> {
        blocking(move || {
            platform::android::connect(params.addr.trim())?;
            Ok(())
        })
        .await?;
        let daemon = Arc::clone(self);
        std::thread::spawn(move || daemon.refresh_devices(true));
        Ok(Ack { ok: true })
    }

    /// Shows a QR code the phone scans (Wireless debugging › Pair with QR code) and pairs with
    /// the phone that answers, for two minutes. Progress is on the `devices` topic.
    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // the RPC table awaits every handler
    pub(crate) async fn device_pair_qr(
        self: &Arc<Self>,
        _params: crate::api::Empty,
    ) -> RpcResult<Pairing> {
        let alphabet = b"abcdefghijklmnopqrstuvwxyz0123456789";
        let name = format!("mosim-{}", dev::random(6, alphabet));
        let password = dev::random(10, alphabet);
        let text = platform::android::qr_text(&name, &password);
        let svg = dev::qr_svg(&text).ok_or_else(|| internal("could not make the QR code"))?;
        let pairing = Pairing {
            svg,
            status: "waiting".into(),
            message:
                "On the phone: Developer options › Wireless debugging › Pair device with QR code"
                    .into(),
        };
        self.devices.state.lock().expect("devices lock").pairing = Some(pairing.clone());
        self.publish_devices();
        self.ensure_device_watch();
        let daemon = Arc::clone(self);
        std::thread::spawn(move || {
            let result = platform::android::pair_qr(&name, &password, Duration::from_secs(120));
            {
                let mut state = daemon.devices.state.lock().expect("devices lock");
                if let Some(p) = &mut state.pairing {
                    match result {
                        Ok(msg) => {
                            p.status = "paired".into();
                            p.message = msg;
                        }
                        Err(e) => {
                            p.status = "failed".into();
                            p.message = e.to_string();
                        }
                    }
                }
            }
            daemon.publish_devices();
            std::thread::sleep(Duration::from_secs(2));
            daemon.refresh_devices(true);
        });
        Ok(pairing)
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // the RPC table awaits every handler
    pub(crate) async fn device_pair_close(
        self: &Arc<Self>,
        _params: crate::api::Empty,
    ) -> RpcResult<Ack> {
        self.devices.state.lock().expect("devices lock").pairing = None;
        self.publish_devices();
        Ok(Ack { ok: true })
    }

    // -----------------------------------------------------------------------------------------
    // Toolchains

    /// Topic `toolchains`.
    pub(crate) async fn toolchains_snapshot(self: &Arc<Self>) -> RpcResult<ToolchainsState> {
        let running = self
            .devices
            .tools
            .lock()
            .expect("devices lock")
            .job
            .as_ref()
            .is_some_and(|j| j.running);
        if !running {
            let tools = blocking(|| Ok(toolchain::all_tools())).await?;
            self.devices.tools.lock().expect("devices lock").tools = tools;
        }
        Ok(self.devices.tools.lock().expect("devices lock").clone())
    }

    fn publish_toolchains(&self) {
        let state = self.devices.tools.lock().expect("devices lock").clone();
        self.hub.publish("toolchains", json(&state));
    }

    /// After tools change, every project's Ready rows may have too.
    async fn publish_build_everywhere(self: &Arc<Self>) {
        for handle in self.open_projects() {
            self.publish_parts(&handle, &["build"]).await;
        }
    }

    pub(crate) async fn toolchain_install(
        self: &Arc<Self>,
        params: ToolParams,
    ) -> RpcResult<ToolJob> {
        let tools = blocking(|| {
            toolchain::clear_cache();
            Ok(toolchain::all_tools())
        })
        .await?;
        let Some(wanted) = tools.iter().find(|t| t.id == params.tool).cloned() else {
            return Err(rpc_error(
                RpcErrorCode::NotFound,
                format!("tool {} not found", params.tool),
            ));
        };
        // The tool and what it needs first, in order.
        let mut chain: Vec<ToolStatus> = Vec::new();
        #[allow(clippy::items_after_statements)]
        fn add(id: &str, tools: &[ToolStatus], chain: &mut Vec<ToolStatus>) {
            let Some(t) = tools.iter().find(|t| t.id == id) else {
                return;
            };
            for dep in &t.after {
                add(dep, tools, chain);
            }
            if !chain.iter().any(|c| c.id == t.id) && (!t.ok() || chain.is_empty() && t.id == id) {
                chain.push(t.clone());
            }
        }
        add(&wanted.id, &tools, &mut chain);
        chain.retain(|t| !t.ok() || t.id == wanted.id);
        if let Some(manual) = chain
            .iter()
            .find(|t| t.install == toolchain::InstallKind::Manual && !t.ok())
        {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                format!("{}: {}", manual.label, manual.detail),
            ));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut state = self.devices.tools.lock().expect("devices lock");
            if state.job.as_ref().is_some_and(|j| j.running) {
                return Err(rpc_error(
                    RpcErrorCode::Invalid,
                    "an install is already running",
                ));
            }
            state.tools = tools;
            state.job = Some(ToolJob {
                tool: wanted.id.clone(),
                current: chain.first().map_or_else(String::new, |t| t.id.clone()),
                label: wanted.label.clone(),
                running: true,
                ..ToolJob::default()
            });
        }
        *self.devices.tool_cancel.lock().expect("devices lock") = Some(Arc::clone(&cancel));
        self.publish_toolchains();
        let daemon = Arc::clone(self);
        let rt = tokio::runtime::Handle::current();
        std::thread::spawn(move || {
            let result = daemon.run_installs(&chain, &cancel);
            {
                let mut state = daemon.devices.tools.lock().expect("devices lock");
                state.tools = toolchain::all_tools();
                if let Some(job) = &mut state.job {
                    job.running = false;
                    match result {
                        Ok(needs) => job.needs_licences = needs,
                        Err(e) => job.error = Some(e),
                    }
                }
            }
            *daemon.devices.tool_pid.lock().expect("devices lock") = None;
            daemon.publish_toolchains();
            daemon.refresh_devices(true);
            rt.spawn(async move { daemon.publish_build_everywhere().await });
        });
        Ok(self
            .devices
            .tools
            .lock()
            .expect("devices lock")
            .job
            .clone()
            .unwrap_or_default())
    }

    /// Installs each tool in turn (blocking). `Ok(true)`: stopped at a licence to accept.
    fn run_installs(&self, chain: &[ToolStatus], cancel: &AtomicBool) -> Result<bool, String> {
        let mut last_publish = Instant::now();
        for tool in chain {
            let plugin = platform::get(tool.platform).ok_or("unknown platform")?;
            // Re-read: an earlier install may have made this one need (or not need) a licence.
            let fresh = plugin
                .tools(None)
                .into_iter()
                .find(|t| t.id == tool.id)
                .unwrap_or_else(|| tool.clone());
            if fresh.ok() && fresh.id != chain.last().map_or("", |t| t.id.as_str()) {
                continue;
            }
            if fresh.state == ToolState::Licence {
                let licences = plugin.licences().map_err(|e| e.to_string())?;
                let mut state = self.devices.tools.lock().expect("devices lock");
                state.licences = licences;
                if let Some(job) = &mut state.job {
                    job.lines
                        .push(format!("{}: accept the licence to go on", fresh.label));
                }
                return Ok(true);
            }
            let plan = plugin.install_plan(&tool.id).map_err(|e| e.to_string())?;
            {
                let mut state = self.devices.tools.lock().expect("devices lock");
                if let Some(job) = &mut state.job {
                    job.current.clone_from(&tool.id);
                    job.label.clone_from(&plan.label);
                    job.done = 0;
                    job.total = None;
                    job.lines.push(format!("▸ {}", plan.label));
                }
            }
            self.publish_toolchains();
            let mut on_line = |l: &str| {
                let mut state = self.devices.tools.lock().expect("devices lock");
                if let Some(job) = &mut state.job {
                    job.lines.push(l.to_owned());
                    if job.lines.len() > 200 {
                        job.lines.drain(..50);
                    }
                }
                drop(state);
                if last_publish.elapsed() > Duration::from_millis(300) {
                    last_publish = Instant::now();
                    self.publish_toolchains();
                }
            };
            let mut bytes_publish = Instant::now();
            let mut on_bytes = |done: u64, total: Option<u64>| {
                if let Some(job) = self
                    .devices
                    .tools
                    .lock()
                    .expect("devices lock")
                    .job
                    .as_mut()
                {
                    job.done = done;
                    job.total = total;
                }
                if bytes_publish.elapsed() > Duration::from_millis(400) {
                    bytes_publish = Instant::now();
                    self.publish_toolchains();
                }
            };
            let mut on_pid = |pid| *self.devices.tool_pid.lock().expect("devices lock") = pid;
            let mut progress = Progress {
                on_line: &mut on_line,
                on_bytes: &mut on_bytes,
                on_pid: &mut on_pid,
                cancelled: cancel,
            };
            toolchain::install(&plan, &mut progress).map_err(|e| format!("{}: {e}", plan.label))?;
        }
        Ok(false)
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // the RPC table awaits every handler
    pub(crate) async fn toolchain_cancel(
        self: &Arc<Self>,
        _params: crate::api::Empty,
    ) -> RpcResult<Ack> {
        if let Some(flag) = self
            .devices
            .tool_cancel
            .lock()
            .expect("devices lock")
            .as_ref()
        {
            flag.store(true, Ordering::SeqCst);
        }
        if let Some(pid) = *self.devices.tool_pid.lock().expect("devices lock") {
            super::procs::kill_tree(pid);
        }
        Ok(Ack { ok: true })
    }

    pub(crate) async fn toolchain_licences(
        self: &Arc<Self>,
        _params: crate::api::Empty,
    ) -> RpcResult<Vec<Licence>> {
        let licences = blocking(|| {
            let mut out = Vec::new();
            for p in platform::all() {
                out.extend(p.licences()?);
            }
            Ok(out)
        })
        .await?;
        self.devices
            .tools
            .lock()
            .expect("devices lock")
            .licences
            .clone_from(&licences);
        self.publish_toolchains();
        Ok(licences)
    }

    pub(crate) async fn toolchain_accept(
        self: &Arc<Self>,
        params: LicenceAcceptParams,
    ) -> RpcResult<Vec<Licence>> {
        let left = blocking(move || {
            let mut left = Vec::new();
            for p in platform::all() {
                left.extend(p.accept_licences(&params.ids)?);
            }
            toolchain::clear_cache();
            Ok(left)
        })
        .await?;
        {
            let mut state = self.devices.tools.lock().expect("devices lock");
            state.licences.clone_from(&left);
            if let Some(job) = &mut state.job {
                job.needs_licences = false;
            }
        }
        let tools = blocking(|| Ok(toolchain::all_tools())).await?;
        self.devices.tools.lock().expect("devices lock").tools = tools;
        self.publish_toolchains();
        Ok(left)
    }

    pub(crate) async fn toolchain_locate(
        self: &Arc<Self>,
        params: ToolLocateParams,
    ) -> RpcResult<Ack> {
        blocking(move || {
            let path = std::path::Path::new(params.path.trim());
            for p in platform::all() {
                if p.locate(&params.tool, path)? {
                    return Ok(());
                }
            }
            Err(rpc_error(
                RpcErrorCode::Invalid,
                format!("{} can't be located by hand", params.tool),
            ))
        })
        .await?;
        let tools = blocking(|| Ok(toolchain::all_tools())).await?;
        self.devices.tools.lock().expect("devices lock").tools = tools;
        self.publish_toolchains();
        self.publish_build_everywhere().await;
        Ok(Ack { ok: true })
    }

    /// Forgets a located tool: back to detection.
    pub(crate) async fn toolchain_forget(self: &Arc<Self>, params: ToolParams) -> RpcResult<Ack> {
        blocking(move || Ok(toolchain::remember(&params.tool, None)?)).await?;
        let tools = blocking(|| Ok(toolchain::all_tools())).await?;
        self.devices.tools.lock().expect("devices lock").tools = tools;
        self.publish_toolchains();
        self.publish_build_everywhere().await;
        Ok(Ack { ok: true })
    }

    pub(crate) async fn toolchain_repair(
        self: &Arc<Self>,
        params: RepairParams,
    ) -> RpcResult<RepairResult> {
        let handle = match &params.project {
            Some(p) => Some(self.project(p)?),
            None => None,
        };
        let done = blocking(move || {
            toolchain::clear_cache();
            let mut done = vec!["re-checked every tool".to_owned()];
            if let (Some(h), Some(t)) = (&handle, &params.target) {
                let project = h.project();
                let target = mosim_build::target::load(&project, t)?;
                if let Some(p) = platform::get(target.platform) {
                    done.extend(p.repair(&project, &target)?);
                }
            }
            Ok(done)
        })
        .await?;
        let tools = blocking(|| Ok(toolchain::all_tools())).await?;
        self.devices.tools.lock().expect("devices lock").tools = tools;
        self.publish_toolchains();
        self.publish_build_everywhere().await;
        Ok(RepairResult { done })
    }

    // -----------------------------------------------------------------------------------------
    // Device logs and stats

    /// Topic part `device/<device>/<target>`: starts following on first use.
    pub(crate) fn device_logs_snapshot(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        rest: &str,
    ) -> RpcResult<DeviceLogs> {
        let (device, target) = rest
            .rsplit_once('/')
            .ok_or_else(|| rpc_error(RpcErrorCode::NotFound, "topic: device/<device>/<target>"))?;
        let follower = self.follow_device(handle, device, target);
        let f = follower.lock().expect("follower lock");
        Ok(snapshot(&f))
    }

    fn follow_device(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        device: &str,
        target: &str,
    ) -> Arc<Mutex<Follower>> {
        let topic = format!("project/{}/device/{device}/{target}", handle.id);
        let mut followers = self.devices.followers.lock().expect("devices lock");
        if let Some(f) = followers.get(&topic) {
            return Arc::clone(f);
        }
        let follower = Arc::new(Mutex::new(Follower {
            logs: DeviceLogs {
                device: device.to_owned(),
                target: target.to_owned(),
                note: Some("Looking for the app…".into()),
                ..DeviceLogs::default()
            },
            ..Follower::default()
        }));
        followers.insert(topic.clone(), Arc::clone(&follower));
        drop(followers);
        self.ensure_device_watch();
        let daemon = Arc::clone(self);
        let handle = Arc::clone(handle);
        let f = Arc::clone(&follower);
        let (device, target) = (device.to_owned(), target.to_owned());
        std::thread::spawn(move || {
            daemon.run_follower(&handle, &topic, &device, &target, &f);
            daemon
                .devices
                .followers
                .lock()
                .expect("devices lock")
                .remove(&topic);
        });
        follower
    }

    #[allow(clippy::too_many_lines)]
    fn run_follower(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        topic: &str,
        device_id: &str,
        target_id: &str,
        f: &Arc<Mutex<Follower>>,
    ) {
        let project = handle.project();
        let started = Instant::now();
        let mut unwatched: Option<Instant> = None;
        let mut child: Option<Child> = None;
        let mut key = String::new();
        let mut last_follow = Instant::now().checked_sub(Duration::from_secs(10)).unwrap();
        let mut last_stats = Instant::now().checked_sub(Duration::from_secs(10)).unwrap();
        let mut last_publish = Instant::now();
        let mut link_at = (0u64, 0usize);
        let session = format!("device-{target_id}");
        let dev_origin = project
            .config
            .run
            .get("client")
            .or_else(|| project.config.run.values().next())
            .and_then(|r| r.port)
            .map(|p| format!("http://localhost:{p}"));
        let symbols = mosim_build::run::list(&project, target_id, 3)
            .into_iter()
            .map(|r| {
                mosim_build::run::target_builds_dir(&project, target_id)
                    .join(&r.id)
                    .join("symbols/sourcemaps")
            })
            .find(|p| p.is_dir());
        let resolver = Arc::new(Mutex::new(mosim_build::logs::Resolver::new(
            project.root(),
            symbols,
            dev_origin,
        )));
        let (tx, rx) = std::sync::mpsc::channel::<LogLine>();
        loop {
            // Stop when nobody listens (after a grace period for the first subscriber).
            if self.hub.is_watched(topic) {
                unwatched = None;
                *self.devices.last_watched.lock().expect("devices lock") = Some(Instant::now());
            } else if started.elapsed() > Duration::from_secs(5) {
                let at = *unwatched.get_or_insert_with(Instant::now);
                if at.elapsed() > Duration::from_secs(5) {
                    break;
                }
            }
            let target = mosim_build::target::load(&project, target_id).ok();
            let device = self.devices.find(device_id);
            let plugin = device.as_ref().and_then(|d| platform::get(d.platform));

            // The platform's log: (re)start when the app's process changes.
            if last_follow.elapsed() > Duration::from_secs(3) {
                last_follow = Instant::now();
                let next = match (&plugin, &device, &target) {
                    (Some(p), Some(d), Some(t)) => p.follow_logs(d, t),
                    _ => None,
                };
                let running = next.is_some();
                match next {
                    Some(next)
                        if next.key != key
                            || child
                                .as_mut()
                                .is_none_or(|c| !matches!(c.try_wait(), Ok(None))) =>
                    {
                        if let Some(mut c) = child.take() {
                            let _ = c.kill();
                        }
                        key = next.key;
                        let mut cmd = next.cmd;
                        cmd.stdout(Stdio::piped()).stderr(Stdio::null());
                        if let Ok(mut c) = cmd.spawn() {
                            if let Some(out) = c.stdout.take() {
                                let tx = tx.clone();
                                let platform_id = device.as_ref().map(|d| d.platform);
                                std::thread::spawn(move || {
                                    let Some(p) = platform_id.and_then(platform::get) else {
                                        return;
                                    };
                                    for line in BufReader::new(out).lines().map_while(Result::ok) {
                                        if let Some(l) = p.parse_log(&line) {
                                            if tx.send(l).is_err() {
                                                break;
                                            }
                                        }
                                    }
                                });
                            }
                            child = Some(c);
                        }
                    }
                    Some(_) => {}
                    None => {
                        if let Some(mut c) = child.take() {
                            let _ = c.kill();
                        }
                        key.clear();
                    }
                }
                let mut g = f.lock().expect("follower lock");
                if g.logs.running != running {
                    g.logs.running = running;
                    g.dirty = true;
                }
                let note = match (&device, &target) {
                    (None, _) => Some(format!("{device_id} isn't connected")),
                    (_, None) => Some(format!("no target {target_id}")),
                    (Some(d), _) if !d.usable() => d
                        .hint
                        .clone()
                        .or_else(|| Some(format!("{} isn't ready", d.name))),
                    (Some(d), _) if d.kind == DeviceKind::Virtual => {
                        Some(format!("{} is off: Run boots it", d.name))
                    }
                    _ if !running && !g.logs.link && d_is_native(device.as_ref()) => {
                        Some("The app isn't running: press Run or Launch".into())
                    }
                    _ => None,
                };
                if g.logs.note != note {
                    g.logs.note = note;
                    g.dirty = true;
                }
            }

            // The runtime's log and perf over the live link.
            let link = handle
                .links
                .state()
                .sessions
                .into_iter()
                .find(|s| s.id == session);
            let connected = link.as_ref().is_some_and(|s| s.connected);
            let mut new_lines: Vec<LogLine> = Vec::new();
            while let Ok(l) = rx.try_recv() {
                // The runtime sends the game's console over the link with stacks: skip the
                // platform's copy of it then.
                if !(connected && l.source == "game") {
                    new_lines.push(l);
                }
            }
            if let Some(s) = &link {
                let (lines, next) = new_link_logs(&s.logs, link_at);
                new_lines.extend(lines.iter().map(|l| from_link(l)));
                link_at = next;
            }
            if !new_lines.is_empty() {
                let mut r = resolver.lock().expect("resolver lock");
                for l in &mut new_lines {
                    r.resolve(&mut l.frames);
                }
            }
            {
                let mut g = f.lock().expect("follower lock");
                if g.logs.link != connected {
                    g.logs.link = connected;
                    g.dirty = true;
                }
                for mut l in new_lines {
                    g.seq += 1;
                    l.seq = g.seq;
                    g.buffer.push_back(l);
                    g.dirty = true;
                }
                while g.buffer.len() > LOG_LINES {
                    g.buffer.pop_front();
                }
                if let Some(perf) = link
                    .as_ref()
                    .filter(|_| connected)
                    .and_then(|s| s.perf.as_ref())
                {
                    let num = |k: &str| perf.get(k).and_then(serde_json::Value::as_f64);
                    let fps = num("fps");
                    if fps != g.logs.stats.fps {
                        g.logs.stats.fps = fps;
                        g.logs.stats.frame_ms = num("ms");
                        g.logs.stats.draws = num("draws");
                        g.logs.stats.heap_mb = num("mem").map(|m| (m / 1024.0 / 1024.0).round());
                        g.dirty = true;
                    }
                }
            }

            // The OS's numbers, every few seconds.
            if last_stats.elapsed() > Duration::from_secs(5) {
                last_stats = Instant::now();
                if let (Some(p), Some(d), Some(t)) = (&plugin, &device, &target) {
                    let os = p.stats(d, t);
                    let mut g = f.lock().expect("follower lock");
                    let s = &mut g.logs.stats;
                    s.memory_mb = os.memory_mb;
                    s.battery = os.battery;
                    s.battery_temp_c = os.battery_temp_c;
                    s.thermal = os.thermal;
                    if let Some(fps) = s.fps.filter(|_| connected) {
                        s.fps_history.push(fps);
                        if s.fps_history.len() > 12 {
                            s.fps_history.remove(0);
                        }
                    }
                    g.dirty = true;
                }
            }

            let publish = {
                let g = f.lock().expect("follower lock");
                g.dirty && last_publish.elapsed() > Duration::from_millis(250)
            };
            if publish {
                last_publish = Instant::now();
                let data = {
                    let mut g = f.lock().expect("follower lock");
                    g.dirty = false;
                    snapshot(&g)
                };
                self.hub.publish(topic, json(&data));
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        if let Some(mut c) = child {
            let _ = c.kill();
        }
    }

    /// `device.logs`: the recent log (for the CLI). Starts following and waits a moment when it
    /// wasn't yet.
    pub(crate) async fn device_logs(
        self: &Arc<Self>,
        params: DeviceLogsParams,
    ) -> RpcResult<DeviceLogs> {
        let handle = self.project(&params.project)?;
        let topic = format!(
            "project/{}/device/{}/{}",
            handle.id, params.device, params.target
        );
        let fresh = !self
            .devices
            .followers
            .lock()
            .expect("devices lock")
            .contains_key(&topic);
        let follower = self.follow_device(&handle, &params.device, &params.target);
        if fresh {
            tokio::time::sleep(Duration::from_secs(4)).await;
        }
        let g = follower.lock().expect("follower lock");
        let min = params.level.unwrap_or(LogLevel::Verbose);
        let tail = usize::try_from(params.tail.unwrap_or(200)).unwrap_or(200);
        let mut logs = g.logs.clone();
        let lines: Vec<LogLine> = g
            .buffer
            .iter()
            .filter(|l| l.level >= min)
            .cloned()
            .collect();
        logs.lines = lines[lines.len().saturating_sub(tail)..].to_vec();
        Ok(logs)
    }
}

/// Link logs newer than `(at, n)`: the last time seen and how many lines had it. Returns them
/// and the new mark.
fn new_link_logs(
    logs: &VecDeque<super::link::LinkLog>,
    (last, n): (u64, usize),
) -> (Vec<&super::link::LinkLog>, (u64, usize)) {
    let mut out = Vec::new();
    let mut same = 0usize;
    for log in logs {
        if log.at > last {
            out.push(log);
        } else if log.at == last {
            same += 1;
            if same > n {
                out.push(log);
            }
        }
    }
    let max = logs.iter().map(|l| l.at).max().unwrap_or(last).max(last);
    let count = logs.iter().filter(|l| l.at == max).count();
    (out, (max, count))
}

fn d_is_native(device: Option<&Device>) -> bool {
    device.is_some_and(|d| d.kind != DeviceKind::Browser)
}

fn snapshot(f: &Follower) -> DeviceLogs {
    let mut logs = f.logs.clone();
    logs.lines = f
        .buffer
        .iter()
        .skip(f.buffer.len().saturating_sub(TOPIC_LINES))
        .cloned()
        .collect();
    logs
}

#[allow(clippy::cast_precision_loss)]
fn from_link(log: &super::link::LinkLog) -> LogLine {
    let mut frames = log
        .stack
        .as_deref()
        .map(mosim_build::logs::parse_frames)
        .unwrap_or_default();
    if frames.is_empty() {
        frames = mosim_build::logs::parse_frames(&log.message);
    }
    LogLine {
        seq: 0,
        time: log.at as f64,
        level: LogLevel::parse(&log.level),
        source: "game".into(),
        tag: Some("runtime".into()),
        text: log.message.clone(),
        frames,
    }
}

/// The newest build's APK of a target (or `build`'s).
/// The newest build of a target that installs on `device` (or the one asked for).
fn newest_installable(
    project: &mosim_project::Project,
    target: &str,
    build: Option<&str>,
    plugin: &dyn platform::Platform,
    device: &Device,
) -> Option<std::path::PathBuf> {
    mosim_build::run::list(project, target, usize::MAX)
        .into_iter()
        .filter(|r| build.is_none_or(|b| r.id == b))
        .filter_map(|r| r.artifact)
        .map(|a| project.root().join(a))
        .find(|p| plugin.installs(p, device))
}

/// Percent-encodes a URL for a query value.
fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                char::from(b).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}
