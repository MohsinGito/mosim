//! The daemon: open projects, their indexes and watchers, the topic hub, and RPC handlers.

pub mod anim;
pub mod board;
mod build;
pub mod code;
pub mod configs;
pub mod design;
pub mod devices;
pub mod drafts;
pub mod economy;
pub mod edits;
pub mod exports;
pub mod fetch;
mod generate;
pub mod hand;
mod handlers;
mod hub;
mod intake;
pub mod link;
mod make;
pub mod picture;
pub mod pipeline;
pub mod playable;
pub mod procs;
mod project;
pub mod pty;
pub mod publish;
pub mod recipes;
mod recorder;
mod releases;
pub mod retention;
mod run;
pub mod scenarios;
mod sessions;
pub mod skins;
pub mod stills;
mod tools;

use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use mosim_engine::settings::Settings;
use serde_json::Value;

use crate::Config;
use crate::api::{RecentProject, RpcError, RpcErrorCode};
pub use hub::Hub;
pub use project::ProjectHandle;

pub type RpcResult<T> = Result<T, RpcError>;

pub(crate) fn rpc_error(code: RpcErrorCode, message: impl Into<String>) -> RpcError {
    RpcError {
        code,
        message: message.into(),
    }
}

pub(crate) fn internal(err: impl std::fmt::Display) -> RpcError {
    rpc_error(RpcErrorCode::Internal, err.to_string())
}

impl From<mosim_project::Error> for RpcError {
    fn from(err: mosim_project::Error) -> Self {
        use mosim_project::Error as E;
        let code = match &err {
            E::NotAProject(_) => RpcErrorCode::NotFound,
            E::AlreadyInitialized(_) | E::OutsideProject(_) | E::Invalid(_) | E::Json { .. } => {
                RpcErrorCode::Invalid
            }
            E::Io { .. } => RpcErrorCode::Internal,
        };
        rpc_error(code, err.to_string())
    }
}

impl From<mosim_index::Error> for RpcError {
    fn from(err: mosim_index::Error) -> Self {
        internal(err)
    }
}

impl From<mosim_engine::Error> for RpcError {
    fn from(err: mosim_engine::Error) -> Self {
        use mosim_engine::Error as E;
        match err {
            E::Project(e) => e.into(),
            E::Index(e) => e.into(),
            E::NotFound(m) => rpc_error(RpcErrorCode::NotFound, format!("{m} not found")),
            E::Invalid(m) => rpc_error(RpcErrorCode::Invalid, m),
        }
    }
}

/// The running daemon. Shared as `Arc<Daemon>` by every connection.
pub struct Daemon {
    pub config: Config,
    pub hub: Hub,
    projects: RwLock<HashMap<String, Arc<ProjectHandle>>>,
    settings: RwLock<Settings>,
    open_lock: tokio::sync::Mutex<()>,
    /// Agent sessions with a process (doc 10).
    sessions: sessions::Sessions,
    /// Run queues per project (doc 07).
    queues: pipeline::Queues,
    /// Dev servers and other run commands (doc 11).
    pub procs: procs::Procs,
    /// Terminals (doc 10).
    pub ptys: pty::Ptys,
    /// API keys for agent processes.
    pub keys: crate::keys::Keys,
    /// Build jobs (doc 16).
    builds: build::Builds,
    /// Devices, toolchains and device logs (doc 16).
    devices: devices::Devices,
    /// Publish runs (doc 16).
    publishes: publish::Publishes,
}

impl Daemon {
    #[must_use]
    pub fn new(config: Config) -> Arc<Self> {
        let settings = Settings::load(&config.data_dir.join("settings.json")).normalized();
        // Fetch (doc 21) reads the user's store accounts from the keychain.
        mosim_intake::fetch::set_accounts(Box::new(crate::keys::Keys::new(&config.data_dir)));
        let daemon = Arc::new(Self {
            hub: Hub::default(),
            projects: RwLock::new(HashMap::new()),
            settings: RwLock::new(settings),
            open_lock: tokio::sync::Mutex::new(()),
            sessions: sessions::Sessions::default(),
            queues: pipeline::Queues::default(),
            procs: procs::Procs::with_ledger(&config.data_dir.join("procs")),
            ptys: pty::Ptys::default(),
            keys: crate::keys::Keys::new(&config.data_dir),
            builds: build::Builds::default(),
            devices: devices::Devices::default(),
            publishes: publish::Publishes::default(),
            config,
        });
        daemon.start_runner();
        procs::watch_ports(&daemon);
        daemon
    }

    /// Stops what the daemon started: dev servers, terminals and agent processes.
    pub fn shutdown(&self) {
        self.procs.stop_all(None);
        self.ptys.close_all();
        self.sessions.kill_all();
        self.builds.kill_all();
        self.publishes.stop_all();
        self.devices.kill_all();
    }

    pub(crate) fn settings(&self) -> Settings {
        self.settings
            .read()
            .expect("settings lock poisoned")
            .clone()
    }

