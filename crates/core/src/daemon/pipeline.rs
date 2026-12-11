//! What happens around sessions (doc 23 releases, doc 08 art): Plan the game writes the roadmap;
//! a release plan turns features into tasks; a task goes Build → free checks → nudges (in the
//! runner) → Review. The Board runs To do top to bottom,
//! respecting `after:`, side by side only when `touches` don't overlap. Art requests follow
//! their drawing session; a comment resumes the task's session.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use mosim_engine::brief::BriefRequest;
use mosim_engine::prompts;
use mosim_engine::releases::edit::{self, ReleasePatch, TaskPatch};
use mosim_engine::releases::{self, Release, ReleaseStatus, Task, TaskStatus};
use mosim_engine::sessions::{self, SessionRecord, SessionStatus};
use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::handlers::blocking;
use super::project::ProjectHandle;
use super::sessions::SessionSpec;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{
    Ack, FeatureIdParams, ProjectRef, ReleaseIdParams, RoadmapPlanParams, RpcErrorCode,
    SessionIdParams, TaskIdParams, TaskRunParams, TaskUnblockParams,
};

/// The Board's run queue of one project (topic part `queue`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct QueueState {
    pub running: bool,
    /// Why it paused itself (budget, a task waiting on another).
    pub paused: Option<String>,
    /// Build feature: only this feature's tasks start, all that can at once (no parallel cap,
    /// Auto-run or not), still in `after:` order and never two touching the same content.
    pub feature: Option<QueueFeature>,
}

/// The feature a queue builds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct QueueFeature {
    pub release: String,
    pub id: String,
}

impl QueueFeature {
    fn has(&self, task: &Task) -> bool {
        task.release == self.release && task.feature.as_deref() == Some(self.id.as_str())
    }
}

#[derive(Default)]
pub struct Queues {
    map: Mutex<HashMap<String, QueueState>>,
    /// Projects the user paused: Auto-run doesn't start their next task until Run.
    held: Mutex<HashSet<String>>,
}

impl Queues {
    pub fn state(&self, project: &str) -> QueueState {
        self.map
            .lock()
            .expect("queue lock poisoned")
            .get(project)
            .cloned()
            .unwrap_or_default()
    }

    fn hold(&self, project: &str, on: bool) {
        let mut held = self.held.lock().expect("queue lock poisoned");
        if on {
            held.insert(project.to_owned());
        } else {
            held.remove(project);
        }
    }

    fn held(&self, project: &str) -> bool {
        self.held
            .lock()
            .expect("queue lock poisoned")
            .contains(project)
    }

    fn set(&self, project: &str, state: QueueState) {
        self.map
            .lock()
            .expect("queue lock poisoned")
            .insert(project.to_owned(), state);
    }
}

/// The values the user set by hand in the files a task touches: the files that define its
/// `touches` refs and the code that uses them (from the index).
fn hand_set_values(handle: &ProjectHandle, task: &Task) -> String {
    let mut files: Vec<String> = Vec::new();
    {
        let index = handle.index.lock().expect("index lock poisoned");
        for r in task.touches.iter().filter(|t| t.contains(':')) {
            if let Ok(Some(item)) = index.item(r) {
                files.push(item.path);
            }
            if let Ok(uses) = index.uses(r) {
                files.extend(uses.into_iter().map(|u| u.path));
            }
        }
    }
    files.sort();
    files.dedup();
    super::hand::brief_lines(&handle.root(), &files)
}

/// Two tasks may run side by side when neither's `touches` is empty and they share none.
fn overlaps(a: &Task, b: &Task) -> bool {
    a.touches.is_empty() || b.touches.is_empty() || a.touches.iter().any(|t| b.touches.contains(t))
}

/// Whether a task's `after:` tasks are built (in Review or Done). Unknown ids don't block.
/// A `preproduction` task holds the rest until the user approves what it locks (or accepts it):
/// the release's screens, characters and effects are made from what was approved.
fn ready(task: &Task, all: &[Task]) -> bool {
    task.after.iter().all(|id| {
        all.iter()
            .find(|t| &t.id == id)
            .is_none_or(|t| match t.status {
                TaskStatus::Done => true,
                TaskStatus::Review => {
                    t.kind != "preproduction" || t.checklist.iter().all(|i| i.approved)
                }
                _ => false,
            })
    })
}

/// The task was stopped or failed: its session may still show `waiting` (its CLI reopened
/// idle to type into), but no one asked the user anything.
fn halted(task: &Task) -> bool {
    matches!(task.step.as_deref(), Some("stopped" | "failed"))
}

/// The task's newest session that can be picked up again: on disk, not removed from Mosim
/// (removed sessions are never reused; an older one is), and its CLI conversation started.
fn reusable(project: &Project, task: &Task) -> Option<SessionRecord> {
    task.sessions.iter().rev().find_map(|id| {
        sessions::load(project, id)
            .ok()
            .filter(|r| !r.removed && r.cli_session.is_some())
    })
}

/// Whether a Building task waits for the user: its checks still fail, or its agent asked something.
fn asks_user(project: &Project, task: &Task) -> bool {
    task.status == TaskStatus::Building
        && (task.needs_you
            || (!halted(task)
                && reusable(project, task).is_some_and(|r| r.status == SessionStatus::Waiting)))
}

