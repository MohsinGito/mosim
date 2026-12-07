//! Build handlers (doc 16): targets, the Ready rows, and build jobs. One build per project at a
//! time. The build runs on a blocking thread and posts events to one task, which keeps the job's
//! state and publishes `project/<id>/build` and `project/<id>/build/log` (throttled).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mosim_build::builder::Step;
use mosim_build::devices::{Device, DeviceAction, DeviceKind, RunCtx};
use mosim_build::platform::Reach;
use mosim_build::run::{Hooks, RunOptions};
use mosim_build::state::RunningBuild;
use mosim_build::{BuildRecord, BuildState, Profile, Target};
use tokio::sync::{mpsc, oneshot};

use super::handlers::blocking;
use super::{Daemon, RpcResult, internal, rpc_error};
use crate::api::{
    Ack, BuildAgentParams, BuildApplied, BuildApplyParams, BuildGetParams, BuildLog,
    BuildRunParams, BuildSwitchParams, BuildTargetCreateParams, BuildTargetParams,
    BuildTargetSaveParams, ProjectRef, RpcErrorCode,
};

/// Lines the log topic keeps (the full log is in `log.txt`).
const LOG_LINES: usize = 2000;
/// How often a running build's log is published.
const PUBLISH_EVERY: Duration = Duration::from_millis(250);

impl From<mosim_build::Error> for crate::api::RpcError {
    fn from(err: mosim_build::Error) -> Self {
        use mosim_build::Error as E;
        match err {
            E::Project(e) => e.into(),
            E::NotFound(m) => rpc_error(RpcErrorCode::NotFound, format!("{m} not found")),
            E::Invalid(m) | E::Busy(m) => rpc_error(RpcErrorCode::Invalid, m),
            e @ E::Io { .. } => internal(e),
        }
    }
}

/// A project's build job: running, or the last one (for its log).
struct Job {
    running: Option<RunningBuild>,
    pid: Option<u32>,
    cancelled: Arc<AtomicBool>,
    log: BuildLog,
}

/// Build jobs by project.
#[derive(Default)]
pub struct Builds(Mutex<HashMap<String, Job>>);

impl Builds {
    fn with<T>(&self, project: &str, f: impl FnOnce(&mut Job) -> T) -> Option<T> {
        self.0
            .lock()
            .expect("builds lock poisoned")
            .get_mut(project)
            .map(f)
    }

    fn running(&self, project: &str) -> Option<RunningBuild> {
        self.with(project, |j| j.running.clone()).flatten()
    }

    fn log(&self, project: &str) -> BuildLog {
        self.with(project, |j| j.log.clone()).unwrap_or_default()
    }

    /// Kills every running build (on shutdown).
    pub fn kill_all(&self) {
        for job in self.0.lock().expect("builds lock poisoned").values() {
            job.cancelled.store(true, Ordering::SeqCst);
            if let Some(pid) = job.pid {
                super::procs::kill_tree(pid);
            }
        }
    }
}

/// What the build thread posts to the job's task.
enum Event {
    Started(BuildRecord),
    Line(String),
    Step(String, Option<u32>),
    Done(Result<BuildRecord, mosim_build::Error>),
}

/// What running a build on a device needs, worked out before the build starts.
struct DeviceRunPlan {
    device: Device,
    opts: RunOptions,
    reverse: Vec<(u16, u16)>,
    dev_url: Option<String>,
    dev_port: Option<u16>,
}

/// Installs and launches a finished build (blocking, on the build's thread).
fn run_on_device(
    project: &mosim_project::Project,
    record: &mut BuildRecord,
    run: &DeviceRunPlan,
    hooks: &mut Hooks<'_>,
) -> Result<(), mosim_build::Error> {
    let target = mosim_build::target::load(project, &record.target)?;
    let plugin = mosim_build::platform::get(target.platform)
        .ok_or_else(|| mosim_build::Error::Invalid("unknown platform".into()))?;
    let artifact = record.artifact.as_ref().map(|a| project.root().join(a));
    let ctx = RunCtx {
        device: &run.device,
        target: &target,
        profile: record.profile,
        artifact: artifact.as_deref(),
        dev_url: run.dev_url.as_deref(),
        reverse: &run.reverse,
    };
    let mut steps = plugin.run_steps(&ctx)?;
    if let Some(port) = run.dev_port {
        // The app loads the dev server at launch: wait for it to listen.
        let launch = steps
            .iter()
            .position(|s| s.label == "Launch")
            .unwrap_or(steps.len());
        steps.insert(
            launch,
            Step::func(
                "Dev server",
                format!("wait for the dev server on :{port}"),
                move |line| {
                    let start = std::time::Instant::now();
                    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
                    while std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(200))
                        .is_err()
                    {
                        if start.elapsed() > Duration::from_secs(60) {
                            return Err(mosim_build::Error::Invalid(format!(
                                "the dev server isn't listening on :{port}: see Play › dev server"
                            )));
                        }
                        std::thread::sleep(Duration::from_millis(500));
                    }
                    line(&format!("dev server up on :{port}"));
                    Ok(())
                },
            ),
        );
    }
    mosim_build::run::run_on_device(project, record, &run.device, &steps, hooks)
}

