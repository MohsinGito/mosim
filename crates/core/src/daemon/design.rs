//! Design: the board session draws the game on the design board (a board like any other, key
//! `design`), and the docs session writes the docs and the Direction from it when the user says
//! "This is my game". What the user does on the board goes through the board RPCs.

use std::sync::Arc;

use mosim_engine::brief::BriefRequest;
use mosim_engine::design::{self, DesignState};
use mosim_engine::sessions::{SessionRecord, SessionStatus};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::handlers::blocking;
use super::project::ProjectHandle;
use super::sessions::SessionSpec;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{ProjectRef, RpcErrorCode, SessionIdParams};

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    rpc_error(RpcErrorCode::Invalid, msg)
}

/// `design.start`: starts the board session ("Draw my game"), or the docs session ("This is my
/// game", "Update the docs"), which marks the board as what the docs are written from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct DesignStartParams {
    pub project: String,
    /// `board` or `docs`.
    pub job: String,
    #[serde(default)]
    pub message: Option<String>,
}

/// `design.bring` (Bring anything, on both Design tabs): saves what came in to `brought.json` and
/// starts a fresh sorter session (`game.direction`) with it. Files are uploaded first
/// (`PUT /upload/<project>?for=directions`), which answers each one's path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct DesignBringParams {
    pub project: String,
    /// The user's words: a thought, or a link.
    #[serde(default)]
    pub words: Option<String>,
    /// Uploaded files, from the game folder.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<String>>")]
    pub files: Vec<String>,
}

/// The chat item of a design job's session.
fn item_of(job: &str) -> String {
    format!("design:{job}")
}

impl Daemon {
    pub(super) async fn publish_design(self: &Arc<Self>, handle: &Arc<ProjectHandle>) {
        self.publish_parts(handle, &["design"]).await;
    }

    fn art_ready(&self) -> bool {
        mosim_engine::sessions::harness::art_ready(&self.settings())
    }

    async fn design_state_of(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
    ) -> RpcResult<DesignState> {
        let project = handle.project();
        blocking(move || Ok(design::state(&project))).await
    }

    /// Types Mosim's note into a design session (resuming its CLI if it was closed).
    async fn tell_design(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        session: &str,
        text: &str,
    ) -> RpcResult<()> {
        let live = self.live_or_load(&handle.id, handle, session)?;
        self.send_input(handle, &live, text, "mosim").await
    }

    async fn start_design_session(
        self: &Arc<Self>,
        project_id: &str,
        job: &str,
        task: String,
    ) -> RpcResult<SessionRecord> {
        let title = if job == design::DOCS_JOB {
            "Design · Write the docs"
        } else {
            "Design · Board"
        };
        let spec = SessionSpec {
            request: BriefRequest {
                section: design::SECTION.to_owned(),
                job: job.to_owned(),
                task,
                ..BriefRequest::default()
            },
            title: Some(title.to_owned()),
            item: Some(item_of(job)),
            ..SessionSpec::default()
        };
        Box::pin(self.start_session(project_id, spec)).await
    }

    /// What the user said on the design board (`board.send`): typed into the board session, or a
    /// new one starts with it when none is open. The session's id.
    pub(super) async fn tell_design_board(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        text: &str,
    ) -> RpcResult<String> {
        let current = self.design_state_of(handle).await?;
        if let Some(job) = current
            .board_job
            .filter(|j| j.status != SessionStatus::Stopped)
        {
            self.tell_design(handle, &job.session, text).await?;
            return Ok(job.session);
        }
        let project = handle.project();
        let art = self.art_ready();
        let mut task = blocking(move || {
            Ok(design::board_task(
                &project,
                &mosim_intake::jobs::design_words(&project),
                art,
            ))
        })
        .await?;
        task.push('\n');
        task.push_str(text);
        let record = self
            .start_design_session(&handle.id, design::BOARD_JOB, task)
            .await?;
        self.publish_design(handle).await;
        Ok(record.id)
    }

    // -----------------------------------------------------------------------------------------
    // RPCs

    pub(crate) async fn design_state(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<DesignState> {
        let handle = self.project(&params.project)?;
        self.design_state_of(&handle).await
    }

    pub(crate) async fn design_start(
        self: &Arc<Self>,
        params: DesignStartParams,
    ) -> RpcResult<DesignState> {
        let handle = self.project(&params.project)?;
        let job = params.job.as_str();
        if job != design::BOARD_JOB && job != design::DOCS_JOB {
            return Err(invalid(format!("unknown design job {job:?}")));
        }
        let current = self.design_state_of(&handle).await?;
        if job == design::DOCS_JOB && current.board.items.is_empty() {
            return Err(invalid(
                "draw the game on the board first; the docs are written from it",
            ));
        }
        let message = params
            .message
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .map(str::to_owned);
        let open = if job == design::DOCS_JOB {
            current.docs_job
        } else {
            current.board_job
        };
        // Every job starts a fresh session; an older one still on it ends first.
        if let Some(open) = open.filter(|j| {
            !matches!(
                j.status,
                SessionStatus::Stopped | SessionStatus::Done | SessionStatus::Failed
            )
        }) {
            let stop = SessionIdParams {
                project: params.project.clone(),
                id: open.session,
                by: None,
            };
            if let Err(err) = self.session_stop(stop).await {
                tracing::warn!(err = err.message, "could not end the older design session");
            }
        }
        let project = handle.project();
        let docs = job == design::DOCS_JOB;
        let art = self.art_ready();
        let mut task = blocking(move || {
            Ok(if docs {
                // The task names what changed; then the board is what the docs come from.
                let task = design::docs_task(&project);
                design::approve(&project)?;
                task
            } else {
                design::board_task(&project, &mosim_intake::jobs::design_words(&project), art)
            })
        })
        .await?;
        if let Some(text) = message {
            task.push_str("\n## The user adds\n\n");
            for line in text.lines() {
                task.push_str("> ");
                task.push_str(line);
                task.push('\n');
            }
        }
        self.start_design_session(&params.project, job, task)
            .await?;
        self.publish_design(&handle).await;
        self.design_state_of(&handle).await
    }

    /// Bring anything: saves what came in and starts a fresh sorter session with it.
    pub(crate) async fn design_bring(
        self: &Arc<Self>,
        params: DesignBringParams,
    ) -> RpcResult<SessionRecord> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        let (words, files) = (params.words, params.files);
        let task = blocking(move || {
            let items = mosim_engine::direction::bring(&project, words.as_deref(), &files)?;
            Ok(mosim_engine::direction::bring_task(&items))
        })
        .await?;
        self.publish_parts(&handle, &["direction"]).await;
        let spec = SessionSpec {
            request: BriefRequest {
                section: "game".to_owned(),
                job: "direction".to_owned(),
                task,
                ..BriefRequest::default()
            },
            title: Some("Bring anything".to_owned()),
            ..SessionSpec::default()
        };
        Box::pin(self.start_session(&params.project, spec)).await
    }

    /// A design session settled: the board, docs and data it wrote show everywhere.
    pub(crate) async fn after_design_session(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        record: &SessionRecord,
    ) {
        if record.job == design::DOCS_JOB && record.status == SessionStatus::Done {
            self.publish_parts(handle, &["docs", "content", "intake", "retention"])
                .await;
        }
        self.publish_design(handle).await;
    }
}