/// A Building task nothing works on: its session stopped (by the user, interrupted, or the app
/// restarted) or failed, and it neither waits for the user nor is blocked.
/// Only the user's Run picks these up again (`queue_step` with `resume`).
fn stalled(project: &Project, task: &Task, active: &[String]) -> bool {
    task.status == TaskStatus::Building
        && task.blocked.is_empty()
        && task.step.as_deref() != Some("blocked")
        && !task.sessions.last().is_some_and(|s| active.contains(s))
        && !asks_user(project, task)
}

/// Why the queue stops with nothing to start: the user is next (a question, a review), or a
/// To do task waits on another. `None` when the release has nothing left to run.
fn stop_reason(
    project: &Project,
    all: &[Task],
    todo: &[&Task],
    active: &[String],
) -> Option<String> {
    if let Some(t) = all.iter().find(|t| asks_user(project, t)) {
        return Some(format!("{} waits for you", t.title));
    }
    if let Some(t) = all.iter().find(|t| stalled(project, t, active)) {
        return Some(format!("{} stopped: press Run to go on", t.title));
    }
    if let Some(t) = all
        .iter()
        .find(|t| t.status == TaskStatus::Review && t.kind == "preproduction")
    {
        return Some(format!("{} waits for you to approve its looks", t.title));
    }
    if let Some(t) = all.iter().find(|t| t.status == TaskStatus::Review) {
        return Some(format!("{} waits for your review", t.title));
    }
    if let Some(t) = all
        .iter()
        .find(|t| t.status == TaskStatus::Building && !t.blocked.is_empty())
    {
        return Some(format!("{} is blocked: see Blocked", t.title));
    }
    todo.first()
        .map(|t| format!("{} waits for {} (after:)", t.title, t.after.join(", ")))
}

/// The To do tasks to start now: in order, ready, and (above one at a time) not overlapping
/// what runs or what this pass starts.
fn pick<'a>(todo: &[&'a Task], all: &[Task], running: &[&Task], free: usize) -> Vec<&'a Task> {
    let mut out: Vec<&Task> = Vec::new();
    for &task in todo {
        if out.len() >= free {
            break;
        }
        if !ready(task, all) {
            continue;
        }
        let busy = running.iter().copied().chain(out.iter().copied());
        if busy.clone().next().is_some() && busy.into_iter().any(|r| overlaps(r, task)) {
            continue;
        }
        out.push(task);
    }
    out
}

impl Daemon {
    pub(crate) async fn publish_queue(self: &Arc<Self>, project: &str) {
        if let Ok(handle) = self.project(project) {
            self.publish_parts(&handle, &["queue", "releases"]).await;
        }
    }

    /// Pauses the run queue with a reason (budget).
    pub(crate) async fn pause_queue(self: &Arc<Self>, project: &str, why: &str) {
        let state = self.queues.state(project);
        if state.running {
            self.queues.set(
                project,
                QueueState {
                    running: false,
                    paused: Some(why.to_owned()),
                    feature: state.feature,
                },
            );
            self.publish_queue(project).await;
        }
    }

    /// Bookkeeping when a session starts: the task lists it; an art request is drawing.
    pub(crate) async fn on_session_started(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        record: &SessionRecord,
    ) {
        let project = handle.project();
        let record = record.clone();
        let _ = blocking(move || {
            if let Some(task) = spend_task(&project, &record) {
                sync_task_spend(&project, &task);
            }
            if record.section == "art"
                && let Some(item) = &record.item
            {
                let _ = mosim_engine::art::set_status(&project, item, "queued");
                // Drawn for a request's agent: it waits in the request until approved.
                if !item.starts_with("ask:")
                    && let Some((task, n)) = edit::session_request(&project, &record.id)
                {
                    let _ = edit::add_made(&project, &task, n, &format!("art:{item}"));
                }
            }
            Ok(())
        })
        .await;
        self.publish_parts(handle, &["releases", "art"]).await;
    }

    /// An image session settled: its art request's status.
    async fn after_art_session(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        status: SessionStatus,
        item: String,
    ) {
        let p = handle.project();
        let _ = blocking(move || {
            Ok(match status {
                SessionStatus::Failed | SessionStatus::Stopped => {
                    let _ = mosim_engine::art::set_status(&p, &item, "failed");
                    false
                }
                SessionStatus::Done => {
                    // Results on disk make it done; none means the drawing failed.
                    let has = mosim_engine::art::get(&p, &item).is_ok_and(|r| {
                        r.versions
                            .iter()
                            .any(|v| v.version == r.version && !v.images.is_empty())
                    });
                    let _ = mosim_engine::art::set_status(
                        &p,
                        &item,
                        if has { "done" } else { "failed" },
                    );
                    has
                }
                _ => false,
            })
        })
        .await;
        self.publish_parts(handle, &["art"]).await;
    }

