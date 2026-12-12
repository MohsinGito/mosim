//! RPC handlers. Each takes its typed params and returns its typed result; blocking work
//! (disk, SQLite, lint, the gate) runs on the blocking pool, never on the async workers.

use std::path::PathBuf;
use std::sync::Arc;

use mosim_engine::checks::CheckKind;
use mosim_engine::direction::{self, DirectionCard, Golden, Proposal};
use mosim_engine::install::{self, InstallReport};
use mosim_engine::kit::{self, Affects};
use mosim_engine::sessions;
use mosim_engine::settings::Settings;
use mosim_index::{Asset, IndexStats, Usage, WhereResult};
use mosim_project::Project;
use mosim_project::init::{InitOptions, init};
use serde_json::Value;

use super::project::ProjectHandle;
use super::{Daemon, RpcResult, internal, rpc_error};
use crate::api::{
    Ack, ActionRan, ActionRunParams, AffectsParams, AppInfo, CardSaveParams, ChecksRunParams,
    ChecksState, CodeDirParams, CodeEntry, CodeFiles, ContentDoc, ContentFileParams,
    ContentPatchParams, ContentSee, EditStepResult, Empty, FileParams, FileSaveParams, FileText,
    FsEntry, FsListParams, FsListing, FsMkdirParams, GoldenRemoveParams, HereSetParams,
    LinkSendParams, LinkSent, LinkSessionParams, PathParams, ProjectConfigParams,
    ProjectInitParams, ProjectInstallParams, ProjectRef, ProjectSummary, ProjectsState,
    ProposalParams, RecentProject, RpcErrorCode, SettingsSetParams, TokenSetParams, Tool,
    UsesParams, WhereParams,
};

/// The link session actions run in: the game Play shows.
const ACTION_SESSION: &str = "game";
/// Longest Mosim waits for a game action's answer.
const ACTION_WAIT: std::time::Duration = std::time::Duration::from_secs(30);
/// Edits are written this long after the last change (doc 04, edit loop).
const SAVE_DELAY: std::time::Duration = std::time::Duration::from_millis(150);
/// Largest file `file.read` returns.
const MAX_READ_BYTES: u64 = 1024 * 1024;
/// Most files `code.files` lists.
const MAX_CODE_FILES: usize = 5000;
/// Checks run when no kinds are given: everything except the (slow) gate.
const QUICK_CHECKS: [CheckKind; 3] = [CheckKind::Schema, CheckKind::Refs, CheckKind::Lint];

pub(super) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> RpcResult<T> + Send + 'static,
) -> RpcResult<T> {
    tokio::task::spawn_blocking(f).await.map_err(internal)?
}

pub(super) fn unix_ms() -> f64 {
    #[allow(clippy::cast_precision_loss)]
    let ms = mosim_engine::util::now_ms() as f64;
    ms
}

fn expand_home(path: &str) -> PathBuf {
    match path.strip_prefix("~") {
        Some(rest) => dirs::home_dir()
            .unwrap_or_default()
            .join(rest.trim_start_matches(['/', '\\'])),
        None => PathBuf::from(path),
    }
}

impl Daemon {
    pub(crate) async fn app_info(self: &Arc<Self>, _: Empty) -> RpcResult<AppInfo> {
        let tools = blocking(|| {
            // Agents are looked up where they install, not only on `PATH`.
            let agents = mosim_engine::sessions::harness::all()
                .into_iter()
                .map(|h| (h.binary(), h.program()));
            let others = ["node", "bun", "git", "ffmpeg"].map(|name| (name, name.to_owned()));
            Ok(agents
                .chain(others)
                .map(|(name, program)| {
                    let path = which::which(program).ok();
                    Tool {
                        name: name.to_owned(),
                        found: path.is_some(),
                        path: path.map(|p| p.display().to_string()),
                    }
                })
                .collect())
        })
        .await?;
        Ok(AppInfo {
            version: crate::VERSION.to_owned(),
            data_dir: self.config.data_dir.display().to_string(),
            platform: std::env::consts::OS.to_owned(),
            home: dirs::home_dir().unwrap_or_default().display().to_string(),
            tools,
        })
    }

