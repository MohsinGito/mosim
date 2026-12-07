//! Releases and Docs handlers (docs 06, 23): task writes, ticks, releases,
//! features, the roadmap and its gates, and docs. Sessions and the Board's
//! run queue are in `pipeline.rs`.

use std::sync::Arc;

use mosim_engine::docs::{self, DocHit};
use mosim_engine::releases::edit::{self, TickOutcome};
use mosim_engine::releases::{self, Release, ReleaseStatus, Task, TaskStatus};

use super::handlers::blocking;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{
    Ack, DocSaveParams, DocsSearchParams, FeatureAddParams, FeatureCommentParams,
    ReleaseCreateParams, ReleaseIdParams, ReleaseUpdateParams, RpcErrorCode, TaskAccepted,
    TaskChecklistParams, TaskCommentParams, TaskCreateParams, TaskIdParams, TaskItemParams,
    TaskUpdateParams, TickParams,
};

impl Daemon {
    /// Re-publishes releases right away (the watcher would too, a little later).
    pub(crate) async fn releases_changed(self: &Arc<Self>, project: &str) {
        if let Ok(handle) = self.project(project) {
            self.publish_parts(&handle, &["releases"]).await;
        }
    }

    // -----------------------------------------------------------------------------------------
    // Tasks

    pub(crate) async fn task_create(self: &Arc<Self>, params: TaskCreateParams) -> RpcResult<Task> {
        let handle = self.project(&params.project)?;
        let task = blocking(move || {
            let project = handle.project();
            let release = match params.task.release.clone() {
                Some(r) => r,
                None => releases::load(&project)?.current.ok_or_else(|| {
                    rpc_error(RpcErrorCode::Invalid, "make a release first (New release)")
                })?,
            };
            Ok(edit::create_task(&project, &release, &params.task)?)
        })
        .await?;
        self.releases_changed(&params.project).await;
        Ok(task)
    }