    /// The ids of every open project.
    pub(crate) fn project_ids(&self) -> Vec<String> {
        self.projects
            .read()
            .expect("projects lock poisoned")
            .keys()
            .cloned()
            .collect()
    }

    pub(crate) fn project(&self, id: &str) -> RpcResult<Arc<ProjectHandle>> {
        self.projects
            .read()
            .expect("projects lock poisoned")
            .get(id)
            .cloned()
            .ok_or_else(|| rpc_error(RpcErrorCode::NotFound, format!("project {id} is not open")))
    }

    fn open_projects(&self) -> Vec<Arc<ProjectHandle>> {
        let mut list: Vec<_> = self
            .projects
            .read()
            .expect("projects lock poisoned")
            .values()
            .cloned()
            .collect();
        list.sort_by(|a, b| a.id.cmp(&b.id));
        list
    }

    fn recent_path(&self) -> std::path::PathBuf {
        self.config.data_dir.join("projects.json")
    }

    fn load_recent(&self) -> Vec<RecentProject> {
        let mut recent: Vec<RecentProject> =
            mosim_project::fsutil::read_json(&self.recent_path()).unwrap_or_default();
        for r in &mut recent {
            r.exists = std::path::Path::new(&r.path)
                .join(".mosim/project.json")
                .is_file();
        }
        recent
    }

    fn save_recent(&self, recent: &[RecentProject]) {
        if let Err(err) = mosim_project::fsutil::write_json(&self.recent_path(), recent) {
            tracing::warn!(%err, "could not save recent projects");
        }
    }

    /// Computes a topic's current state.
    pub async fn snapshot(self: &Arc<Self>, topic: &str) -> RpcResult<Value> {
        if topic == "projects" {
            return serde_json::to_value(self.projects_state().await).map_err(internal);
        }
        if topic == "terminals" {
            return serde_json::to_value(self.ptys.list()).map_err(internal);
        }
        if topic == "devices" {
            return serde_json::to_value(self.devices_snapshot().await?).map_err(internal);
        }
        if topic == "toolchains" {
            return serde_json::to_value(self.toolchains_snapshot().await?).map_err(internal);
        }
        let rest = topic
            .strip_prefix("project/")
            .ok_or_else(|| rpc_error(RpcErrorCode::NotFound, format!("unknown topic {topic}")))?;
        let (id, part) = rest.split_once('/').unwrap_or((rest, ""));
        let handle = self.project(id)?;
        match part {
            "procs" => {
                let config = handle.project().config;
                let procs = tokio::task::spawn_blocking({
                    let daemon = Arc::clone(self);
                    let id = id.to_owned();
                    move || daemon.procs.infos(&id, &config)
                })
                .await
                .map_err(internal)?;
                return serde_json::to_value(procs).map_err(internal);
            }
            "queue" => return serde_json::to_value(self.queues.state(id)).map_err(internal),
            "build" => {
                return serde_json::to_value(self.build_snapshot(id).await?).map_err(internal);
            }
            "publish" => {
                return serde_json::to_value(self.publish_snapshot(id).await?).map_err(internal);
            }
            "build/log" => {
                return serde_json::to_value(self.build_log_snapshot(id)).map_err(internal);
            }
            _ if part.starts_with("device/") => {
                let rest = &part["device/".len()..];
                return serde_json::to_value(self.device_logs_snapshot(&handle, rest)?)
                    .map_err(internal);
            }
            _ => {}
        }
        let part = part.to_owned();
        let settings = self.settings();
        tokio::task::spawn_blocking(move || handle.snapshot(&part, &settings))
            .await
            .map_err(internal)?
    }

    /// Re-publishes every watched topic of a project whose part is in `parts` (`""` is the
    /// summary). Unwatched topics cost nothing.
    pub(crate) async fn publish_parts(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        parts: &[&str],
    ) {
        for part in parts {
            let topic = if part.is_empty() {
                format!("project/{}", handle.id)
            } else {
                format!("project/{}/{part}", handle.id)
            };
            if !self.hub.is_watched(&topic) {
                continue;
            }
            match self.snapshot(&topic).await {
                Ok(data) => self.hub.publish(&topic, data),
                Err(err) => tracing::warn!(topic, err = err.message, "snapshot failed"),
            }
        }
        if parts.contains(&"") && self.hub.is_watched("projects") {
            let state = self.projects_state().await;
            if let Ok(data) = serde_json::to_value(state) {
                self.hub.publish("projects", data);
            }
        }
    }

    pub(crate) async fn projects_state(self: &Arc<Self>) -> crate::api::ProjectsState {
        let handles = self.open_projects();
        let settings = self.settings();
        let open = tokio::task::spawn_blocking(move || {
            handles
                .iter()
                .filter_map(|h| h.summary(&settings).ok())
                .collect::<Vec<_>>()
        })
        .await
        .unwrap_or_default();
        crate::api::ProjectsState {
            open,
            recent: self.load_recent(),
        }
    }
}