    /// The step after a session settles (done, waiting, failed, stopped).
    pub(crate) async fn after_session(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        record: &SessionRecord,
    ) {
        let project = handle.project();
        // Files the agent changed that name a recipe: note the recipe version they were made from.
        if !record.touched.is_empty() {
            let p = project.clone();
            let touched = record.touched.clone();
            let session = record.id.clone();
            if let Err(err) = blocking(move || {
                Ok(mosim_engine::recipes::note_made(
                    &p,
                    &touched,
                    Some(&session),
                )?)
            })
            .await
            {
                tracing::warn!(
                    err = err.message,
                    "could not note what was made from recipes"
                );
            }
        }
        if record.section == "intake" {
            self.after_intake_session(handle, record).await;
            return;
        }
        if record.section == mosim_engine::design::SECTION {
            self.after_design_session(handle, record).await;
            return;
        }
        if record.section == "art" && record.job == "picture" {
            self.after_picture_session(handle, record).await;
            return;
        }
        if record.section == "art"
            && let Some(item) = record.item.clone()
        {
            self.after_art_session(handle, record.status, item).await;
        }
        if (record.section == "game" && record.job == "roadmap")
            || (record.section == "release" && record.job == "plan")
        {
            self.after_plan(handle, record).await;
            return;
        }
        // Made for a task from another tab (an `[art]` item), or started by such a session: only
        // its spend reaches the task. Its ticks are the agent's; the Board's pipeline is not run.
        let Some(task_id) = record.task.clone() else {
            let p = project.clone();
            let r = record.clone();
            let synced =
                blocking(move || Ok(spend_task(&p, &r).inspect(|task| sync_task_spend(&p, task))))
                    .await;
            if matches!(synced, Ok(Some(_))) {
                self.publish_parts(handle, &["releases"]).await;
            }
            return;
        };
        {
            let p = project.clone();
            let t = task_id.clone();
            let _ = blocking(move || {
                sync_task_spend(&p, &t);
                Ok(())
            })
            .await;
        }
        let Ok(task) = releases::load_task(&project, &task_id) else {
            return;
        };
        let pid = handle.id.clone();
        match record.status {
            SessionStatus::Done => match record.job.as_str() {
                // The agent finished what it could; the rest waits on the user under Blocked
                // while the queue goes on.
                _ if !task.blocked.is_empty() => {
                    self.set_task(handle, &task_id, TaskStatus::Building, Some("blocked"))
                        .await;
                }
                _ => {
                    // The queue moves on from `after_build`, once the task is in Review: until
                    // then its `after:` tasks aren't ready and the queue would skip them.
                    self.after_build(handle, &task.id, &record.id).await;
                    return;
                }
            },
            SessionStatus::Waiting => {
                self.publish_parts(handle, &["releases"]).await;
            }
            SessionStatus::Failed | SessionStatus::Stopped => {
                let step = if record.status == SessionStatus::Stopped {
                    "stopped"
                } else {
                    "failed"
                };
                self.set_task(handle, &task_id, TaskStatus::Building, Some(step))
                    .await;
            }
            _ => {}
        }
        if !record.status.is_active() {
            self.queue_next(&pid, record.status == SessionStatus::Done)
                .await;
        }
    }

    /// After Plan the game or a release plan: the views refresh; a finished release plan goes
    /// to Build when "Build right after planning" is on.
    async fn after_plan(self: &Arc<Self>, handle: &Arc<ProjectHandle>, record: &SessionRecord) {
        self.publish_parts(handle, &["releases"]).await;
        if record.section != "release" || record.status != SessionStatus::Done {
            return;
        }
        let Some(release) = record.item.clone() else {
            return;
        };
        // What the tasks were made from: later edits to the board show as "Plan changed".
        let project = handle.project();
        if let Err(err) = releases::plan_dir(&project, &release)
            .and_then(|dir| mosim_engine::board::mark_planned(&dir))
        {
            tracing::warn!(release, %err, "couldn't remember the plan board");
        }
        let has_tasks = releases::load_release(&handle.project(), &release)
            .is_ok_and(|r| r.status == ReleaseStatus::Planning && !r.tasks.is_empty());
        if has_tasks && self.settings().auto_build {
            let params = ReleaseIdParams {
                project: handle.id.clone(),
                id: release,
            };
            if let Err(err) = self.release_build(params).await {
                sessions::append_mosim(&handle.project(), &record.id, "bad", &err.message).ok();
            }
        }
    }

    /// Build done and checked: the trace, then Review, and the queue goes on.
    pub(crate) async fn after_build(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        task_id: &str,
        session: &str,
    ) {
        let project = handle.project();
        // The trace report (doc 25 Part G), when the game is open in Play.
        let h = Arc::clone(handle);
        let id = task_id.to_owned();
        let traced = tokio::task::spawn_blocking(move || {
            let report = super::code::measure_trace(&h)?;
            mosim_engine::releases::trace::save(&h.project(), &id, &report).ok()?;
            Some(report)
        })
        .await
        .ok()
        .flatten();
        let trace_note = match &traced {
            Some(r) if r.untraced > 0 => (
                "warn",
                format!(
                    "Trace: {} (untraced objects mean the trace is broken in {})",
                    r.line(),
                    r.untraced_in.join(", ")
                ),
            ),
            Some(r) => ("info", format!("Trace: {}", r.line())),
            None => (
                "info",
                "Trace: not measured (open the game in Play to measure it)".to_owned(),
            ),
        };
        sessions::append_mosim(&project, session, trace_note.0, &trace_note.1).ok();
        self.set_task(handle, task_id, TaskStatus::Review, None)
            .await;
        self.publish_session_now(&handle.id, session).await;
        self.queue_next(&handle.id, true).await;
    }

    async fn set_task(
        self: &Arc<Self>,
        handle: &Arc<ProjectHandle>,
        id: &str,
        status: TaskStatus,
        step: Option<&str>,
    ) {
        let project = handle.project();
        let patch = TaskPatch {
            status: Some(status),
            step: Some(step.unwrap_or("").to_owned()),
            ..TaskPatch::default()
        };
        let id = id.to_owned();
        let _ = blocking(move || Ok(edit::update(&project, &id, &patch)?)).await;
        self.publish_parts(handle, &["releases"]).await;
    }

