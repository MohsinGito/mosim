//! Publish handlers (doc 16, Publish): pipelines, plans, previews, applies with confirm points,
//! retries, and store accounts. One run per project at a time, on its own thread; the topic
//! `project/<id>/publish` shows it live. Applying, retrying, confirming and accounts are the
//! user's: `POST /rpc` (the CLI, so agents) is refused them (`UI_ONLY` in `rpc.rs`).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mosim_build::checks::BuildCheck;
use mosim_build::publish::accounts::{self, AccountInfo, AccountKind};
use mosim_build::publish::http::{Curl, Http};
use mosim_build::publish::run::{self as prun, Hooks, Plan, PublishRun};
use mosim_build::publish::steps::{Host, StepInfo};
use mosim_build::publish::{self, Pipeline};
use mosim_build::secrets::{EnvSecrets, Secrets};
use mosim_build::{BuildRecord, Profile};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use super::handlers::blocking;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{Ack, BuildRunParams, ProjectRef, RpcErrorCode};

/// A target's pipeline as the Publish page shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PipelineEntry {
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pipeline: Option<Pipeline>,
    /// The file doesn't parse.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    pub problems: Vec<BuildCheck>,
    /// Accounts it needs that aren't connected.
    pub missing: Vec<String>,
}

/// Topic `project/<id>/publish`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PublishState {
    pub pipelines: Vec<PipelineEntry>,
    /// Newest first (previews and applies).
    pub runs: Vec<PublishRun>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub running: Option<PublishRun>,
    /// The running (or last) run's log.
    pub log: Vec<String>,
    pub accounts: Vec<AccountKind>,
    pub connected: Vec<AccountInfo>,
    pub steps: Vec<StepInfo>,
    /// `.github/workflows/mosim.yml`, when it exists.
    pub ci: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PublishTargetParams {
    pub project: String,
    pub target: String,
    #[ts(optional, type = "Record<string, unknown>")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inputs: Option<Map<String, Value>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PublishApplyParams {
    pub project: String,
    pub target: String,
    /// The passed preview this applies.
    pub preview: String,
    #[ts(optional, type = "Record<string, unknown>")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inputs: Option<Map<String, Value>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PublishRetryParams {
    pub project: String,
    pub run: String,
    /// More inputs (a Steam Guard code).
    #[ts(optional, type = "Record<string, unknown>")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inputs: Option<Map<String, Value>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PublishConfirmParams {
    pub project: String,
    pub yes: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AccountSetParams {
    pub kind: String,
    #[ts(type = "Record<string, string>")]
    pub fields: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AccountParams {
    pub kind: String,
}

/// A project's run: the one going (or last), its log, how to stop it and answer its confirm.
#[derive(Default)]
struct Live {
    run: Option<PublishRun>,
    going: bool,
    log: Vec<String>,
    cancelled: Arc<AtomicBool>,
    confirm: Option<std::sync::mpsc::Sender<bool>>,
}

/// Publish runs by project.
#[derive(Default)]
pub struct Publishes(Mutex<HashMap<String, Live>>);

impl Publishes {
    fn with<T>(&self, project: &str, f: impl FnOnce(&mut Live) -> T) -> T {
        let mut map = self.0.lock().expect("publishes lock poisoned");
        f(map.entry(project.to_owned()).or_default())
    }

    /// Stops every run (on shutdown).
    pub fn stop_all(&self) {
        for live in self.0.lock().expect("publishes lock poisoned").values() {
            live.cancelled.store(true, Ordering::SeqCst);
            if let Some(tx) = &live.confirm {
                let _ = tx.send(false);
            }
        }
    }
}

/// What a run in the app has: the keychain (then `MOSIM_SECRET_*`), curl, and builds through
/// the build queue.
struct AppHost {
    daemon: Arc<Daemon>,
    project: String,
    facts: mosim_build::CodeFacts,
    http: Curl,
}

impl Secrets for AppHost {
    fn get(&self, name: &str) -> Option<String> {
        self.daemon.keys.get(name).or_else(|| EnvSecrets.get(name))
    }
}

impl Host for AppHost {
    fn secrets(&self) -> &dyn Secrets {
        self
    }
    fn http(&self) -> &dyn Http {
        &self.http
    }
    fn facts(&self) -> mosim_build::CodeFacts {
        self.facts.clone()
    }
    fn build(
        &self,
        target: &str,
        profile: Profile,
        line: &mut dyn FnMut(&str),
    ) -> mosim_build::Result<BuildRecord> {
        let started = std::time::Instant::now();
        while self.daemon.builds_running(&self.project) {
            if started.elapsed() > Duration::from_secs(30 * 60) {
                return Err(mosim_build::Error::Invalid(
                    "another build kept running".into(),
                ));
            }
            std::thread::sleep(Duration::from_secs(2));
        }
        line(&format!(
            "building {target} ({}): Build › Builds shows its log",
            profile.as_str()
        ));
        let params = BuildRunParams {
            project: self.project.clone(),
            target: target.to_owned(),
            profile: Some(profile),
            wait: Some(true),
            by: Some("publish".into()),
            device: None,
        };
        let rt = tokio::runtime::Handle::current();
        rt.block_on(self.daemon.build_run(params))
            .map_err(|e| mosim_build::Error::Invalid(e.message))
    }
}

fn invalid(m: impl Into<String>) -> crate::api::RpcError {
    rpc_error(RpcErrorCode::Invalid, m)
}

impl Daemon {
    /// Topic part `publish` (blocking work on a worker thread).
    pub(crate) async fn publish_snapshot(self: &Arc<Self>, id: &str) -> RpcResult<PublishState> {
        let handle = self.project(id)?;
        let (running, log, live_id) = self.publishes.with(id, |l| {
            (
                l.going.then(|| l.run.clone()).flatten(),
                l.log.clone(),
                l.run.as_ref().filter(|_| l.going).map(|r| r.id.clone()),
            )
        });
        blocking(move || {
            let project = handle.project();
            prun::settle_interrupted(&project, &live_id.into_iter().collect::<Vec<_>>());
            let connected = accounts::connected();
            let pipelines = mosim_build::target::list(&project)
                .into_iter()
                .map(|t| match publish::load(&project, &t.id) {
                    Ok(Some(p)) => PipelineEntry {
                        target: t.id,
                        problems: publish::check(&project, &p),
                        missing: accounts::missing(&p, &connected),
                        pipeline: Some(p),
                        error: None,
                    },
                    Ok(None) => PipelineEntry {
                        target: t.id,
                        pipeline: None,
                        error: None,
                        problems: Vec::new(),
                        missing: Vec::new(),
                    },
                    Err(err) => PipelineEntry {
                        target: t.id,
                        pipeline: None,
                        error: Some(err.to_string()),
                        problems: Vec::new(),
                        missing: Vec::new(),
                    },
                })
                .collect();
            Ok(PublishState {
                pipelines,
                runs: prun::runs(&project, None, 30),
                running,
                log,
                accounts: accounts::kinds(),
                connected: connected.into_values().collect(),
                steps: mosim_build::publish::steps::infos(),
                ci: project.root().join(mosim_build::ci::PATH).is_file(),
            })
        })
        .await
    }

    async fn publish_publish(self: &Arc<Self>, project: &str) {
        if let Ok(handle) = self.project(project) {
            self.publish_parts(&handle, &["publish", "build"]).await;
        }
    }

    pub(crate) async fn publish_plan(
        self: &Arc<Self>,
        params: PublishTargetParams,
    ) -> RpcResult<Plan> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let project = handle.project();
            let pipeline = publish::load(&project, &params.target)?
                .ok_or_else(|| invalid(format!("{} has no publish pipeline yet", params.target)))?;
            Ok(prun::plan(
                &project,
                &pipeline,
                &params.inputs.unwrap_or_default(),
            )?)
        })
        .await
    }

    /// `publish.starter`: the smallest pipeline that ships, for a target with none.
    pub(crate) async fn publish_starter(
        self: &Arc<Self>,
        params: PublishTargetParams,
    ) -> RpcResult<Pipeline> {
        let handle = self.project(&params.project)?;
        let pipeline = blocking(move || {
            let project = handle.project();
            if publish::path(&project, &params.target).is_file() {
                return Err(invalid(format!("{} already has a pipeline", params.target)));
            }
            let target = mosim_build::target::load(&project, &params.target)?;
            let p = publish::starter(&target);
            publish::save(&project, &p)?;
            Ok(p)
        })
        .await?;
        self.publish_publish(&params.project).await;
        Ok(pipeline)
    }

    /// `publish.preview`: every step's dry run. Returns once the run has started.
    pub(crate) async fn publish_preview(
        self: &Arc<Self>,
        params: PublishTargetParams,
    ) -> RpcResult<PublishRun> {
        self.start_publish(
            params.project,
            Start::New {
                target: params.target,
                inputs: params.inputs.unwrap_or_default(),
                dry: true,
            },
        )
        .await
    }

    /// `publish.apply`: the real run of a passed preview (the user's only).
    pub(crate) async fn publish_apply(
        self: &Arc<Self>,
        params: PublishApplyParams,
    ) -> RpcResult<PublishRun> {
        let handle = self.project(&params.project)?;
        let inputs = params.inputs.unwrap_or_default();
        {
            let (preview, target, inputs) = (
                params.preview.clone(),
                params.target.clone(),
                inputs.clone(),
            );
            blocking(move || {
                Ok(prun::previewed(
                    &handle.project(),
                    &preview,
                    &target,
                    &inputs,
                )?)
            })
            .await?;
        }
        self.start_publish(
            params.project,
            Start::New {
                target: params.target,
                inputs,
                dry: false,
            },
        )
        .await
    }

    /// `publish.retry`: from the step a failed apply stopped at.
    pub(crate) async fn publish_retry(
        self: &Arc<Self>,
        params: PublishRetryParams,
    ) -> RpcResult<PublishRun> {
        self.start_publish(
            params.project,
            Start::Retry {
                run: params.run,
                inputs: params.inputs.unwrap_or_default(),
            },
        )
        .await
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // the RPC table awaits every handler
    pub(crate) async fn publish_confirm(
        self: &Arc<Self>,
        params: PublishConfirmParams,
    ) -> RpcResult<Ack> {
        let tx = self.publishes.with(&params.project, |l| l.confirm.take());
        let Some(tx) = tx else {
            return Err(invalid("nothing is waiting for a confirm"));
        };
        let _ = tx.send(params.yes);
        Ok(Ack { ok: true })
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)]
    pub(crate) async fn publish_cancel(self: &Arc<Self>, params: ProjectRef) -> RpcResult<Ack> {
        let stopped = self.publishes.with(&params.project, |l| {
            if !l.going {
                return false;
            }
            l.cancelled.store(true, Ordering::SeqCst);
            if let Some(tx) = l.confirm.take() {
                let _ = tx.send(false);
            }
            true
        });
        Ok(Ack { ok: stopped })
    }

    /// `publish.account.set`: an account's fields into the keychain (the user's only).
    pub(crate) async fn publish_account_set(
        self: &Arc<Self>,
        params: AccountSetParams,
    ) -> RpcResult<Vec<AccountInfo>> {
        let summary = accounts::describe(&params.kind, &params.fields)?;
        let value = Value::Object(params.fields).to_string();
        self.keys
            .set(&accounts::secret_name(&params.kind), &value)
            .map_err(invalid)?;
        let kind = params.kind.clone();
        let all = blocking(move || Ok(accounts::remember(&kind, Some(summary))?)).await?;
        self.publish_all_publish().await;
        Ok(all.into_values().collect())
    }

    pub(crate) async fn publish_account_remove(
        self: &Arc<Self>,
        params: AccountParams,
    ) -> RpcResult<Vec<AccountInfo>> {
        self.keys
            .set(&accounts::secret_name(&params.kind), "")
            .map_err(invalid)?;
        let all = blocking(move || Ok(accounts::remember(&params.kind, None)?)).await?;
        self.publish_all_publish().await;
        Ok(all.into_values().collect())
    }

    /// `build.ci.write`: Mosim's CI workflow from the targets (0 tokens).
    pub(crate) async fn build_ci_write(self: &Arc<Self>, params: ProjectRef) -> RpcResult<String> {
        let handle = self.project(&params.project)?;
        let path = blocking(move || {
            let project = handle.project();
            let path = project.root().join(mosim_build::ci::PATH);
            mosim_project::fsutil::write_atomic(
                &path,
                mosim_build::ci::workflow(&project).as_bytes(),
            )?;
            Ok(mosim_build::ci::PATH.to_owned())
        })
        .await?;
        self.publish_publish(&params.project).await;
        Ok(path)
    }

    async fn publish_all_publish(self: &Arc<Self>) {
        for id in self.project_ids() {
            self.publish_publish(&id).await;
        }
    }

    #[allow(clippy::too_many_lines)]
    async fn start_publish(
        self: &Arc<Self>,
        project_id: String,
        start: Start,
    ) -> RpcResult<PublishRun> {
        let handle = self.project(&project_id)?;
        let cancelled = Arc::new(AtomicBool::new(false));
        let busy = self.publishes.with(&project_id, |l| {
            if l.going {
                return true;
            }
            l.going = true;
            l.log.clear();
            l.cancelled = Arc::clone(&cancelled);
            l.confirm = None;
            false
        });
        if busy {
            return Err(invalid("a publish run is going: wait for it or stop it"));
        }
        let facts = {
            let h = Arc::clone(&handle);
            blocking(move || Ok(super::build::code_facts(&h))).await?
        };
        let (started_tx, started_rx) = tokio::sync::oneshot::channel::<RpcResult<PublishRun>>();
        let (tick_tx, mut tick_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
        let daemon = Arc::clone(self);
        let project = handle.project();
        let pid = project_id.clone();
        let rt = tokio::runtime::Handle::current();
        std::thread::spawn(move || {
            let _guard = rt.enter();
            let host = AppHost {
                daemon: Arc::clone(&daemon),
                project: pid.clone(),
                facts,
                http: Curl,
            };
            let mut started_tx = Some(started_tx);
            let tick = || {
                let _ = tick_tx.send(());
            };
            let mut on_update = |r: &PublishRun| {
                daemon.publishes.with(&pid, |l| l.run = Some(r.clone()));
                if let Some(tx) = started_tx.take() {
                    let _ = tx.send(Ok(r.clone()));
                }
                tick();
            };
            let mut on_line = |line: &str| {
                daemon.publishes.with(&pid, |l| {
                    l.log.push(line.to_owned());
                    if l.log.len() > 2000 {
                        l.log.drain(..200);
                    }
                });
                tick();
            };
            let mut confirm = |_: &PublishRun| {
                let (tx, rx) = std::sync::mpsc::channel::<bool>();
                daemon.publishes.with(&pid, |l| l.confirm = Some(tx));
                tick();
                rx.recv().unwrap_or(false)
            };
            let mut hooks = Hooks {
                on_update: &mut on_update,
                on_line: &mut on_line,
                confirm: &mut confirm,
                cancelled: &cancelled,
            };
            let result = match start {
                Start::New {
                    target,
                    inputs,
                    dry,
                } => match publish::load(&project, &target) {
                    Ok(Some(p)) => {
                        prun::start(&project, &p, &inputs, dry, "user", &host, &mut hooks)
                    }
                    Ok(None) => Err(mosim_build::Error::Invalid(format!(
                        "{target} has no publish pipeline"
                    ))),
                    Err(e) => Err(e),
                },
                Start::Retry { run, inputs } => {
                    prun::retry(&project, &run, &inputs, &host, &mut hooks)
                }
            };
            daemon.publishes.with(&pid, |l| {
                l.going = false;
                l.confirm = None;
                if let Err(err) = &result {
                    l.log.push(err.to_string());
                }
            });
            if let (Some(tx), Err(err)) = (started_tx.take(), &result) {
                let _ = tx.send(Err(crate::api::RpcError::from(
                    mosim_build::Error::Invalid(err.to_string()),
                )));
            }
            tick();
        });
        // Publishes the topic as the run moves (at most every 250 ms).
        let daemon = Arc::clone(self);
        let pid = project_id.clone();
        tokio::spawn(async move {
            while tick_rx.recv().await.is_some() {
                tokio::time::sleep(Duration::from_millis(250)).await;
                while tick_rx.try_recv().is_ok() {}
                daemon.publish_publish(&pid).await;
            }
            daemon.publish_publish(&pid).await;
        });
        started_rx
            .await
            .map_err(|_| invalid("the run ended before it started"))?
    }
}

enum Start {
    New {
        target: String,
        inputs: Map<String, Value>,
        dry: bool,
    },
    Retry {
        run: String,
        inputs: Map<String, Value>,
    },
}
