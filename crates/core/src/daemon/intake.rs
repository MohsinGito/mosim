//! Intake (docs 15, 24): Bring notes what the user brings (their words, paths, links); study
//! sessions, normal sessions (doc 10), learn the other games into `.mosim/reference/`
//! (optional). Every job (a game brought, a Study button) starts a fresh session. Tools re-runs a
//! decode once its tool is installed. Design (`design.rs`) decides our game after it. Or one copy
//! session makes a game the user brought into ours and sets Mosim up for it, in place of both.

use std::sync::Arc;

use mosim_engine::brief::BriefRequest;
use mosim_engine::sessions::{SessionRecord, SessionStatus};
use mosim_intake::state::{COPY, STUDY};
use mosim_intake::study::{self, BringResult, GameDetail};
use mosim_intake::{IntakeState, jobs, sources};

use super::handlers::blocking;
use super::project::ProjectHandle;
use super::sessions::SessionSpec;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{
    IntakeAddParams, IntakeCopyParams, IntakeGameParams, IntakeInstallParams, IntakePickParams,
    IntakeScanParams, IntakeStudyParams, IntakeTable, IntakeTableInfo, IntakeTableParams,
    RpcErrorCode,
};

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    rpc_error(RpcErrorCode::Invalid, msg)
}

impl Daemon {
    pub(super) async fn intake_state(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
    ) -> RpcResult<IntakeState> {
        let project = handle.project();
        blocking(move || Ok(mosim_intake::state(&project))).await
    }

    pub(super) async fn publish_intake(self: &Arc<Self>, handle: &Arc<ProjectHandle>) {
        self.publish_parts(handle, &["intake"]).await;
    }

    /// Runs the free steps of some sources, one at a time, publishing as each finishes.
    async fn scan_sources(self: &Arc<Self>, handle: Arc<ProjectHandle>, ids: Vec<String>) {
        for id in ids {
            let project = handle.project();
            let source = id.clone();
            let _ = blocking(move || {
                sources::mark_running(&project, &source)?;
                Ok(())
            })
            .await;
            self.publish_intake(&handle).await;
            let project = handle.project();
            if let Err(err) = blocking(move || Ok(sources::scan(&project, &id)?)).await {
                tracing::warn!(err = err.message, "intake scan failed");
            }
            self.publish_intake(&handle).await;
        }
    }

    fn spawn_scan(self: &Arc<Self>, handle: &Arc<ProjectHandle>, ids: Vec<String>) {
        if ids.is_empty() {
            return;
        }
        let daemon = Arc::clone(self);
        let handle = Arc::clone(handle);
        tokio::spawn(async move { daemon.scan_sources(handle, ids).await });
    }

    /// An upload finished (`PUT /upload/<project>`): show it. The agent decodes it if it needs to.
    pub(crate) async fn intake_uploaded(self: &Arc<Self>, project: &str) {
        if let Ok(handle) = self.project(project) {
            self.publish_intake(&handle).await;
        }
    }

    /// The study settled: what it learned shows on Start (and Design draws from it).
    pub(crate) async fn after_intake_session(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        record: &SessionRecord,
    ) {
        if record.status == SessionStatus::Done {
            self.publish_parts(handle, &["design"]).await;
        }
        self.publish_intake(handle).await;
    }

    // -----------------------------------------------------------------------------------------
    // RPCs