    /// Starts the session that builds a task (or the given job: `fix`, `review`).
    pub(crate) async fn run_task(
        self: &Arc<Self>,
        project_id: &str,
        id: &str,
        job: Option<&str>,
    ) -> RpcResult<SessionRecord> {
        self.run_task_with(project_id, id, job, None).await
    }

    /// `run_task`, with `note` (what the user just said) at the end of the task message.
    async fn run_task_with(
        self: &Arc<Self>,
        project_id: &str,
        id: &str,
        job: Option<&str>,
        note: Option<&str>,
    ) -> RpcResult<SessionRecord> {
        let handle = self.project(project_id)?;
        let project = handle.project();
        let task = releases::load_task(&project, id)?;
        if let Some(last) = task.sessions.last()
            && self.sessions.active(project_id).contains(last)
        {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                "this task already has a session running",
            ));
        }
        let release = releases::load_release(&project, &task.release).ok();
        let job = job.unwrap_or("build");
        let was = task.status;
        self.set_task(&handle, id, TaskStatus::Building, Some("build"))
            .await;
        let mut targets = task.touches.clone();
        targets.retain(|t| t.contains(':'));
        let spec = SessionSpec {
            idle: false,
            media: None,
            request: BriefRequest {
                section: "release".into(),
                job: job.into(),
                targets,
                mentions: Vec::new(),
                task: {
                    let message = prompts::task::task_message(&task, release.as_ref());
                    let hand = hand_set_values(&handle, &task);
                    let message = prompts::start::task_with(&message, Some(&hand));
                    prompts::start::task_with(&message, note)
                },
                attachments: Vec::new(),
                checklist: prompts::task::checklist_lines(&task),
                directions: task.directions.clone(),
                recipes: task.recipes.clone(),
            },
            title: Some(format!("{} · {}", capitalize(job), task.title)),
            task: Some(task.id.clone()),
            item: None,
            version: None,
            for_task: None,
            parent: None,
            spawned_by: None,
            extra: None,
        };
        match self.start_session(project_id, spec).await {
            Ok(r) => Ok(r),
            Err(err) => {
                // A task whose session failed to start stays where it was.
                self.set_task(&handle, id, was, Some("failed")).await;
                Err(err)
            }
        }
    }

    /// After a task or session finishes: with Auto-run on, the queue goes on to what's next;
    /// off, it stops (what still runs finishes, nothing new starts). With Auto-run on, a task
    /// that finished its work (`done`) starts the queue even when it ran alone (or the app
    /// restarted), unless the user paused it: it stops only at what the user must answer.
    pub(crate) async fn queue_next(self: &Arc<Self>, project_id: &str, done: bool) {
        let mut state = self.queues.state(project_id);
        if !state.running {
            if !done || !self.settings().auto_run || self.queues.held(project_id) {
                return;
            }
            state = QueueState {
                running: true,
                ..QueueState::default()
            };
            self.queues.set(project_id, state.clone());
            self.publish_queue(project_id).await;
        }
        if !self.settings().auto_run && state.feature.is_none() {
            self.queues.set(project_id, QueueState::default());
            self.publish_queue(project_id).await;
            return;
        }
        self.queue_step(project_id, false).await;
    }

    /// The user approved the last item of a `preproduction` task: the queue that stopped to wait
    /// for them goes on, with Auto-run on, to the tasks that waited.
    pub(crate) async fn preproduction_approved(self: &Arc<Self>, project_id: &str, task: &Task) {
        let approved = task.kind == "preproduction" && task.checklist.iter().all(|i| i.approved);
        let state = self.queues.state(project_id);
        if !approved || state.running || state.paused.is_none() || !self.settings().auto_run {
            return;
        }
        self.queues.set(
            project_id,
            QueueState {
                running: true,
                paused: None,
                feature: state.feature,
            },
        );
        self.queue_step(project_id, false).await;
    }

    /// Auto-run was switched on: a project whose release has a task running keeps going when
    /// it finishes, as if Run had been pressed with Auto-run on.
    pub(crate) async fn on_auto_run(self: &Arc<Self>) {
        for project_id in self.project_ids() {
            let Ok(handle) = self.project(&project_id) else {
                continue;
            };
            let project = handle.project();
            let active = self.sessions.active(&project_id);
            let Ok(roadmap) = releases::load_roadmap(&project) else {
                continue;
            };
            let running = releases::load_releases(&project, &roadmap)
                .into_iter()
                .filter(|r| r.status == ReleaseStatus::Building)
                .flat_map(|r| r.tasks)
                .any(|t| t.sessions.last().is_some_and(|s| active.contains(s)));
            if running && !self.queues.state(&project_id).running {
                self.queues.set(
                    &project_id,
                    QueueState {
                        running: true,
                        ..QueueState::default()
                    },
                );
                self.publish_queue(&project_id).await;
            }
        }
    }

    /// While the queue runs, moves building releases on, up to the parallel setting: resumes
    /// stopped tasks (only with `resume`: the user pressed Run), then starts ready To do tasks in
    /// order. A task the user stopped, or that failed, never starts again on its own.
    async fn queue_step(self: &Arc<Self>, project_id: &str, resume: bool) {
        let state = self.queues.state(project_id);
        if !state.running {
            return;
        }
        let Ok(handle) = self.project(project_id) else {
            return;
        };
        let settings = self.settings();
        let project = handle.project();
        if let Err(why) = mosim_engine::sessions::cost::check_day_budget(&project, &settings) {
            self.pause_queue(project_id, &why).await;
            return;
        }
        let active = self.sessions.active(project_id);
        let Ok(roadmap) = releases::load_roadmap(&project) else {
            return;
        };
        let building: Vec<Release> = releases::load_releases(&project, &roadmap)
            .into_iter()
            .filter(|r| r.status == ReleaseStatus::Building)
            .collect();
        let all: Vec<Task> = building.iter().flat_map(|r| r.tasks.clone()).collect();
        // Build feature looks at its own tasks only; `after:` may still name any task.
        let scope = state.feature.clone();
        let mine = |t: &Task| scope.as_ref().is_none_or(|f| f.has(t));
        let scoped: Vec<Task> = all.iter().filter(|t| mine(t)).cloned().collect();
        let running: Vec<&Task> = all
            .iter()
            .filter(|t| t.sessions.last().is_some_and(|s| active.contains(s)))
            .collect();
        let todo: Vec<&Task> = all
            .iter()
            .filter(|t| t.status == TaskStatus::Todo && mine(t))
            .collect();
        // Stopped tasks go on first (they hold back what comes after them), then To do. Without
        // `resume` they stay stopped and still hold back what overlaps them.
        let cap = if scope.is_some() {
            usize::MAX
        } else {
            usize::from(settings.queue_parallel)
        };
        let free = cap.saturating_sub(running.len());
        let stopped: Vec<&Task> = all
            .iter()
            .filter(|t| stalled(&project, t, &active))
            .collect();
        let resume: Vec<&Task> = if resume {
            stopped
                .iter()
                .copied()
                .filter(|t| mine(t))
                .take(free)
                .collect()
        } else {
            Vec::new()
        };
        let busy: Vec<&Task> = running.iter().chain(&stopped).copied().collect();
        let start = pick(&todo, &all, &busy, free - resume.len());
        if start.is_empty() && resume.is_empty() && !running.iter().any(|t| mine(t)) {
            let paused = stop_reason(&project, &scoped, &todo, &active);
            self.queues.set(
                project_id,
                QueueState {
                    running: false,
                    paused,
                    feature: None,
                },
            );
            self.publish_queue(project_id).await;
            return;
        }
        for task in resume {
            if let Err(err) = Box::pin(self.resume_task(project_id, task)).await {
                tracing::warn!(
                    task = task.id,
                    err = err.message,
                    "the Board could not resume a task"
                );
                self.pause_queue(project_id, &err.message).await;
                return;
            }
        }
        for task in start {
            if let Err(err) = Box::pin(self.run_task(project_id, &task.id, None)).await {
                tracing::warn!(
                    task = task.id,
                    err = err.message,
                    "the Board could not start a task"
                );
                self.pause_queue(project_id, &err.message).await;
                return;
            }
        }
    }

    /// Picks a stopped task up again: its last CLI conversation, else (none, removed from
    /// Mosim, or it won't reopen) a new session.
    async fn resume_task(self: &Arc<Self>, project_id: &str, task: &Task) -> RpcResult<()> {
        let project = self.project(project_id)?.project();
        if let Some(last) = reusable(&project, task) {
            let params = SessionIdParams {
                project: project_id.to_owned(),
                id: last.id,
                by: None,
            };
            match Box::pin(self.session_resume(params)).await {
                Ok(_) => {
                    if let Ok(handle) = self.project(project_id) {
                        self.set_task(&handle, &task.id, TaskStatus::Building, Some("build"))
                            .await;
                    }
                    return Ok(());
                }
                Err(err) => tracing::info!(
                    task = task.id,
                    err = err.message,
                    "starting a new session for a stopped task"
                ),
            }
        }
        self.run_task(project_id, &task.id, None).await.map(|_| ())
    }

    /// Continue: a stopped or failed task goes on in its last session (else a new one).
    pub(crate) async fn task_resume(self: &Arc<Self>, params: TaskIdParams) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let (h, id) = (Arc::clone(&handle), params.id.clone());
        let task = blocking(move || Ok(releases::load_task(&h.project(), &id)?)).await?;
        if task
            .sessions
            .last()
            .is_some_and(|s| self.sessions.active(&params.project).contains(s))
        {
            return Err(rpc_error(
                RpcErrorCode::Invalid,
                "this task already has a session running",
            ));
        }
        self.resume_task(&params.project, &task).await?;
        Ok(Ack { ok: true })
    }

    pub(crate) async fn task_run(
        self: &Arc<Self>,
        params: TaskRunParams,
    ) -> RpcResult<SessionRecord> {
        self.run_task(&params.project, &params.id, params.job.as_deref())
            .await
    }

    /// Build: the release's Board runs its To do tasks (with Auto-run off, only what's next).
    pub(crate) async fn release_build(
        self: &Arc<Self>,
        params: ReleaseIdParams,
    ) -> RpcResult<QueueState> {
        self.start_building(&params.project, &params.id, None)
            .await?;
        // Auto-run off: Run starts what's next; nothing else starts when it finishes.
        let state = self.queues.state(&params.project);
        if state.running && !self.settings().auto_run {
            self.queues.set(&params.project, QueueState::default());
            self.publish_queue(&params.project).await;
        }
        Ok(self.queues.state(&params.project))
    }

    /// Build feature: all of one feature's tasks that can run start at once, the rest as the
    /// tasks they wait for are built.
    pub(crate) async fn release_feature_build(
        self: &Arc<Self>,
        params: FeatureIdParams,
    ) -> RpcResult<QueueState> {
        let feature = QueueFeature {
            release: params.release.clone(),
            id: params.feature.clone(),
        };
        self.start_building(&params.project, &params.release, Some(feature))
            .await?;
        Ok(self.queues.state(&params.project))
    }

    /// Moves a planned release to Building and runs the queue (over one feature, or all).
    async fn start_building(
        self: &Arc<Self>,
        project_id: &str,
        release_id: &str,
        feature: Option<QueueFeature>,
    ) -> RpcResult<()> {
        let handle = self.project(project_id)?;
        let project = handle.project();
        let id = release_id.to_owned();
        let only = feature.clone();
        blocking(move || {
            let release = releases::load_release(&project, &id)?;
            if release.tasks.is_empty() {
                return Err(rpc_error(
                    RpcErrorCode::Invalid,
                    "this release has no tasks yet; plan it first",
                ));
            }
            if let Some(f) = &only
                && !release.tasks.iter().any(|t| f.has(t))
            {
                return Err(rpc_error(
                    RpcErrorCode::Invalid,
                    "this feature has no tasks yet",
                ));
            }
            if matches!(
                release.status,
                ReleaseStatus::Planned | ReleaseStatus::Planning
            ) {
                edit::update_release(
                    &project,
                    &id,
                    &ReleasePatch {
                        status: Some(ReleaseStatus::Building),
                        ..ReleasePatch::default()
                    },
                )?;
            }
            Ok(())
        })
        .await?;
        self.close_accepted(project_id, |r| {
            r.section == "release" && r.job == "plan" && r.item.as_deref() == Some(release_id)
        });
        self.queues.hold(project_id, false);
        self.queues.set(
            project_id,
            QueueState {
                running: true,
                paused: None,
                feature,
            },
        );
        self.publish_queue(project_id).await;
        self.queue_step(project_id, true).await;
        Ok(())
    }

    /// Pause: running tasks finish; no new ones start.
    pub(crate) async fn release_pause(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<QueueState> {
        self.queues.hold(&params.project, true);
        self.queues.set(&params.project, QueueState::default());
        self.publish_queue(&params.project).await;
        Ok(QueueState::default())
    }

    /// Every job starts a fresh session: an older one still open on the same work ends first,
    /// so two agents never edit the same files at once.
    pub(super) async fn end_for_fresh(
        self: &Arc<Self>,
        project_id: &str,
        open: Option<SessionRecord>,
    ) {
        let Some(open) = open else { return };
        let stop = SessionIdParams {
            project: project_id.to_owned(),
            id: open.id,
            by: None,
        };
        if let Err(err) = self.session_stop(stop).await {
            tracing::warn!(err = err.message, "could not end the older session");
        }
    }

    /// Start vX: a fresh session turns the release's features into exit lines and tasks.
    pub(crate) async fn release_plan(
        self: &Arc<Self>,
        params: ReleaseIdParams,
    ) -> RpcResult<SessionRecord> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        let id = params.id.clone();
        let (release, before, notes) = blocking(move || {
            let roadmap = releases::load_roadmap(&project)?;
            let all = releases::load_releases(&project, &roadmap);
            let at = all
                .iter()
                .position(|r| r.id == id)
                .ok_or_else(|| rpc_error(RpcErrorCode::NotFound, format!("release {id}")))?;
            let release = all[at].clone();
            if matches!(
                release.status,
                ReleaseStatus::Shipped | ReleaseStatus::Building | ReleaseStatus::Shipping
            ) {
                return Err(rpc_error(
                    RpcErrorCode::Invalid,
                    format!("v{} is {}", release.version, release.status.as_str()),
                ));
            }
            let before = at.checked_sub(1).map(|i| all[i].clone());
            edit::update_release(
                &project,
                &id,
                &ReleasePatch {
                    status: Some(ReleaseStatus::Planning),
                    ..ReleasePatch::default()
                },
            )?;
            let notes = release
                .skin
                .as_deref()
                .and_then(|skin| mosim_engine::skins::get(&project, skin).ok())
                .map(|skin| skin.notes)
                .unwrap_or_default();
            Ok((release, before, notes))
        })
        .await?;
        self.releases_changed(&params.project).await;
        let spec = SessionSpec {
            request: BriefRequest {
                section: "release".into(),
                job: "plan".into(),
                task: prompts::task::release_plan_message(&release, before.as_ref(), &notes),
                ..BriefRequest::default()
            },
            title: Some(format!("Plan v{} · {}", release.version, release.name)),
            item: Some(release.id.clone()),
            ..SessionSpec::default()
        };
        let open = self.board_session(&params.project, &params.id);
        self.end_for_fresh(&params.project, open).await;
        self.start_session(&params.project, spec).await
    }

    /// Plan the game (or Update the plan): a fresh session writes the roadmap from the decided docs.
    pub(crate) async fn roadmap_plan(
        self: &Arc<Self>,
        params: RoadmapPlanParams,
    ) -> RpcResult<SessionRecord> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        let changed = if params.update {
            let p = project.clone();
            blocking(move || Ok(changed_docs(&p))).await?
        } else {
            Vec::new()
        };
        let spec = SessionSpec {
            request: BriefRequest {
                section: "game".into(),
                job: "roadmap".into(),
                task: prompts::task::roadmap_message(&changed),
                ..BriefRequest::default()
            },
            title: Some(if params.update {
                "Update the plan".to_owned()
            } else {
                "Plan the game".to_owned()
            }),
            item: Some("roadmap".into()),
            ..SessionSpec::default()
        };
        let open = active_session(self, &params.project, &handle.project(), "game", "roadmap");
        self.end_for_fresh(&params.project, open).await;
        self.start_session(&params.project, spec).await
    }

    /// Accept: the plan is the user's; its session ends.
    pub(crate) async fn roadmap_accept(
        self: &Arc<Self>,
        params: ProjectRef,
    ) -> RpcResult<releases::Roadmap> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        let roadmap = blocking(move || Ok(edit::accept_roadmap(&project)?)).await?;
        if let Some(open) =
            active_session(self, &params.project, &handle.project(), "game", "roadmap")
        {
            let stop = SessionIdParams {
                project: params.project.clone(),
                id: open.id,
                by: None,
            };
            if let Err(err) = self.session_stop(stop).await {
                tracing::warn!(err = err.message, "could not end the plan session");
            }
        }
        self.close_accepted(&params.project, |r| {
            r.section == "game" && r.job == "roadmap"
        });
        self.releases_changed(&params.project).await;
        Ok(roadmap)
    }

    /// A comment on a task resumes its last session with the comment.
    /// The user fixed a task's blockers: they are cleared and its session goes on.
    pub(crate) async fn task_unblock(
        self: &Arc<Self>,
        params: TaskUnblockParams,
    ) -> RpcResult<Task> {
        let handle = self.project(&params.project)?;
        let (h, id) = (Arc::clone(&handle), params.id.clone());
        let before = blocking(move || Ok(releases::load_task(&h.project(), &id)?)).await?;
        let (h, id) = (Arc::clone(&handle), params.id.clone());
        let task = blocking(move || Ok(edit::unblock(&h.project(), &id)?)).await?;
        self.publish_parts(&handle, &["releases"]).await;
        if task.status == TaskStatus::Building && !before.blocked.is_empty() {
            let blockers: Vec<String> = before.blocked.iter().map(|b| b.text.clone()).collect();
            let note = params.note.as_deref().unwrap_or_default();
            let text = prompts::task_reply::unblocked(&blockers, note);
            let params = TaskIdParams {
                project: params.project,
                id: params.id,
            };
            let daemon = Arc::clone(self);
            tokio::spawn(async move { daemon.resume_task_with(&params, text).await });
        }
        Ok(task)
    }

    pub(crate) async fn resume_task_with_comment(
        self: &Arc<Self>,
        params: &TaskIdParams,
        text: &str,
    ) {
        self.resume_task_with(params, prompts::task_reply::task_comment(text))
            .await;
    }

    /// Types `text` into the task's newest reusable session, which goes on (Review, blocked or
    /// stopped go back to Building); with none, or one that won't reopen, a new session is told it.
    async fn resume_task_with(self: &Arc<Self>, params: &TaskIdParams, text: String) {
        let Ok(handle) = self.project(&params.project) else {
            return;
        };
        let Ok(task) = releases::load_task(&handle.project(), &params.id) else {
            return;
        };
        if !matches!(task.status, TaskStatus::Building | TaskStatus::Review) {
            return;
        }
        // No conversation to go on (none started, or all removed from Mosim): a new session.
        let Some(record) = reusable(&handle.project(), &task) else {
            self.run_task_or_warn(&params.project, &task.id, &text)
                .await;
            return;
        };
        if record.status == SessionStatus::Checking {
            return;
        }
        let last = &record.id;
        if task.status == TaskStatus::Review
            || matches!(task.step.as_deref(), Some("blocked" | "stopped" | "failed"))
        {
            self.set_task(&handle, &task.id, TaskStatus::Building, Some("build"))
                .await;
        }
        let reply = crate::api::SessionReplyParams {
            project: params.project.clone(),
            id: last.clone(),
            text: text.clone(),
            mentions: Vec::new(),
            context: None,
        };
        if let Err(err) = self.session_reply(reply).await {
            tracing::warn!(err = err.message, "comment could not resume the session");
            self.run_task_or_warn(&params.project, &task.id, &text)
                .await;
        }
    }

    /// A new session for the task, told `text` (the comment or fix it would have resumed with).
    async fn run_task_or_warn(self: &Arc<Self>, project_id: &str, id: &str, text: &str) {
        if let Err(err) = Box::pin(self.run_task_with(project_id, id, None, Some(text))).await {
            tracing::warn!(
                task = id,
                err = err.message,
                "the task could not start again"
            );
        }
    }
}

