//! Scenarios (doc 29): the play check runs in the background, one Scenario at a time, and the
//! `scenarios` topic carries both checks. Takes the user marks while playing are saved here.

use std::fmt::Write as _;
use std::sync::Arc;

use mosim_engine::scenarios::{self, PlayStatus};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::handlers::blocking;
use super::project::ProjectHandle;
use super::{Daemon, RpcResult, internal, rpc_error};
use crate::api::{Ack, ItemIdParams, RpcErrorCode, ShowRenderParams};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScenarioCheckParams {
    pub project: String,
    /// Scenarios to play; every one when absent.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ids: Option<Vec<String>>,
}

impl Daemon {
    /// Saves the picture Scene view's open game sent of a Scenario (`scenario-shot`, a PNG data
    /// URL) as its picture, then republishes the Scenarios.
    pub(crate) async fn scenario_live_shot(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        msg: &serde_json::Value,
    ) {
        use base64::Engine as _;
        let id = msg
            .get("id")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default();
        let data = msg
            .get("png")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default();
        let Some(b64) = data.strip_prefix("data:image/png;base64,") else {
            tracing::debug!(id, "scenario shot isn't a PNG data URL");
            return;
        };
        let Ok(png) = base64::engine::general_purpose::STANDARD.decode(b64) else {
            tracing::debug!(id, "scenario shot isn't base64");
            return;
        };
        let saved = {
            let index = handle.index.lock().expect("index lock poisoned");
            scenarios::save_live_shot(&handle.project(), &index, id, &png)
        };
        match saved {
            Ok(()) => self.publish_parts(handle, &["scenarios"]).await,
            Err(e) => tracing::debug!(id, err = %e, "scenario shot not saved"),
        }
    }

    /// Saves what the editor's game noted while running a Scenario (`scenario-trace`): the config
    /// values it read, the moments it played and the steps it named. Republishes when it changed.
    pub(crate) async fn scenario_trace(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        msg: &serde_json::Value,
    ) {
        let id = msg
            .get("id")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default();
        let saved = {
            let index = handle.index.lock().expect("index lock poisoned");
            scenarios::save_trace(&handle.project(), &index, id, msg)
        };
        match saved {
            Ok(()) => self.publish_parts(handle, &["scenarios"]).await,
            Err(e) => tracing::debug!(id, err = %e, "scenario trace not saved"),
        }
    }

    /// Starts the play check in the background; the topic shows it running, then the results.
    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // the RPC table awaits every handler
    pub(crate) async fn scenario_check(
        self: &Arc<Self>,
        params: ScenarioCheckParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let ids = params.ids.unwrap_or_default();
        self.start_scenario_check(&handle, ids)?;
        Ok(Ack { ok: true })
    }

    /// Plays `ids` (every Scenario when empty) unless a play check already runs.
    pub(crate) fn start_scenario_check(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        ids: Vec<String>,
    ) -> RpcResult<()> {
        {
            let mut runs = handle
                .scenario_runs
                .lock()
                .expect("scenario runs lock poisoned");
            if !runs.is_empty() {
                return Err(rpc_error(
                    RpcErrorCode::Invalid,
                    "a play check is already running",
                ));
            }
            let index = handle.index.lock().expect("index lock poisoned");
            let all = scenarios::state(&handle.project(), &index, &[]).map_err(internal)?;
            runs.extend(
                all.scenarios
                    .into_iter()
                    .map(|s| s.id)
                    .filter(|id| ids.is_empty() || ids.contains(id)),
            );
            if runs.is_empty() {
                return Ok(());
            }
        }
        let daemon = Arc::clone(self);
        let h = Arc::clone(handle);
        tokio::spawn(async move {
            daemon.publish_parts(&h, &["scenarios"]).await;
            let hh = Arc::clone(&h);
            let result = tokio::task::spawn_blocking(move || {
                let project = hh.project();
                // Its own index: the play check runs for a while and must not hold the shared one.
                let index = mosim_index::Index::open(&project).map_err(|e| e.to_string())?;
                scenarios::play_check(&project, &index, &ids).map_err(|e| e.to_string())?;
                scenarios::state(&project, &index, &[]).map_err(|e| e.to_string())
            })
            .await;
            h.scenario_runs
                .lock()
                .expect("scenario runs lock poisoned")
                .clear();
            let note = match result {
                Ok(Ok(state)) => summary(&state.scenarios),
                Ok(Err(e)) => format!("Scenarios: not played ({e})"),
                Err(e) => format!("Scenarios: not played ({e})"),
            };
            tracing::info!(project = h.id, "{note}");
            daemon.publish_parts(&h, &["scenarios"]).await;
        });
        Ok(())
    }

    pub(crate) async fn scenario_approve(self: &Arc<Self>, params: ItemIdParams) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        blocking(move || {
            let index = h.index.lock().expect("index lock poisoned");
            scenarios::approve(&h.project(), &index, &params.id).map_err(internal)
        })
        .await?;
        self.publish_parts(&handle, &["scenarios"]).await;
        Ok(Ack { ok: true })
    }

    /// Pictures of anything in the game, as `mosim show` makes them (Play's Moments, the board's
    /// Show card).
    pub(crate) async fn show_render(
        self: &Arc<Self>,
        params: ShowRenderParams,
    ) -> RpcResult<mosim_engine::show::Shown> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            mosim_engine::show::render(&handle.project(), &params.show)
                .map_err(|e| rpc_error(RpcErrorCode::Invalid, e.to_string()))
        })
        .await
    }
}

/// `Scenarios: 3 work, 1 broken (boss: error: …)`.
fn summary(list: &[scenarios::Scenario]) -> String {
    let count = |s: PlayStatus| list.iter().filter(|x| x.play == s).count();
    let mut parts = Vec::new();
    for (status, word) in [
        (PlayStatus::Works, "work"),
        (PlayStatus::Broken, "broken"),
        (PlayStatus::LooksDifferent, "look different"),
        (PlayStatus::NotChecked, "not checked"),
    ] {
        let n = count(status);
        if n > 0 {
            parts.push(format!("{n} {word}"));
        }
    }
    let broken: Vec<String> = list
        .iter()
        .filter(|s| s.play == PlayStatus::Broken)
        .map(|s| format!("{}: {}", s.id, s.play_problems.join("; ")))
        .collect();
    let mut line = format!("Scenarios: {}", parts.join(", "));
    if !broken.is_empty() {
        let _ = write!(line, " ({})", broken.join(" · "));
    }
    line
}