    pub(crate) async fn fs_list(self: &Arc<Self>, params: FsListParams) -> RpcResult<FsListing> {
        blocking(move || {
            let path = params.path.filter(|p| !p.trim().is_empty()).map_or_else(
                || dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")),
                |p| expand_home(&p),
            );
            let path = path.canonicalize().map_err(|e| {
                rpc_error(RpcErrorCode::NotFound, format!("{}: {e}", path.display()))
            })?;
            let mut entries: Vec<FsEntry> = std::fs::read_dir(&path)
                .map_err(internal)?
                .flatten()
                .filter_map(|e| {
                    let name = e.file_name().to_str()?.to_owned();
                    let is_dir = e.file_type().ok()?.is_dir();
                    if !is_dir || name.starts_with('.') {
                        return None;
                    }
                    let full = e.path();
                    Some(FsEntry {
                        is_project: full.join(".mosim/project.json").is_file(),
                        path: full.display().to_string(),
                        name,
                        is_dir,
                    })
                })
                .collect();
            entries.sort_by_key(|e| (!e.is_project, e.name.to_lowercase()));
            Ok(FsListing {
                is_project: path.join(".mosim/project.json").is_file(),
                parent: path.parent().map(|p| p.display().to_string()),
                path: path.display().to_string(),
                entries,
            })
        })
        .await
    }