/// The open (running, checking or waiting) session of `section.job`, newest first. A removed
/// one never counts: the user deleted it, so the next start makes a new session.
pub(super) fn active_session(
    daemon: &Daemon,
    project_id: &str,
    project: &Project,
    section: &str,
    job: &str,
) -> Option<SessionRecord> {
    let active = daemon.sessions.active(project_id);
    let mut open: Vec<SessionRecord> = sessions::shown(project)
        .into_iter()
        .filter(|r| r.section == section && r.job == job)
        .filter(|r| active.contains(&r.id) || r.status == SessionStatus::Waiting)
        .collect();
    open.sort_by(|a, b| b.started.total_cmp(&a.started));
    open.into_iter().next()
}

/// Decided docs (and `decisions.md`) changed since the plan was accepted.
fn changed_docs(project: &Project) -> Vec<String> {
    let Some(accepted) = releases::load_roadmap(project)
        .ok()
        .and_then(|r| r.accepted)
    else {
        return Vec::new();
    };
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let since = std::time::UNIX_EPOCH + std::time::Duration::from_millis(accepted as u64);
    mosim_engine::docs::list(project)
        .unwrap_or_default()
        .into_iter()
        .filter(|d| d.status == "decided" || d.id == "decisions")
        .filter(|d| {
            project
                .resolve(&d.path)
                .ok()
                .and_then(|p| std::fs::metadata(p).ok())
                .and_then(|m| m.modified().ok())
                .is_some_and(|m| m > since)
        })
        .map(|d| format!("`{}`", d.path))
        .collect()
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next()
        .map(|f| f.to_uppercase().collect::<String>() + c.as_str())
        .unwrap_or_default()
        .replace('-', " ")
}