/// What the index knows about the game's code that Build checks (blocking: locks the index).
pub(crate) fn code_facts(handle: &super::ProjectHandle) -> mosim_build::CodeFacts {
    let index = handle.index.lock().expect("index lock poisoned");
    mosim_build::CodeFacts {
        capabilities: index.capabilities().unwrap_or_else(|err| {
            tracing::warn!(%err, "could not read capabilities from the index");
            Vec::new()
        }),
    }
}

impl Daemon {
    /// The device, the build options and the ports a device run needs; boots an emulator that
    /// is off so it comes up while the game builds.
    async fn prepare_device_run(
        self: &Arc<Self>,
        handle: &Arc<super::ProjectHandle>,
        target_id: &str,
        device_id: &str,
        profile: Profile,
    ) -> RpcResult<DeviceRunPlan> {
        let project = handle.project();
        let tid = target_id.to_owned();
        let did = device_id.to_owned();
        let (target, device) = blocking(move || {
            let target = mosim_build::target::load(&project, &tid)?;
            let device = mosim_build::devices::all()
                .into_iter()
                .find(|d| d.id == did)
                .ok_or_else(|| {
                    rpc_error(
                        RpcErrorCode::NotFound,
                        format!("device {did} isn't connected"),
                    )
                })?;
            Ok((target, device))
        })
        .await?;
        if device.platform != target.platform {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                format!(
                    "{} can't run {} builds",
                    device.name,
                    target.platform.as_str()
                ),
            ));
        }
        if device.kind == DeviceKind::Browser {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                "browsers run the game from the dev server: use Launch (device.action) instead of a build",
            ));
        }
        if !device.usable() {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                device
                    .hint
                    .clone()
                    .unwrap_or_else(|| format!("{} isn't ready", device.name)),
            ));
        }
        let plugin = mosim_build::platform::get(target.platform)
            .ok_or_else(|| rpc_error(RpcErrorCode::Invalid, "unknown platform"))?;
        let mut plan = DeviceRunPlan {
            device: device.clone(),
            opts: RunOptions {
                dev_url: None,
                format: plugin.device_format(&device).map(str::to_owned),
                ..RunOptions::default()
            },
            reverse: Vec::new(),
            dev_url: None,
            dev_port: None,
        };
        if plugin.uses_dev_server(&target, profile) {
            let reach = plugin.reach(&device);
            if reach == Reach::Unreachable {
                // Nothing forwards the device's ports here: the dev build carries the game.
                plan.opts.bundle = true;
            } else {
                let (url, port) = self.device_dev_url(handle, target_id, reach).await?;
                plan.opts.dev_url = Some(url.clone());
                plan.dev_url = Some(url);
                plan.dev_port = Some(port);
                if reach == Reach::Reverse {
                    plan.reverse = vec![
                        (port, port),
                        (super::devices::DEVICE_LINK_PORT, self.config.port),
                    ];
                }
            }
        }
        if device.kind == DeviceKind::Virtual {
            let params = crate::api::DeviceActionParams {
                device: device.id.clone(),
                action: DeviceAction::Boot,
                project: None,
                target: None,
                build: None,
            };
            self.device_action(params).await?;
        }
        Ok(plan)
    }

    /// Topic part `build` (blocking work on a worker thread).
    pub(crate) async fn build_snapshot(self: &Arc<Self>, id: &str) -> RpcResult<BuildState> {
        let handle = self.project(id)?;
        let running = self.builds.running(id);
        let live: Vec<String> = running.iter().map(|r| r.build.clone()).collect();
        let mut state = blocking(move || {
            let facts = code_facts(&handle);
            Ok(mosim_build::state(&handle.project(), &live, &facts))
        })
        .await?;
        state.running = running;
        Ok(state)
    }

    /// Topic part `build/log`.
    pub(crate) fn build_log_snapshot(&self, id: &str) -> BuildLog {
        self.builds.log(id)
    }

    async fn publish_build(self: &Arc<Self>, project: &str, parts: &[&str]) {
        if let Ok(handle) = self.project(project) {
            self.publish_parts(&handle, parts).await;
        }
    }

    pub(crate) async fn build_target_create(
        self: &Arc<Self>,
        params: BuildTargetCreateParams,
    ) -> RpcResult<Target> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let target = blocking(move || {
            let project = h.project();
            let target = mosim_build::target::create(
                &project,
                params.platform,
                params.id.as_deref().filter(|s| !s.is_empty()),
                params.store.as_deref(),
            )?;
            // A new target is what the user works on next: switch to it.
            mosim_build::active::switch(&project, target.platform, Some(&target.id), None)?;
            Ok(target)
        })
        .await?;
        self.publish_parts(&handle, &["build"]).await;
        Ok(target)
    }

    pub(crate) async fn build_target_save(
        self: &Arc<Self>,
        params: BuildTargetSaveParams,
    ) -> RpcResult<Target> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let target =
            blocking(move || Ok(mosim_build::target::save(&h.project(), *params.target)?)).await?;
        self.publish_parts(&handle, &["build"]).await;
        Ok(target)
    }

    pub(crate) async fn build_platform_switch(
        self: &Arc<Self>,
        params: BuildSwitchParams,
    ) -> RpcResult<mosim_build::active::ActiveBuild> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let active = blocking(move || {
            Ok(mosim_build::active::switch(
                &h.project(),
                params.platform,
                params.target.as_deref(),
                params.profile,
            )?)
        })
        .await?;
        self.publish_parts(&handle, &["build"]).await;
        Ok(active)
    }

    pub(crate) async fn build_target_delete(
        self: &Arc<Self>,
        params: BuildTargetParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        if self
            .builds
            .running(&params.project)
            .is_some_and(|r| r.target == params.target)
        {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                "that target is building; cancel the build first",
            ));
        }
        let h = Arc::clone(&handle);
        blocking(move || Ok(mosim_build::target::delete(&h.project(), &params.target)?)).await?;
        self.publish_parts(&handle, &["build"]).await;
        Ok(Ack { ok: true })
    }

    pub(crate) async fn build_get(
        self: &Arc<Self>,
        params: BuildGetParams,
    ) -> RpcResult<BuildRecord> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            Ok(mosim_build::run::get(
                &handle.project(),
                &params.target,
                params.build.as_deref(),
            )?)
        })
        .await
    }

    pub(crate) async fn build_log(self: &Arc<Self>, params: BuildGetParams) -> RpcResult<BuildLog> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let project = handle.project();
            let record = mosim_build::run::get(&project, &params.target, params.build.as_deref())?;
            let lines = mosim_build::run::log(&project, &params.target, Some(&record.id))?;
            Ok(BuildLog {
                build: Some(record.id),
                target: Some(params.target),
                running: record.status == mosim_build::BuildStatus::Running,
                lines,
            })
        })
        .await
    }

    pub(crate) async fn build_cancel(self: &Arc<Self>, params: ProjectRef) -> RpcResult<Ack> {
        let killed = self
            .builds
            .with(&params.project, |job| {
                if job.running.is_none() {
                    return false;
                }
                job.cancelled.store(true, Ordering::SeqCst);
                if let Some(r) = &mut job.running {
                    r.cancelling = true;
                }
                if let Some(pid) = job.pid {
                    super::procs::kill_tree(pid);
                }
                true
            })
            .unwrap_or(false);
        self.publish_build(&params.project, &["build"]).await;
        Ok(Ack { ok: killed })
    }

    /// Starts a build. Returns the record once it exists, or the finished one with `wait`.
    pub(crate) async fn build_run(
        self: &Arc<Self>,
        params: BuildRunParams,
    ) -> RpcResult<BuildRecord> {
        let handle = self.project(&params.project)?;
        let project_id = params.project.clone();
        let profile = params.profile.unwrap_or(Profile::Release);
        let run_on = match &params.device {
            Some(device) => Some(
                self.prepare_device_run(&handle, &params.target, device, profile)
                    .await?,
            ),
            None => None,
        };
        let facts = {
            let h = Arc::clone(&handle);
            blocking(move || Ok(code_facts(&h))).await?
        };
        let cancelled = Arc::new(AtomicBool::new(false));
        let remote = self
            .remote_for(&handle, &params.target, params.device.is_some(), &cancelled)
            .await?;
        {
            let mut jobs = self.builds.0.lock().expect("builds lock poisoned");
            if let Some(running) = jobs.get(&project_id).and_then(|j| j.running.as_ref()) {
                return Err(rpc_error(
                    RpcErrorCode::Invalid,
                    format!("{} is already building; wait or cancel it", running.target),
                ));
            }
            jobs.insert(
                project_id.clone(),
                Job {
                    running: Some(RunningBuild {
                        build: String::new(),
                        target: params.target.clone(),
                        profile,
                        step: "Starting".into(),
                        started: mosim_engine::sessions::now(),
                        cancelling: false,
                    }),
                    pid: None,
                    cancelled: Arc::clone(&cancelled),
                    log: BuildLog {
                        build: None,
                        target: Some(params.target.clone()),
                        running: true,
                        lines: Vec::new(),
                    },
                },
            );
        }

        let (tx, rx) = mpsc::unbounded_channel::<Event>();
        let (started_tx, started_rx) = oneshot::channel::<RpcResult<BuildRecord>>();
        let (done_tx, done_rx) = oneshot::channel::<RpcResult<BuildRecord>>();
        let project = handle.project();
        let target = params.target.clone();
        let by = params.by.clone().unwrap_or_else(|| "user".into());
        std::thread::spawn(move || {
            let send = |e| {
                let _ = tx.send(e);
            };
            let flag = Arc::clone(&cancelled);
            let mut on_start = |r: &BuildRecord| send(Event::Started(r.clone()));
            let mut on_line = |l: &str| send(Event::Line(l.to_owned()));
            let mut on_step = |s: &str, pid| send(Event::Step(s.to_owned(), pid));
            let mut hooks = Hooks {
                on_start: &mut on_start,
                on_line: &mut on_line,
                on_step: &mut on_step,
                cancelled: &flag,
            };
            let mut opts = run_on.as_ref().map(|r| r.opts.clone()).unwrap_or_default();
            opts.facts = facts;
            opts.remote = remote;
            let mut result =
                mosim_build::run::run_with(&project, &target, profile, &by, &opts, &mut hooks);
            if let (Ok(record), Some(run)) = (&mut result, &run_on) {
                if record.status == mosim_build::BuildStatus::Ok {
                    if let Err(err) = run_on_device(&project, record, run, &mut hooks) {
                        (hooks.on_line)(&err.to_string());
                    }
                }
            }
            send(Event::Done(result));
        });
        tokio::spawn(Arc::clone(self).follow_build(project_id, rx, started_tx, done_tx));

        if params.wait.unwrap_or(false) {
            return done_rx.await.map_err(internal)?;
        }
        match started_rx.await {
            Ok(result) => result,
            // The build ended before it started (it couldn't): its result says why.
            Err(_) => done_rx.await.map_err(internal)?,
        }
    }

    /// Whether a project has a build running.
    pub(crate) fn builds_running(&self, project: &str) -> bool {
        self.builds.running(project).is_some()
    }

    /// The build host for a target this computer can't build (iOS on Windows), with its token.
    async fn remote_for(
        self: &Arc<Self>,
        handle: &Arc<super::ProjectHandle>,
        target: &str,
        device: bool,
        cancelled: &Arc<AtomicBool>,
    ) -> RpcResult<Option<(mosim_build::remote::Remote, Arc<AtomicBool>)>> {
        let project = handle.project();
        let tid = target.to_owned();
        let target = blocking(move || Ok(mosim_build::target::load(&project, &tid)?)).await?;
        let Some(host) = mosim_build::remote::host_for(target.platform) else {
            return Ok(None);
        };
        if device {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                format!(
                    "{} builds on {}: its devices and logs are there, so Run it from Mosim on that Mac",
                    target.id, host.name
                ),
            ));
        }
        let token = self
            .keys
            .get(&mosim_build::remote::token_secret(&host.id))
            .ok_or_else(|| {
                rpc_error(
                    RpcErrorCode::Invalid,
                    format!(
                        "no token saved for {}: add it again in Build › Setup",
                        host.name
                    ),
                )
            })?;
        Ok(Some((
            mosim_build::remote::Remote { host, token },
            Arc::clone(cancelled),
        )))
    }

    /// `build.host.save`: adds a computer to build on, its token in the keychain.
    pub(crate) async fn build_host_save(
        self: &Arc<Self>,
        params: crate::api::BuildHostSaveParams,
    ) -> RpcResult<Vec<mosim_build::remote::BuildHost>> {
        if let Some(token) = params.token.as_deref().filter(|t| !t.trim().is_empty()) {
            self.keys
                .set(&mosim_build::remote::token_secret(&params.host.id), token)
                .map_err(|m| rpc_error(RpcErrorCode::Invalid, m))?;
        }
        let hosts = blocking(move || Ok(mosim_build::remote::save_host(params.host)?)).await?;
        self.publish_all_builds().await;
        Ok(hosts)
    }

    /// Hosts are per machine: every open project's Build topic shows them.
    async fn publish_all_builds(self: &Arc<Self>) {
        for id in self.project_ids() {
            self.publish_build(&id, &["build"]).await;
        }
    }

    /// `build.agent`: starts a Build agent job (setup, fix, optimize, listing) as a `build`
    /// section session. Signing and the build number are remembered first: the session's checks
    /// put them back if the agent changed them.
    pub(crate) async fn build_agent(
        self: &Arc<Self>,
        params: BuildAgentParams,
    ) -> RpcResult<mosim_engine::sessions::SessionRecord> {
        let handle = self.project(&params.project)?;
        let busy = self
            .sessions
            .active_items(&params.project, "build")
            .into_iter()
            .find(|i| {
                mosim_build::agents::parse_item(i).is_some_and(|(_, t, _)| t == params.target)
            });
        if let Some(item) = busy {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                format!(
                    "an agent is already working on {} ({item}); wait for it or stop it",
                    params.target
                ),
            ));
        }
        let h = Arc::clone(&handle);
        let (target, job, build) = (params.target.clone(), params.job, params.build.clone());
        let note = params.note.filter(|n| !n.trim().is_empty());
        let task = blocking(move || {
            let project = h.project();
            let facts = code_facts(&h);
            let mut task =
                mosim_build::agents::task(&project, job, &target, build.as_deref(), &facts)?;
            if let Some(note) = note {
                task.task = format!("{}\n\nThe user adds: {}", task.task, note.trim());
            }
            mosim_build::agents::guard(&project, &target)?;
            Ok(task)
        })
        .await?;
        let spec = super::sessions::SessionSpec {
            request: mosim_engine::brief::BriefRequest {
                section: "build".to_owned(),
                job: task.job.as_str().to_owned(),
                task: task.task,
                ..mosim_engine::brief::BriefRequest::default()
            },
            title: Some(task.title),
            item: Some(task.item),
            ..super::sessions::SessionSpec::default()
        };
        Box::pin(self.start_session(&params.project, spec)).await
    }

    /// `build.apply`: a Ready row's 0-token fix.
    pub(crate) async fn build_apply(
        self: &Arc<Self>,
        params: BuildApplyParams,
    ) -> RpcResult<BuildApplied> {
        let handle = self.project(&params.project)?;
        let h = Arc::clone(&handle);
        let changes = blocking(move || {
            let project = h.project();
            let mut target = mosim_build::target::load(&project, &params.target)?;
            let changes = match params.fix.as_str() {
                "capabilities" => mosim_build::capabilities::apply(&mut target, &code_facts(&h)),
                other => {
                    return Err(rpc_error(
                        RpcErrorCode::Invalid,
                        format!("no fix called {other:?}"),
                    ));
                }
            };
            if !changes.is_empty() {
                mosim_build::target::save(&project, target)?;
            }
            Ok(changes)
        })
        .await?;
        self.publish_parts(&handle, &["build"]).await;
        Ok(BuildApplied { changes })
    }

    /// What a Build agent session still has to fix when it says it's done (blocking): a fix is
    /// checked by rebuilding; the other jobs by their 0-token checks. Signing it changed is put
    /// back either way.
    pub(crate) fn build_problems(
        self: &Arc<Self>,
        handle: &super::ProjectHandle,
        record: &mosim_engine::sessions::SessionRecord,
    ) -> Vec<String> {
        if record.section != "build" {
            return Vec::new();
        }
        let Some((job, target, profile)) = record
            .item
            .as_deref()
            .and_then(mosim_build::agents::parse_item)
        else {
            return Vec::new();
        };
        let project = handle.project();
        let facts = code_facts(handle);
        let mut problems = mosim_build::agents::problems(&project, job, &target, &facts);
        if job == mosim_build::agents::AgentJob::Fix && problems.is_empty() {
            let profile = profile.unwrap_or(Profile::Release);
            problems.extend(self.rebuild_after_fix(&handle.id, &target, profile));
        }
        problems
    }

    /// After a fix session says it's done: rebuild the profile it fixed (blocking; waits for a
    /// build already running to end first). `None` when it built.
    pub(crate) fn rebuild_after_fix(
        self: &Arc<Self>,
        project: &str,
        target: &str,
        profile: Profile,
    ) -> Option<String> {
        let rt = tokio::runtime::Handle::current();
        let started = std::time::Instant::now();
        while self.builds.running(project).is_some() {
            if started.elapsed() > Duration::from_secs(20 * 60) {
                return Some("Mosim couldn't rebuild: another build kept running".into());
            }
            std::thread::sleep(Duration::from_secs(2));
        }
        let params = BuildRunParams {
            project: project.to_owned(),
            target: target.to_owned(),
            profile: Some(profile),
            wait: Some(true),
            by: Some("agent".into()),
            device: None,
        };
        match rt.block_on(self.build_run(params)) {
            Ok(record) => mosim_build::agents::rebuild_problem(&record),
            Err(err) => Some(format!("Mosim couldn't rebuild: {}", err.message)),
        }
    }

    /// The job's one task: applies the build thread's events and publishes, throttled.
    async fn follow_build(
        self: Arc<Self>,
        project: String,
        mut rx: mpsc::UnboundedReceiver<Event>,
        started: oneshot::Sender<RpcResult<BuildRecord>>,
        done: oneshot::Sender<RpcResult<BuildRecord>>,
    ) {
        let mut started = Some(started);
        let mut tick = tokio::time::interval(PUBLISH_EVERY);
        let mut dirty_log = false;
        let mut dirty_state = false;
        loop {
            tokio::select! {
                event = rx.recv() => {
                    let Some(event) = event else { break };
                    match event {
                        Event::Started(record) => {
                            self.builds.with(&project, |job| {
                                if let Some(r) = &mut job.running {
                                    r.build.clone_from(&record.id);
                                }
                                job.log.build = Some(record.id.clone());
                            });
                            if let Some(tx) = started.take() {
                                let _ = tx.send(Ok(record));
                            }
                            dirty_state = true;
                        }
                        Event::Line(line) => {
                            self.builds.with(&project, |job| {
                                job.log.lines.push(line);
                                if job.log.lines.len() > LOG_LINES + LOG_LINES / 10 {
                                    let extra = job.log.lines.len() - LOG_LINES;
                                    job.log.lines.drain(..extra);
                                }
                            });
                            dirty_log = true;
                        }
                        Event::Step(step, pid) => {
                            self.builds.with(&project, |job| {
                                job.pid = pid;
                                if let Some(r) = &mut job.running {
                                    if r.step != step {
                                        r.step = step;
                                        dirty_state = true;
                                    }
                                }
                            });
                        }
                        Event::Done(result) => {
                            self.builds.with(&project, |job| {
                                job.running = None;
                                job.pid = None;
                                job.log.running = false;
                            });
                            let result = result.map_err(crate::api::RpcError::from);
                            if let Err(err) = &result {
                                self.builds.with(&project, |job| {
                                    job.log.lines.push(err.message.clone());
                                });
                            }
                            self.publish_build(&project, &["build", "build/log"]).await;
                            if let Some(tx) = started.take() {
                                let _ = tx.send(result.clone());
                            }
                            let _ = done.send(result);
                            return;
                        }
                    }
                }
                _ = tick.tick() => {
                    let parts: Vec<&str> = [(dirty_state, "build"), (dirty_log, "build/log")]
                        .into_iter()
                        .filter_map(|(d, p)| d.then_some(p))
                        .collect();
                    if !parts.is_empty() {
                        self.publish_build(&project, &parts).await;
                        dirty_log = false;
                        dirty_state = false;
                    }
                }
            }
        }
    }
}