    pub(crate) async fn fs_mkdir(self: &Arc<Self>, params: FsMkdirParams) -> RpcResult<FsEntry> {
        blocking(move || {
            let name = params.name.trim().to_owned();
            if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\']) {
                return Err(rpc_error(
                    RpcErrorCode::Invalid,
                    "Pick a plain folder name.",
                ));
            }
            let full = expand_home(&params.parent).join(&name);
            if full.exists() {
                return Err(rpc_error(
                    RpcErrorCode::Invalid,
                    format!("{name} already exists."),
                ));
            }
            std::fs::create_dir(&full).map_err(internal)?;
            Ok(FsEntry {
                path: full.display().to_string(),
                name,
                is_dir: true,
                is_project: false,
            })
        })
        .await
    }

    pub(crate) async fn projects_forget(
        self: &Arc<Self>,
        params: PathParams,
    ) -> RpcResult<ProjectsState> {
        let mut recent = self.load_recent();
        recent.retain(|r| r.path != params.path);
        self.save_recent(&recent);
        let state = self.projects_state().await;
        if let Ok(data) = serde_json::to_value(&state) {
            self.hub.publish("projects", data);
        }
        Ok(state)
    }

    /// Opens (or returns the already open) project at `path`.
    pub(crate) async fn project_open(
        self: &Arc<Self>,
        params: PathParams,
    ) -> RpcResult<ProjectSummary> {
        let path = expand_home(&params.path);
        let root =
            Project::find_root(&path.canonicalize().unwrap_or(path.clone())).ok_or_else(|| {
                rpc_error(
                    RpcErrorCode::NotFound,
                    format!("{} is not a Mosim project", path.display()),
                )
            })?;
        self.open_root(root).await
    }

    async fn open_root(self: &Arc<Self>, root: PathBuf) -> RpcResult<ProjectSummary> {
        let _guard = self.open_lock.lock().await;
        let id = super::project::project_id(&root.canonicalize().unwrap_or_else(|_| root.clone()));
        let settings = self.settings();
        if let Ok(handle) = self.project(&id) {
            return blocking(move || handle.summary(&settings)).await;
        }
        let live = self.sessions.active(&id);
        let handle = blocking(move || {
            let handle = ProjectHandle::open(Project::open(&root)?)?;
            let settled = sessions::settle_interrupted(&handle.project(), &live);
            if !settled.is_empty() {
                tracing::info!(?settled, "sessions left running when Mosim stopped");
            }
            sessions::tidy(&handle.project());
            // Previews of pictures deleted while Mosim was closed.
            let swept = mosim_engine::previews::sweep(&handle.project());
            if swept > 0 {
                tracing::info!(swept, "removed previews of deleted pictures");
            }
            Ok(Arc::new(handle))
        })
        .await?;
        handle.watch(self)?;
        self.projects
            .write()
            .expect("projects lock poisoned")
            .insert(handle.id.clone(), Arc::clone(&handle));
        // Content files upgraded to the current version on load are saved now (doc 25 C4).
        if !handle.edits.state().dirty.is_empty() {
            self.flush_edits(&handle).await;
        }

        let project = handle.project();
        let mut recent = self.load_recent();
        let path = project.root().display().to_string();
        recent.retain(|r| r.path != path);
        recent.insert(
            0,
            RecentProject {
                path,
                name: project.config.name.clone(),
                engine: project.config.engine,
                opened_at: unix_ms(),
                exists: true,
            },
        );
        recent.truncate(20);
        self.save_recent(&recent);
        tracing::info!(id = handle.id, root = %project.root().display(), "project opened");

        // The quick checks run behind the open (the status bar shows them running), so a big
        // project shows at once and its health fills in when they finish.
        handle.mark_running(&QUICK_CHECKS);
        let h = Arc::clone(&handle);
        let summary = blocking(move || h.summary(&settings)).await?;
        self.publish_parts(&handle, &["", "checks"]).await;
        let daemon = Arc::clone(self);
        let h = Arc::clone(&handle);
        tokio::spawn(async move {
            let hh = Arc::clone(&h);
            let ran = blocking(move || hh.run_checks(&QUICK_CHECKS, &Settings::default())).await;
            if let Err(err) = ran {
                tracing::warn!(err = err.message, "checks after opening failed");
                h.clear_running(&QUICK_CHECKS);
            }
            daemon.publish_parts(&h, &["checks", ""]).await;
        });
        Ok(summary)
    }

    /// Turns a folder into a Mosim project (starter kit, Direction cards, agent files) and opens it.
    pub(crate) async fn project_init(
        self: &Arc<Self>,
        params: ProjectInitParams,
    ) -> RpcResult<ProjectSummary> {
        let root = expand_home(&params.path);
        let root = blocking(move || {
            if !root.is_dir() {
                return Err(rpc_error(
                    RpcErrorCode::NotFound,
                    format!("{} is not a folder", root.display()),
                ));
            }
            let project = init(
                &root,
                InitOptions {
                    name: params.name.filter(|n| !n.trim().is_empty()),
                    engine: params.engine,
                },
            )?;
            direction::ensure_default_cards(&project)?;
            install::install(
                &project,
                &mosim_engine::sections::Registry::load(&project),
                install::InstallOptions::default(),
            )?;
            Ok(project.root().to_owned())
        })
        .await?;
        self.open_root(root).await
    }

    pub(crate) async fn project_close(self: &Arc<Self>, params: ProjectRef) -> RpcResult<Ack> {
        let removed = self
            .projects
            .write()
            .expect("projects lock poisoned")
            .remove(&params.project);
        if let Some(handle) = &removed {
            handle.stop_watching();
            // Its dev servers and terminals have no window left to serve.
            self.procs.stop_all(Some(&params.project));
            self.ptys.close_project(&params.project);
            self.publish_terminals();
            let state = self.projects_state().await;
            if let Ok(data) = serde_json::to_value(state) {
                self.hub.publish("projects", data);
            }
        }
        Ok(Ack {
            ok: removed.is_some(),
        })
    }

    pub(crate) async fn project_config_save(
        self: &Arc<Self>,
        params: ProjectConfigParams,
    ) -> RpcResult<ProjectSummary> {
        let handle = self.project(&params.project)?;
        let issues = mosim_project::schema::validate(
            "project",
            &serde_json::to_value(&params.config).map_err(internal)?,
        );
        if let Some(first) = issues.first() {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                format!("{} {}", first.pointer, first.message),
            ));
        }
        let h = Arc::clone(&handle);
        let settings = self.settings();
        let (summary, moved) = blocking(move || {
            let before = h.project().config.content;
            h.project
                .write()
                .expect("project lock poisoned")
                .save_config(params.config)?;
            let content = h.project().config.content;
            let moved = content != before;
            if moved {
                h.index
                    .lock()
                    .expect("index lock poisoned")
                    .set_content_dir(&content)?;
            }
            Ok((h.summary(&settings)?, moved))
        })
        .await?;
        let parts: &[&str] = if moved {
            &["", "content", "missing"]
        } else {
            &[""]
        };
        self.publish_parts(&handle, parts).await;
        Ok(summary)
    }

    pub(crate) async fn project_install(
        self: &Arc<Self>,
        params: ProjectInstallParams,
    ) -> RpcResult<InstallReport> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let registry = handle
                .registry
                .read()
                .expect("registry lock poisoned")
                .clone();
            Ok(install::install(
                &handle.project(),
                &registry,
                params.options,
            )?)
        })
        .await
    }

    pub(crate) async fn index_rebuild(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<IndexStats> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let stats = blocking(move || {
            let mut index = h.index.lock().expect("index lock poisoned");
            index.rebuild()?;
            Ok(index.stats()?)
        })
        .await?;
        self.publish_parts(&handle, &["", "content", "missing"])
            .await;
        Ok(stats)
    }

    pub(crate) async fn index_where(
        self: &Arc<Self>,
        params: WhereParams,
    ) -> RpcResult<WhereResult> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let limit = params.limit.unwrap_or(12).clamp(1, 100);
            Ok(handle
                .index
                .lock()
                .expect("index lock poisoned")
                .where_is(&params.query, limit)?)
        })
        .await
    }

    pub(crate) async fn index_uses(self: &Arc<Self>, params: UsesParams) -> RpcResult<Vec<Usage>> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            Ok(handle
                .index
                .lock()
                .expect("index lock poisoned")
                .uses(&params.r#ref)?)
        })
        .await
    }

    pub(crate) async fn index_assets(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<Vec<Asset>> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(handle.index.lock().expect("index lock poisoned").assets()?)).await
    }

    pub(crate) async fn file_read(self: &Arc<Self>, params: FileParams) -> RpcResult<FileText> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let path = handle.project().resolve(&params.path)?;
            let meta = std::fs::metadata(&path)
                .map_err(|e| rpc_error(RpcErrorCode::NotFound, format!("{}: {e}", params.path)))?;
            if meta.len() > MAX_READ_BYTES {
                return Err(rpc_error(
                    RpcErrorCode::Invalid,
                    format!("{} is too large to open here", params.path),
                ));
            }
            let text = std::fs::read_to_string(&path).map_err(|_| {
                rpc_error(
                    RpcErrorCode::Invalid,
                    format!("{} is not a text file", params.path),
                )
            })?;
            Ok(FileText {
                path: params.path,
                text,
            })
        })
        .await
    }

    /// The game's files for the Code area: what git would track, dot files included, minus
    /// `.git/` and `node_modules/`.
    pub(crate) async fn code_files(self: &Arc<Self>, params: ProjectRef) -> RpcResult<CodeFiles> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let root = handle.root();
            let walk = ignore::WalkBuilder::new(&root)
                .hidden(false)
                .git_global(false)
                .require_git(false)
                .parents(false)
                .filter_entry(|e| !matches!(e.file_name().to_str(), Some(".git" | "node_modules")))
                .build();
            let mut files = Vec::new();
            let mut truncated = false;
            for entry in walk.flatten() {
                if !entry.file_type().is_some_and(|t| t.is_file()) {
                    continue;
                }
                if files.len() == MAX_CODE_FILES {
                    truncated = true;
                    break;
                }
                if let Some(rel) = handle.project().relative(entry.path()) {
                    files.push(rel);
                }
            }
            files.sort_unstable();
            Ok(CodeFiles { files, truncated })
        })
        .await
    }

    /// One folder of the game for the Code area: everything in it but `.git` and `.DS_Store`
    /// (VS Code's defaults), what git ignores marked so the list can dim it.
    pub(crate) async fn code_dir(
        self: &Arc<Self>,
        params: CodeDirParams,
    ) -> RpcResult<Vec<CodeEntry>> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let project = handle.project();
            let dir = if params.dir.is_empty() {
                handle.root()
            } else {
                project.resolve(&params.dir)?
            };
            // What git keeps: the walker yields only what no `.gitignore` (here or above) skips.
            let kept: std::collections::HashSet<PathBuf> = ignore::WalkBuilder::new(&dir)
                .max_depth(Some(1))
                .hidden(false)
                .git_global(false)
                .require_git(false)
                .build()
                .flatten()
                .map(ignore::DirEntry::into_path)
                .collect();
            let mut entries: Vec<CodeEntry> = std::fs::read_dir(&dir)
                .map_err(|e| rpc_error(RpcErrorCode::NotFound, format!("{}: {e}", params.dir)))?
                .flatten()
                .filter_map(|e| {
                    let name = e.file_name().to_str()?.to_owned();
                    if name == ".git" || name == ".DS_Store" {
                        return None;
                    }
                    let full = e.path();
                    Some(CodeEntry {
                        path: project.relative(&full)?,
                        is_dir: full.is_dir(),
                        ignored: !kept.contains(&full),
                        name,
                    })
                })
                .collect();
            entries.sort_by_key(|e| (!e.is_dir, e.name.to_lowercase()));
            Ok(entries)
        })
        .await
    }

    /// Saves a file the user edited by hand in the Code area. Only files that already exist.
    pub(crate) async fn code_save(self: &Arc<Self>, params: FileSaveParams) -> RpcResult<FileText> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let path = handle.project().resolve(&params.path)?;
            if !path.is_file() {
                return Err(rpc_error(
                    RpcErrorCode::NotFound,
                    format!("{} doesn't exist", params.path),
                ));
            }
            mosim_project::fsutil::write_atomic(&path, params.text.as_bytes()).map_err(internal)?;
            tracing::info!(path = params.path, "code saved by hand");
            Ok(FileText {
                path: params.path,
                text: params.text,
            })
        })
        .await
    }

    pub(crate) async fn direction_card_save(
        self: &Arc<Self>,
        params: CardSaveParams,
    ) -> RpcResult<DirectionCard> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            Ok(direction::save_card_with_full(
                &handle.project(),
                &params.card,
                &params.text,
                params.full.as_deref(),
            )?)
        })
        .await
    }

    pub(crate) async fn direction_accept(
        self: &Arc<Self>,
        params: ProposalParams,
    ) -> RpcResult<Proposal> {
        let handle = self.project(&params.project)?;
        let project = handle.clone();
        let proposal =
            blocking(move || Ok(direction::accept(&project.project(), &params.id)?)).await?;
        // Show the choice now instead of waiting for the folder watcher.
        self.publish_parts(&handle, &["direction", "", "releases", "intake"])
            .await;
        Ok(proposal)
    }

    pub(crate) async fn direction_reject(
        self: &Arc<Self>,
        params: ProposalParams,
    ) -> RpcResult<Proposal> {
        let handle = self.project(&params.project)?;
        let project = handle.clone();
        let proposal =
            blocking(move || Ok(direction::reject(&project.project(), &params.id)?)).await?;
        // Show the choice now instead of waiting for the folder watcher.
        self.publish_parts(&handle, &["direction", "", "releases", "intake"])
            .await;
        Ok(proposal)
    }

    pub(crate) async fn direction_golden_remove(
        self: &Arc<Self>,
        params: GoldenRemoveParams,
    ) -> RpcResult<Vec<Golden>> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(direction::remove_golden(&handle.project(), &params.r#ref)?)).await
    }

    pub(crate) async fn kit_set(self: &Arc<Self>, params: TokenSetParams) -> RpcResult<Value> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            Ok(kit::set_token(
                &handle.project(),
                &params.path,
                params.value,
            )?)
        })
        .await
    }

    pub(crate) async fn stage_content(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<mosim_engine::stage::StageContent> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let mut content = mosim_engine::stage::content(&handle.project());
            // Hand edits not yet written show as the user left them.
            for (file, value) in handle.edits.unsaved() {
                content.files.insert(file, value);
            }
            Ok(content)
        })
        .await
    }

    pub(crate) async fn kit_affects(self: &Arc<Self>, params: AffectsParams) -> RpcResult<Affects> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let project = handle.project();
            let index = handle.index.lock().expect("index lock poisoned");
            Ok(kit::affects(&project, &index, &params.token)?)
        })
        .await
    }

    pub(crate) async fn checks_run(
        self: &Arc<Self>,
        params: ChecksRunParams,
    ) -> RpcResult<ChecksState> {
        let handle = self.project(&params.project)?;
        let kinds = if params.kinds.is_empty() {
            QUICK_CHECKS.to_vec()
        } else {
            params.kinds
        };
        handle.mark_running(&kinds);
        self.publish_parts(&handle, &["checks"]).await;
        let settings = self.settings();
        let h = Arc::clone(&handle);
        let result = blocking(move || h.run_checks(&kinds, &settings)).await;
        self.publish_parts(&handle, &["checks", ""]).await;
        result
    }

    pub(crate) async fn settings_get(self: &Arc<Self>, _: Empty) -> RpcResult<Settings> {
        let daemon = Arc::clone(self);
        blocking(move || Ok(daemon.settings())).await
    }

    pub(crate) async fn settings_set(
        self: &Arc<Self>,
        params: SettingsSetParams,
    ) -> RpcResult<Settings> {
        let settings = params.settings.normalized();
        let path = self.config.data_dir.join("settings.json");
        let to_save = settings.clone();
        blocking(move || Ok(to_save.save(&path)?)).await?;
        let auto_run_on = settings.auto_run && !self.settings().auto_run;
        *self.settings.write().expect("settings lock poisoned") = settings.clone();
        if auto_run_on {
            self.on_auto_run().await;
        }
        Ok(settings)
    }

    pub(crate) async fn link_send(self: &Arc<Self>, params: LinkSendParams) -> RpcResult<LinkSent> {
        let handle = self.project(&params.project)?;
        if params.message.get("type").and_then(Value::as_str).is_none() {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                "a link message needs a \"type\"",
            ));
        }
        if params.message.get("type").and_then(Value::as_str) == Some("pick") {
            if let Some(session) = params.session.as_deref() {
                handle.links.clear_selected(session);
                self.publish_parts(&handle, &["link"]).await;
            }
        }
        let delivered = handle
            .links
            .send(params.session.as_deref(), &params.message);
        Ok(LinkSent {
            delivered: u32::try_from(delivered).unwrap_or(u32::MAX),
        })
    }

    pub(crate) async fn link_clear(self: &Arc<Self>, params: LinkSessionParams) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        handle.links.clear_logs(&params.session);
        self.publish_parts(&handle, &["link"]).await;
        Ok(Ack { ok: true })
    }

    /// Keeps the sentence saying where the user is in Mosim (`.mosim/local/here.json`, worded by
    /// `prompts::here`); the agent's prompt hook reads it.
    pub(crate) async fn here_set(self: &Arc<Self>, params: HereSetParams) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let path = handle.project().local_dir().join("here.json");
        blocking(move || {
            let at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(0));
            let here = &params.here;
            // What they point at on a board goes beside the line with the board's key: a
            // session's board is only its own session's to hear about.
            let board = here.board.as_ref().and_then(|b| {
                let line = mosim_engine::prompts::here::board_line(b)?;
                Some(serde_json::json!({ "key": b.key, "line": line }))
            });
            mosim_project::fsutil::write_json(
                &path,
                &serde_json::json!({
                    "line": mosim_engine::prompts::here::line(here),
                    "board": board,
                    "at": at,
                }),
            )?;
            Ok(())
        })
        .await?;
        Ok(Ack { ok: true })
    }

    pub(crate) async fn content_get(
        self: &Arc<Self>,
        params: ContentFileParams,
    ) -> RpcResult<ContentDoc> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let value = handle
                .edits
                .current(&handle.project().content_paths(), &params.file)
                .map_err(|m| rpc_error(RpcErrorCode::Invalid, m))?;
            Ok(ContentDoc {
                file: params.file,
                value,
            })
        })
        .await
    }

    pub(crate) async fn content_see(
        self: &Arc<Self>,
        params: ContentFileParams,
    ) -> RpcResult<ContentSee> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let index = handle.index.lock().expect("index lock poisoned");
            let scenarios =
                mosim_engine::scenarios::showing(&handle.project(), &index, &params.file)
                    .map_err(internal)?;
            Ok(ContentSee { scenarios })
        })
        .await
    }

    pub(crate) async fn content_patch(
        self: &Arc<Self>,
        params: ContentPatchParams,
    ) -> RpcResult<ContentDoc> {
        let handle = self.project(&params.project)?;
        let value = self
            .apply_edit(
                &handle,
                &params.file,
                params.ops,
                params.group,
                params.label.as_deref().unwrap_or("Edit"),
                None,
                params.draft.unwrap_or(false),
            )
            .await?;
        Ok(ContentDoc {
            file: params.file,
            value,
        })
    }

    pub(crate) async fn content_undo(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<EditStepResult> {
        let handle = self.project(&params.project)?;
        self.edit_step(&handle, true).await
    }

    pub(crate) async fn content_redo(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<EditStepResult> {
        let handle = self.project(&params.project)?;
        self.edit_step(&handle, false).await
    }

    /// One undo (`back`) or redo, plus the steps linked to it (one gesture that wrote two files).
    async fn edit_step(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        back: bool,
    ) -> RpcResult<EditStepResult> {
        let mut first = None;
        loop {
            let next = handle.edits.next_step(back);
            let h = Arc::clone(handle);
            let step = blocking(move || {
                let write = |r: &super::edits::Restored| super::code::restore(&h, r);
                if back {
                    h.edits.undo(write)
                } else {
                    h.edits.redo(write)
                }
                .map_err(|m| rpc_error(RpcErrorCode::Invalid, m))
            })
            .await?;
            let done = self.after_step(handle, step).await?;
            first.get_or_insert(done);
            match next {
                Some((group, file)) if handle.edits.linked_next(back, group.as_deref(), &file) => {}
                _ => break,
            }
        }
        Ok(first.unwrap_or(EditStepResult { file: None }))
    }

    /// Undo/redo: every running game gets the restored file (or, for code, the restored values
    /// at the site), and it's written now.
    async fn after_step(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        step: Option<super::edits::Restored>,
    ) -> RpcResult<EditStepResult> {
        use super::edits::Restored;
        let (file, value) = match step {
            None => return Ok(EditStepResult { file: None }),
            Some(Restored::Code { file, live, .. }) => {
                if let Some(live) = live {
                    handle.links.send(
                        None,
                        &serde_json::json!({
                            "type": "code-set",
                            "site": live.site,
                            "values": live.values,
                            "behavior": live.behavior,
                        }),
                    );
                }
                self.publish_parts(handle, &["edits"]).await;
                return Ok(EditStepResult { file: Some(file) });
            }
            Some(Restored::Json { file, value }) => (file, value),
        };
        let mut files = serde_json::Map::new();
        files.insert(file.clone(), value);
        handle.links.send(
            None,
            &serde_json::json!({ "type": "reload", "files": Value::Object(files) }),
        );
        self.flush_edits(handle).await;
        Ok(EditStepResult { file: Some(file) })
    }

    /// Runs an action (Play › Actions): one that needs the game in the game Play shows, waiting
    /// for its answer; any other in Node in the game's folder. An id that isn't an action file
    /// (a Scenario's event, `<scenario>:<event>`) runs in the game, which answers when it has none.
    pub(crate) async fn action_run(
        self: &Arc<Self>,
        params: ActionRunParams,
    ) -> RpcResult<ActionRan> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let id = params.id.clone();
        let needs_game = blocking(move || {
            Ok(mosim_engine::actions::list(&h.project())
                .actions
                .into_iter()
                .find(|a| a.id == id)
                .is_none_or(|a| a.needs_game))
        })
        .await?;
        if !needs_game {
            let message = blocking(move || {
                mosim_engine::actions::run(&handle.project(), &params.id, &params.inputs)
                    .map_err(internal)
            })
            .await?;
            return Ok(ActionRan { message });
        }
        let since = mosim_engine::util::now_ms();
        let msg = serde_json::json!({ "type": "action", "id": params.id, "inputs": params.inputs });
        if handle.links.send(Some(ACTION_SESSION), &msg) == 0 {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                "the game isn't running in Mosim's Play tab, and this action needs it",
            ));
        }
        let deadline = std::time::Instant::now() + ACTION_WAIT;
        while std::time::Instant::now() < deadline {
            let ran = handle
                .links
                .state()
                .sessions
                .into_iter()
                .find(|s| s.id == ACTION_SESSION)
                .and_then(|s| s.ran)
                .filter(|r| {
                    r.get("id").and_then(Value::as_str) == Some(params.id.as_str())
                        && r.get("at").and_then(Value::as_u64).unwrap_or(0) >= since
                });
            if let Some(ran) = ran {
                let message = ran
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                if ran.get("ok").and_then(Value::as_bool) == Some(true) {
                    return Ok(ActionRan { message });
                }
                return Err(rpc_error(RpcErrorCode::Invalid, message));
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        Err(rpc_error(
            RpcErrorCode::Invalid,
            "the game didn't answer within 30 s (still running, or the page reloaded)",
        ))
    }

    /// Applies a live edit from the inspector (`origin: None`) or a game's editor (its session).
    /// The other running games get the patch at once; the file is written 150 ms after the last
    /// edit.
    pub(crate) async fn apply_edit(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        file: &str,
        ops: Vec<Value>,
        group: Option<String>,
        label: &str,
        origin: Option<&str>,
        draft: bool,
    ) -> RpcResult<Value> {
        let content_dir = handle.project().content_dir();
        let paths = handle.project().content_paths();
        // Nested actors may not loop (doc 25 C2): refuse the save and name the loop.
        if mosim_engine::checks::nesting::actor_key(file).is_some()
            && let Ok(current) = handle.edits.current(&paths, file)
            && let Ok(candidate) = super::edits::apply_patch(&current, &ops)
            && let Some(path) =
                mosim_engine::checks::nesting::would_loop(&content_dir, file, &candidate)
        {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                format!(
                    "Saving would nest {}",
                    mosim_engine::checks::nesting::describe(&path)
                ),
            ));
        }
        let before = handle.edits.current(&paths, file).ok();
        let value = handle
            .edits
            .patch(&paths, file, &ops, group.as_deref(), label)
            .map_err(|m| rpc_error(RpcErrorCode::Invalid, m))?;
        if draft && let Some(before) = before.clone() {
            handle.edits.draft_json(file, before, value.clone());
            let h = Arc::clone(handle);
            let _ = blocking(move || {
                super::drafts::persist(&h);
                Ok(())
            })
            .await;
        }
        self.note_content_hand_edit(handle, file, before.as_ref(), &ops)
            .await;
        let msg = serde_json::json!({ "type": "patch", "file": file, "ops": ops });
        for session in handle.links.connected() {
            if origin != Some(session.as_str()) {
                handle.links.send(Some(&session), &msg);
            }
        }
        self.publish_parts(handle, &["edits"]).await;
        self.schedule_save(handle);
        Ok(value)
    }

    /// Remembers the plain values a content hand edit set (doc 25 Part D) and tells a running
    /// session that touched the file.
    async fn note_content_hand_edit(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        file: &str,
        before: Option<&Value>,
        ops: &[Value],
    ) {
        let changes: Vec<(String, Value, Value)> = ops
            .iter()
            .filter(|op| {
                matches!(
                    op.get("op").and_then(Value::as_str),
                    Some("replace" | "add")
                )
            })
            .filter_map(|op| {
                let path = op.get("path")?.as_str()?;
                let was = before
                    .and_then(|b| b.pointer(path))
                    .cloned()
                    .unwrap_or(Value::Null);
                Some((path.to_owned(), was, op.get("value")?.clone()))
            })
            .collect();
        if changes.is_empty() {
            return;
        }
        // The game's own files are named by their path from the root already.
        let rel = file.strip_prefix('/').map_or_else(
            || format!("{}/{file}", handle.project().config.content),
            str::to_owned,
        );
        let root = handle.root();
        let noted = {
            let rel = rel.clone();
            blocking(move || Ok(super::hand::note_content(&root, &rel, &changes)))
                .await
                .unwrap_or_default()
        };
        if !noted.is_empty() {
            self.notice_hand_edit(handle, &rel, &noted);
            self.publish_parts(handle, &["hand"]).await;
        }
    }

    fn schedule_save(self: &Arc<Self>, handle: &Arc<ProjectHandle>) {
        let generation = handle.edits.generation();
        let daemon = Arc::clone(self);
        let handle = Arc::clone(handle);
        tokio::spawn(async move {
            tokio::time::sleep(SAVE_DELAY).await;
            if handle.edits.generation() == generation {
                daemon.flush_edits(&handle).await;
            }
        });
    }

    /// Writes every edited file now.
    pub(crate) async fn flush_edits(self: &Arc<Self>, handle: &Arc<ProjectHandle>) {
        let h = Arc::clone(handle);
        let result = tokio::task::spawn_blocking(move || {
            let paths = h.project().content_paths();
            let mut errors = Vec::new();
            for pending in h.edits.take_dirty() {
                let path = match paths.file(&pending.file) {
                    Ok(p) => p,
                    Err(e) => {
                        errors.push(e.to_string());
                        continue;
                    }
                };
                if let Err(e) = mosim_project::fsutil::write_atomic(&path, pending.text.as_bytes())
                {
                    errors.push(e.to_string());
                }
            }
            h.edits
                .saved((!errors.is_empty()).then(|| errors.join("; ")));
        })
        .await;
        if let Err(err) = result {
            tracing::warn!(%err, "saving edits panicked");
        }
        self.publish_parts(handle, &["edits"]).await;
    }
}