/// The task a session spends for: its own, the one another tab made something for, or the
/// task of the session that started it (`mosim art start` from an art item's session).
fn spend_task(project: &Project, record: &SessionRecord) -> Option<String> {
    record
        .task
        .clone()
        .or_else(|| record.for_task.clone())
        .or_else(|| {
            let parent = sessions::load(project, record.spawned_by.as_deref()?).ok()?;
            parent.task.or(parent.for_task)
        })
}

/// Writes a task's spend and sessions from the session records. `sessions` lists only its own
/// (the Board resumes the last one); the spend also counts what other tabs made for it.
fn sync_task_spend(project: &Project, task: &str) {
    let mut records = sessions::cost::task_records(&sessions::list(project), task);
    records.sort_by(|a, b| a.started.total_cmp(&b.started));
    let cost: f64 = records.iter().map(|r| r.cost).sum();
    let ids: Vec<String> = records
        .into_iter()
        .filter(|r| r.task.as_deref() == Some(task))
        .map(|r| r.id)
        .collect();
    if let Err(err) = edit::set_spend(project, task, cost, &ids) {
        tracing::warn!(%err, task, "could not record task spend");
    }
}

/// The session's last agent text (a build's final note).
pub(crate) fn last_text(project: &Project, id: &str) -> String {
    if let Some(text) = sessions::load(project, id).ok().and_then(|r| r.last_text) {
        return text;
    }
    let Ok(view) = mosim_engine::sessions::transcript::view(project, id) else {
        return String::new();
    };
    view.entries
        .iter()
        .rev()
        .find_map(|e| match e {
            mosim_engine::sessions::transcript::Entry::Text { text, .. } => Some(text.clone()),
            _ => None,
        })
        .map(|t| t.trim().to_owned())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(id: &str, touches: &[&str], after: &[&str], status: TaskStatus) -> Task {
        let mut t = releases::parse_task(id, "v0-1", "", String::new());
        t.touches = touches.iter().map(|s| (*s).to_owned()).collect();
        t.after = after.iter().map(|s| (*s).to_owned()).collect();
        t.status = status;
        t
    }

    #[test]
    fn picks_ready_tasks_that_dont_overlap() {
        let all = vec![
            task("save", &["ui:a"], &[], TaskStatus::Building),
            task("calendar", &["ui:a"], &[], TaskStatus::Todo),
            task("streaks", &["ui:b"], &["calendar"], TaskStatus::Todo),
            task("push", &["ui:c"], &[], TaskStatus::Todo),
            task("loose", &[], &[], TaskStatus::Todo),
        ];
        let running = vec![&all[0]];
        let todo: Vec<&Task> = all[1..].iter().collect();
        let ids = |v: Vec<&Task>| v.into_iter().map(|t| t.id.clone()).collect::<Vec<_>>();
        // calendar overlaps what runs, streaks waits for calendar, loose has no touches.
        assert_eq!(ids(pick(&todo, &all, &running, 3)), ["push"]);
        // One at a time, nothing running: the first ready task, touches or not.
        assert_eq!(ids(pick(&todo, &all, &[], 1)), ["calendar"]);
        // Two free, nothing running: calendar, then push (streaks waits; loose would overlap).
        assert_eq!(ids(pick(&todo, &all, &[], 2)), ["calendar", "push"]);
    }

    #[test]
    fn stalled_tasks_are_building_with_no_one_on_them() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let mut save = task("save", &[], &[], TaskStatus::Building);
        // Interrupted or the app restarted: no live session.
        assert!(stalled(&project, &save, &[]));
        save.sessions = vec!["s1".into()];
        assert!(stalled(&project, &save, &[]));
        // Its session runs or it waits for the user: leave it be.
        assert!(!stalled(&project, &save, &["s1".into()]));
        let mut waiting = sessions::SessionRecord {
            id: "s1".into(),
            status: SessionStatus::Waiting,
            cli_session: Some("c1".into()),
            ..sessions::SessionRecord::default()
        };
        sessions::save(&project, &waiting).unwrap();
        assert!(!stalled(&project, &save, &[]));
        // Stopped by the user, its CLI reopened idle (`waiting`): nothing was asked.
        save.step = Some("stopped".into());
        assert!(stalled(&project, &save, &[]));
        waiting.status = SessionStatus::Stopped;
        sessions::save(&project, &waiting).unwrap();
        // Only a session that's still in Mosim, with a CLI conversation, is reused.
        assert!(reusable(&project, &save).is_some());
        waiting.removed = true;
        sessions::save(&project, &waiting).unwrap();
        assert!(reusable(&project, &save).is_none());
        waiting.removed = false;
        waiting.cli_session = None;
        sessions::save(&project, &waiting).unwrap();
        assert!(reusable(&project, &save).is_none());
        save.needs_you = true;
        assert!(!stalled(&project, &save, &[]));
        save.needs_you = false;
        assert!(!stalled(
            &project,
            &task("next", &[], &[], TaskStatus::Todo),
            &[]
        ));
    }
}