    pub(crate) async fn intake_add(
        self: &Arc<Self>,
        params: IntakeAddParams,
    ) -> RpcResult<Vec<sources::Source>> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        let added = blocking(move || {
            let mut out = Vec::new();
            let mut urls = params.urls.unwrap_or_default();
            let mut paths = params.paths.unwrap_or_default();
            if let Some(text) = params.text.as_deref() {
                let (found, idea) = sources::split_input(text);
                urls.extend(found);
                paths.extend(
                    sources::local_paths(&idea)
                        .into_iter()
                        .map(|p| p.to_string_lossy().into_owned()),
                );
                if !idea.is_empty() {
                    out.push(sources::add_idea(&project, &idea)?);
                }
            }
            for url in urls {
                out.push(sources::add_url(&project, &url)?);
            }
            for path in paths {
                let path = match path.strip_prefix("~/") {
                    Some(rest) => dirs::home_dir().unwrap_or_default().join(rest),
                    None => std::path::PathBuf::from(path),
                };
                out.push(sources::add_dropped(&project, &path)?);
            }
            if out.is_empty() {
                return Err(invalid("add an idea, a link or a file"));
            }
            Ok(out)
        })
        .await?;
        // Only noted: a fresh study session (`intake.study`) reads it and brings in what the game needs. Links are resolved
        // to the stores they name (free, no download) so Start can show them.
        let links = added
            .iter()
            .filter(|s| s.kind == sources::SourceKind::Link && s.app.is_none())
            .filter(|s| s.link != Some(sources::LinkKind::Video))
            .map(|s| s.id.clone())
            .collect();
        self.spawn_resolve(&handle, links);
        self.publish_intake(&handle).await;
        Ok(added)
    }

    pub(crate) async fn intake_scan(
        self: &Arc<Self>,
        params: IntakeScanParams,
    ) -> RpcResult<IntakeState> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        // Never one still being copied in; unset: the ones waiting for a tool.
        let ids = blocking(move || {
            Ok(sources::list(&project)
                .into_iter()
                .filter(|s| s.scanned)
                .filter(|s| match &params.sources {
                    Some(ids) => ids.contains(&s.id),
                    None => s.steps.iter().any(|st| !st.needs.is_empty()),
                })
                .map(|s| s.id)
                .collect())
        })
        .await?;
        self.spawn_scan(&handle, ids);
        self.intake_state(&handle).await
    }

    /// `intake.study`: every job starts a fresh study session. With a message or just-brought
    /// sources it does that one job; with neither it studies everything brought so far.
    pub(crate) async fn intake_study(
        self: &Arc<Self>,
        params: IntakeStudyParams,
    ) -> RpcResult<IntakeState> {
        let handle = self.project(&params.project)?;
        let message = params
            .message
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .map(str::to_owned);
        let project = handle.project();
        let find = params.find.unwrap_or(false);
        let ids = params.sources.unwrap_or_default();
        let task = blocking(move || {
            let brought: Vec<sources::Source> = ids
                .iter()
                .filter_map(|id| sources::load(&project, id).ok())
                .collect();
            Ok(if message.is_none() && brought.is_empty() {
                jobs::study_task(&project, find)
            } else {
                jobs::job_task(&project, &brought, message.as_deref())
            })
        })
        .await?;
        let spec = SessionSpec {
            request: BriefRequest {
                section: "intake".to_owned(),
                job: STUDY.to_owned(),
                task,
                ..BriefRequest::default()
            },
            title: Some("Intake · Study".to_owned()),
            item: Some(STUDY.to_owned()),
            ..SessionSpec::default()
        };
        Box::pin(self.start_session(&params.project, spec)).await?;
        self.publish_intake(&handle).await;
        self.intake_state(&handle).await
    }

    /// `intake.copy`: starts a fresh session copying the game the user brought in as ours.
    pub(crate) async fn intake_copy(
        self: &Arc<Self>,
        params: IntakeCopyParams,
    ) -> RpcResult<IntakeState> {
        let handle = self.project(&params.project)?;
        let message = params
            .message
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .map(str::to_owned);
        let project = handle.project();
        let mut task = blocking(move || Ok(jobs::copy_task(&project))).await?;
        if let Some(text) = message {
            task.push_str("\n## The user adds\n\n");
            for line in text.lines() {
                task.push_str("> ");
                task.push_str(line);
                task.push('\n');
            }
        }
        let spec = SessionSpec {
            request: BriefRequest {
                section: "intake".to_owned(),
                job: COPY.to_owned(),
                task,
                ..BriefRequest::default()
            },
            title: Some("Intake · Copy".to_owned()),
            item: Some(COPY.to_owned()),
            ..SessionSpec::default()
        };
        Box::pin(self.start_session(&params.project, spec)).await?;
        self.publish_intake(&handle).await;
        self.intake_state(&handle).await
    }

    pub(crate) async fn intake_table(
        self: &Arc<Self>,
        params: IntakeTableParams,
    ) -> RpcResult<IntakeTable> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        blocking(move || {
            sources::load(&project, &params.source)?;
            let dir = sources::reference_dir(&project).join(&params.source);
            let conn = mosim_intake::tables::open(&dir).map_err(invalid)?;
            let found = params
                .find
                .as_deref()
                .map(str::trim)
                .filter(|w| !w.is_empty())
                .map(|w| mosim_intake::tables::find(&conn, w, 60))
                .unwrap_or_default();
            let tables = mosim_intake::tables::tables(&conn)
                .into_iter()
                .map(|t| IntakeTableInfo {
                    name: t.name,
                    rows: u32::try_from(t.rows).unwrap_or(u32::MAX),
                    kind: t.kind,
                    columns: u32::try_from(t.columns.len()).unwrap_or(0),
                })
                .collect();
            let Some(name) = params.table.as_deref() else {
                return Ok(IntakeTable {
                    tables,
                    table: None,
                    columns: Vec::new(),
                    rows: Vec::new(),
                    found,
                });
            };
            let name = mosim_intake::tables::resolve_table(&conn, name)
                .ok_or_else(|| invalid(format!("no table {name}")))?;
            let limit = params.limit.unwrap_or(20).min(200) as usize;
            let (columns, rows) =
                mosim_intake::tables::sample(&conn, &name, limit).map_err(invalid)?;
            Ok(IntakeTable {
                tables,
                table: Some(name),
                columns,
                rows,
                found,
            })
        })
        .await
    }

    /// `intake.game`: one game's page.
    pub(crate) async fn intake_game(
        self: &Arc<Self>,
        params: IntakeGameParams,
    ) -> RpcResult<GameDetail> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        blocking(move || {
            let source = sources::load(&project, &params.source)?;
            Ok(study::detail(&project, &source))
        })
        .await
    }

    /// `intake.pick`: Skip, Idea or Copy for one area of a game. Design reads the picks.
    pub(crate) async fn intake_pick(
        self: &Arc<Self>,
        params: IntakePickParams,
    ) -> RpcResult<GameDetail> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        blocking(move || {
            study::set_pick(&project, &params.source, &params.area, params.pick)
                .map_err(invalid)?;
            let source = sources::load(&project, &params.source)?;
            Ok(study::detail(&project, &source))
        })
        .await
    }

    /// `intake.bring`: brings in what the user picked from a game. Tools copy the mapped numbers
    /// and measured feel of Copy areas exactly; Idea areas go to Design with the picks.
    pub(crate) async fn intake_bring(
        self: &Arc<Self>,
        params: IntakeGameParams,
    ) -> RpcResult<BringResult> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        let out = blocking(move || {
            sources::load(&project, &params.source)?;
            Ok(study::bring(&project, &params.source))
        })
        .await?;
        if !out.written.is_empty() {
            self.publish_parts(&handle, &["design", "configs"]).await;
        }
        self.publish_intake(&handle).await;
        Ok(out)
    }

    /// `intake.forget`: deletes one studied game and everything learned from it.
    pub(crate) async fn intake_forget(
        self: &Arc<Self>,
        params: IntakeGameParams,
    ) -> RpcResult<IntakeState> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        blocking(move || Ok(sources::forget(&project, &params.source)?)).await?;
        self.publish_intake(&handle).await;
        self.publish_parts(&handle, &["design"]).await;
        self.intake_state(&handle).await
    }

    /// Installs a tool (only ever because the user pressed Install on it). Runs in the
    /// background; every open project shows it installing, and once it is here the sources
    /// waiting for it are scanned again.
    pub(crate) async fn intake_install(
        self: &Arc<Self>,
        params: IntakeInstallParams,
    ) -> RpcResult<IntakeState> {
        let handle = self.project(&params.project)?;
        let Some(spec) = mosim_intake::tools::spec(&params.tool) else {
            return Err(invalid(format!("unknown tool `{}`", params.tool)));
        };
        if mosim_intake::tools::begin(spec.id) {
            let daemon = Arc::clone(self);
            let id = spec.id;
            tokio::spawn(async move {
                daemon.publish_tools().await;
                let installed =
                    blocking(move || mosim_intake::tools::install(id).map_err(invalid)).await;
                if installed.is_ok() {
                    for h in daemon.open_projects() {
                        let project = h.project();
                        let waiting = blocking(move || {
                            Ok(mosim_intake::tools::waiting_for(
                                &sources::list(&project),
                                id,
                            ))
                        })
                        .await
                        .unwrap_or_default();
                        daemon.spawn_scan(&h, waiting);
                    }
                }
                daemon.publish_tools().await;
            });
        }
        self.intake_state(&handle).await
    }

    /// Tools are per machine: every open project's Start shows the same install.
    async fn publish_tools(self: &Arc<Self>) {
        for h in self.open_projects() {
            self.publish_intake(&h).await;
        }
    }
}