    pub(crate) async fn task_update(self: &Arc<Self>, params: TaskUpdateParams) -> RpcResult<Task> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let task =
            blocking(move || Ok(edit::update(&handle.project(), &params.id, &params.patch)?))
                .await?;
        self.releases_changed(&project).await;
        Ok(task)
    }

    pub(crate) async fn task_tick(self: &Arc<Self>, params: TickParams) -> RpcResult<TickOutcome> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let outcome = blocking(move || {
            Ok(edit::tick(
                &handle.project(),
                &params.id,
                params.item,
                params.done,
                &params.evidence,
            )?)
        })
        .await?;
        self.releases_changed(&project).await;
        Ok(outcome)
    }

    /// The user approves a request: what it made lands in its tab.
    pub(crate) async fn task_approve(self: &Arc<Self>, params: TaskItemParams) -> RpcResult<Task> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let task = blocking(move || Ok(edit::approve(&handle.project(), &params.id, params.item)?))
            .await?;
        self.releases_changed(&project).await;
        self.preproduction_approved(&project, &task).await;
        Ok(task)
    }

    pub(crate) async fn task_checklist(
        self: &Arc<Self>,
        params: TaskChecklistParams,
    ) -> RpcResult<Task> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let task = blocking(move || {
            Ok(edit::set_checklist(
                &handle.project(),
                &params.id,
                &params.items,
            )?)
        })
        .await?;
        self.releases_changed(&project).await;
        Ok(task)
    }

    pub(crate) async fn task_comment(
        self: &Arc<Self>,
        params: TaskCommentParams,
    ) -> RpcResult<Task> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let ids = TaskIdParams {
            project: params.project.clone(),
            id: params.id.clone(),
        };
        let text = params.text.clone();
        let task = blocking(move || {
            Ok(edit::comment(
                &handle.project(),
                &params.id,
                "you",
                &params.text,
            )?)
        })
        .await?;
        self.releases_changed(&project).await;
        // The comment goes to the task's session, which resumes with it.
        let daemon = Arc::clone(self);
        tokio::spawn(async move { daemon.resume_task_with_comment(&ids, &text).await });
        Ok(task)
    }

    /// Deletes a task's comment (`item`: 1-based, as listed).
    pub(crate) async fn task_uncomment(
        self: &Arc<Self>,
        params: TaskItemParams,
    ) -> RpcResult<Task> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let task =
            blocking(move || Ok(edit::uncomment(&handle.project(), &params.id, params.item)?))
                .await?;
        self.releases_changed(&project).await;
        Ok(task)
    }

    /// Accepts a Review task: Done, a line in the release log (from its session's final note),
    /// the commit when that setting is on. The last accepted task moves the release to Ship.
    pub(crate) async fn task_accept(
        self: &Arc<Self>,
        params: TaskIdParams,
    ) -> RpcResult<TaskAccepted> {
        let handle = self.project(&params.project)?;
        let commit = self.settings().commit_on_accept;
        let project = params.project.clone();
        let (task, commit) = blocking(move || {
            let project = handle.project();
            let task = releases::load_task(&project, &params.id)?;
            let note = task
                .sessions
                .last()
                .map(|s| super::pipeline::last_text(&project, s))
                .unwrap_or_default();
            let (task, commit) = edit::accept(&project, &params.id, commit, &note)?;
            let release = releases::load_release(&project, &task.release)?;
            if release.status == ReleaseStatus::Building
                && release.tasks.iter().all(|t| t.status == TaskStatus::Done)
            {
                edit::update_release(
                    &project,
                    &release.id,
                    &edit::ReleasePatch {
                        status: Some(ReleaseStatus::Shipping),
                        ..edit::ReleasePatch::default()
                    },
                )?;
            }
            Ok((task, commit))
        })
        .await?;
        self.close_accepted(&project, |r| {
            r.task.as_deref() == Some(task.id.as_str()) || task.sessions.contains(&r.id)
        });
        self.releases_changed(&project).await;
        self.preproduction_approved(&project, &task).await;
        Ok(TaskAccepted { task, commit })
    }

    pub(crate) async fn task_delete(self: &Arc<Self>, params: TaskIdParams) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        blocking(move || Ok(edit::delete(&handle.project(), &params.id)?)).await?;
        self.releases_changed(&project).await;
        Ok(Ack { ok: true })
    }

    // -----------------------------------------------------------------------------------------
    // Releases

    pub(crate) async fn release_create(
        self: &Arc<Self>,
        params: ReleaseCreateParams,
    ) -> RpcResult<Release> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let release =
            blocking(move || Ok(edit::create_release(&handle.project(), &params.release)?)).await?;
        self.releases_changed(&project).await;
        Ok(release)
    }

    pub(crate) async fn release_update(
        self: &Arc<Self>,
        params: ReleaseUpdateParams,
    ) -> RpcResult<Release> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let shipped = params.patch.status == Some(ReleaseStatus::Shipped);
        let release = blocking(move || {
            Ok(edit::update_release(
                &handle.project(),
                &params.id,
                &params.patch,
            )?)
        })
        .await?;
        self.releases_changed(&project).await;
        if shipped {
            self.skin_shipped(&project, &release).await;
        }
        Ok(release)
    }

    pub(crate) async fn release_exit_tick(
        self: &Arc<Self>,
        params: TickParams,
    ) -> RpcResult<TickOutcome> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let outcome = blocking(move || {
            Ok(edit::tick_exit(
                &handle.project(),
                &params.id,
                params.item,
                params.done,
                &params.evidence,
            )?)
        })
        .await?;
        self.releases_changed(&project).await;
        Ok(outcome)
    }

    /// Marks a release shipped (Build's `release.ship` step does the same after publishing).
    pub(crate) async fn release_ship(
        self: &Arc<Self>,
        params: ReleaseIdParams,
    ) -> RpcResult<Release> {
        self.release_update(ReleaseUpdateParams {
            project: params.project,
            id: params.id,
            patch: edit::ReleasePatch {
                status: Some(ReleaseStatus::Shipped),
                ..edit::ReleasePatch::default()
            },
        })
        .await
    }

    pub(crate) async fn release_hotfix(
        self: &Arc<Self>,
        params: ReleaseIdParams,
    ) -> RpcResult<Release> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let release = blocking(move || Ok(edit::hotfix(&handle.project(), &params.id)?)).await?;
        self.releases_changed(&project).await;
        Ok(release)
    }

    pub(crate) async fn release_feature_add(
        self: &Arc<Self>,
        params: FeatureAddParams,
    ) -> RpcResult<Release> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let release = blocking(move || {
            Ok(edit::add_feature(
                &handle.project(),
                &params.release,
                &params.title,
                &params.why,
            )?)
        })
        .await?;
        self.releases_changed(&project).await;
        Ok(release)
    }

    /// A comment on a feature, before or while it builds: its tasks' agents read it.
    pub(crate) async fn release_feature_comment(
        self: &Arc<Self>,
        params: FeatureCommentParams,
    ) -> RpcResult<Release> {
        let handle = self.project(&params.project)?;
        let project = params.project.clone();
        let release = blocking(move || {
            Ok(edit::comment_feature(
                &handle.project(),
                &params.release,
                &params.feature,
                "you",
                &params.text,
            )?)
        })
        .await?;
        self.releases_changed(&project).await;
        Ok(release)
    }

    // -----------------------------------------------------------------------------------------
    // Roadmap

    // -----------------------------------------------------------------------------------------
    // Docs

    pub(crate) async fn docs_search(
        self: &Arc<Self>,
        params: DocsSearchParams,
    ) -> RpcResult<Vec<DocHit>> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(docs::search(&handle.project(), &params.query, 60)?)).await
    }

    /// Saves a doc. Only markdown under `docs/` is writable through this call.
    pub(crate) async fn doc_save(self: &Arc<Self>, params: DocSaveParams) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        if params
            .path
            .strip_prefix("docs/")
            .and_then(|p| p.strip_suffix(".md"))
            .is_none()
        {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                "only docs/**/*.md can be saved here",
            ));
        }
        blocking(move || {
            let path = handle.project().resolve(&params.path)?;
            mosim_project::fsutil::write_atomic(&path, params.text.as_bytes())?;
            Ok(Ack { ok: true })
        })
        .await
    }
}
