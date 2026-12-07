//! Retention (doc 22): topic `project/<id>/retention` (the files, dev plays and real players folded
//! per player, bot runs, quit strips, split tests and who drives fixes), dev plays and strips
//! arriving over the live link, and the RPCs the tab calls: bot runs on the headless runner,
//! reading real players through the game's adapter, keeping a calibration, split tests. The
//! funnel, leaks and simulation are computed from the topic by the runtime's model, in the tab.

use std::sync::Arc;
use std::time::{Duration, Instant};

use mosim_engine::retention::bots::{self, BotPlan};
use mosim_engine::retention::real::{self, RealSource, TestAction};
use mosim_engine::retention::{self, RetentionSettings};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::handlers::blocking;
use super::{Daemon, ProjectHandle, RpcResult, internal, rpc_error};
use crate::api::{Ack, ProjectRef, RpcErrorCode};

/// How often "Agent drives" looks for a leak to fix.
const DRIVE_EVERY: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RetentionModeParams {
    pub project: String,
    /// `drive`, `propose` or `agent`.
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub budget: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RetentionClearParams {
    pub project: String,
    /// `plays` (default: your dev plays), `real` (real players, read again from the start) or
    /// `strips`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub what: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RetentionBotsParams {
    pub project: String,
    /// Seeds per player type (default 2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub seeds: Option<u32>,
    /// Only say what a run would do (and what it costs in CPU time).
    #[serde(default)]
    #[ts(optional)]
    pub dry_run: Option<bool>,
    /// Stop the run in progress after its current batch.
    #[serde(default)]
    #[ts(optional)]
    pub stop: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RetentionCalibrateParams {
    pub project: String,
    /// Real players the kept fit was made on.
    pub players: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RetentionTestParams {
    pub project: String,
    pub test: TestAction,
}

impl Daemon {
    /// Forgets dev plays, real players or strips.
    pub(crate) async fn retention_clear(
        self: &Arc<Self>,
        params: RetentionClearParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let what = params.what.unwrap_or_else(|| "plays".to_owned());
        blocking(move || {
            let p = h.project();
            match what.as_str() {
                "plays" => retention::clear_plays(&p).map_err(internal),
                "real" => real::clear_real(&p).map_err(internal),
                "strips" => real::clear_strips(&p).map_err(internal),
                other => Err(rpc_error(
                    RpcErrorCode::Invalid,
                    format!("can't clear {other:?} (plays, real or strips)"),
                )),
            }
        })
        .await?;
        self.publish_parts(&handle, &["retention"]).await;
        Ok(Ack { ok: true })
    }

    /// Who drives fixes (doc 22, Tokens), saved in `.mosim/retention.json`.
    pub(crate) async fn retention_mode(
        self: &Arc<Self>,
        params: RetentionModeParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        blocking(move || {
            let p = h.project();
            retention::save_settings(
                &p,
                &RetentionSettings {
                    mode: params.mode,
                    budget: params.budget,
                    ..retention::project_settings(&p)
                },
            )
            .map_err(|e| rpc_error(RpcErrorCode::Invalid, e.to_string()))
        })
        .await?;
        self.publish_parts(&handle, &["retention"]).await;
        self.retention_drive(&handle).await;
        Ok(Ack { ok: true })
    }

    /// A `retention` message from a running game: `{ player, events }`, appended to its plays.
    pub(crate) async fn retention_events(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        msg: Value,
    ) {
        let player = msg
            .get("player")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let events = msg
            .get("events")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if events.is_empty() {
            return;
        }
        let h = Arc::clone(handle);
        let saved =
            tokio::task::spawn_blocking(move || retention::append(&h.project(), &player, &events))
                .await;
        match saved {
            Ok(Ok(_)) => {
                self.publish_parts(handle, &["retention"]).await;
                self.retention_drive(handle).await;
            }
            Ok(Err(err)) => tracing::warn!(%err, "retention events"),
            Err(err) => tracing::warn!(%err, "retention events task"),
        }
    }

    /// A quit strip from a running game (`{ player, strip }`), kept with its frames.
    pub(crate) async fn retention_strip(self: &Arc<Self>, handle: &Arc<ProjectHandle>, msg: Value) {
        let player = msg
            .get("player")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let Some(strip) = msg.get("strip").cloned() else {
            return;
        };
        let h = Arc::clone(handle);
        let saved = tokio::task::spawn_blocking(move || {
            real::save_strip(&h.project(), &player, &strip, "dev")
        })
        .await;
        match saved {
            Ok(Ok(_)) => self.publish_parts(handle, &["retention"]).await,
            Ok(Err(err)) => tracing::warn!(%err, "retention strip"),
            Err(err) => tracing::warn!(%err, "retention strip task"),
        }
    }

    /// Bot runs (doc 22, R4): the plan (what it plays and its CPU time), and unless `dryRun` the
    /// run itself in the background, the topic published after each batch.
    pub(crate) async fn retention_bots(
        self: &Arc<Self>,
        params: RetentionBotsParams,
    ) -> RpcResult<BotPlan> {
        let handle = self.project(&params.project)?;
        let seeds = params.seeds.unwrap_or(bots::DEFAULT_SEEDS).clamp(1, 20);
        if params.stop == Some(true) {
            let h = Arc::clone(&handle);
            blocking(move || bots::stop(&h.project()).map_err(internal)).await?;
            return Ok(BotPlan::default());
        }
        let h = Arc::clone(&handle);
        let mut plan = blocking(move || Ok(bots::plan(&h.project(), seeds))).await?;
        if params.dry_run == Some(true) || plan.missing.is_some() || plan.todo == 0 {
            return Ok(plan);
        }
        let h = Arc::clone(&handle);
        if bots::state(&h.project()).running.is_some() {
            return Err(rpc_error(RpcErrorCode::Invalid, "bots are already running"));
        }
        plan.started = true;
        let daemon = Arc::clone(self);
        let rt = tokio::runtime::Handle::current();
        tokio::task::spawn_blocking(move || {
            let publish = || {
                let d = Arc::clone(&daemon);
                let h = Arc::clone(&h);
                rt.spawn(async move { d.publish_parts(&h, &["retention"]).await });
            };
            if let Err(err) = bots::run(&h.project(), seeds, &publish) {
                tracing::warn!(%err, "bot runs");
            }
        });
        Ok(plan)
    }

    /// Reads real players' new events through the game's `retention.events` adapter.
    pub(crate) async fn retention_pull(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<RealSource> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let out = blocking(move || {
            real::pull(&h.project()).map_err(|e| rpc_error(RpcErrorCode::Invalid, e.to_string()))
        })
        .await;
        self.publish_parts(&handle, &["retention"]).await;
        out
    }

    /// The user kept a calibration (the files are already written): simulations now say
    /// "calibrated on N players" until the files change.
    pub(crate) async fn retention_calibrate(
        self: &Arc<Self>,
        params: RetentionCalibrateParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        blocking(move || real::save_calibration(&h.project(), params.players).map_err(internal))
            .await?;
        self.publish_parts(&handle, &["retention"]).await;
        Ok(Ack { ok: true })
    }

    /// Starts, stops, applies or removes a split test (UI only: agents never apply).
    pub(crate) async fn retention_test(
        self: &Arc<Self>,
        params: RetentionTestParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        blocking(move || {
            real::test_action(&h.project(), params.test)
                .map_err(|e| rpc_error(RpcErrorCode::Invalid, e.to_string()))
        })
        .await?;
        self.publish_parts(&handle, &["retention"]).await;
        Ok(Ack { ok: true })
    }

    /// "Agent drives" (doc 22): after plays or retention files change, a `fix` session on the top
    /// leak while the weekly token budget lasts. Looked at most once a minute per project.
    pub(crate) async fn retention_drive(self: &Arc<Self>, handle: &Arc<ProjectHandle>) {
        {
            let mut last = handle
                .retention_drive
                .lock()
                .expect("retention drive lock poisoned");
            if last.is_some_and(|t| t.elapsed() < DRIVE_EVERY) {
                return;
            }
            *last = Some(Instant::now());
        }
        let h = Arc::clone(handle);
        let job = tokio::task::spawn_blocking(move || retention::drive(&h.project())).await;
        let job = match job {
            Ok(Ok(Some(job))) => job,
            Ok(Ok(None)) => return,
            Ok(Err(err)) => {
                tracing::warn!(%err, "retention drive");
                return;
            }
            Err(err) => {
                tracing::warn!(%err, "retention drive task");
                return;
            }
        };
        let spec = super::sessions::SessionSpec {
            request: mosim_engine::brief::BriefRequest {
                section: "retention".to_owned(),
                job: "fix".to_owned(),
                task: job.task,
                targets: job.targets,
                ..mosim_engine::brief::BriefRequest::default()
            },
            title: Some(job.title),
            ..super::sessions::SessionSpec::default()
        };
        if let Err(err) = Box::pin(self.start_session(&handle.id, spec)).await {
            tracing::warn!(err = err.message, "retention drive session");
        }
    }
}
