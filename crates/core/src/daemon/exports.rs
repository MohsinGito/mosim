//! Studio exports (plan `studio-video`, Phase 5). The editor renders each export with the
//! machine's video chip and sends the encoded chunks here as binary (`POST /studio-export/…`);
//! this holds the job queue, spools the chunks, muxes a fast-start MP4, measures the mix's
//! loudness, and runs the destination's checks on the finished file. Jobs live here, not in the
//! editor, so closing the editor doesn't lose them; progress goes out as the `studioExports` part.

use super::handlers::unix_ms;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use mosim_engine::studio::export::{
    self, ExportJob, ExportPlan, ExportRequest, ExportState, ExportTrack,
};
use mosim_media::{Chunk, Mp4Writer};
use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::handlers::blocking;
use super::{Daemon, RpcResult};
use crate::api::Ack;

/// A job that hasn't heard from its editor this long has stopped (the app closed or reloaded).
const STALE: Duration = Duration::from_secs(90);
/// Progress goes out at most this often per job.
const PUBLISH_EVERY: Duration = Duration::from_millis(250);

/// Start exporting an edit to these destinations.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct StudioExportStartParams {
    pub project: String,
    /// The edit.
    pub id: String,
    pub outputs: Vec<ExportRequest>,
    /// A quick editor's save of the video it opened (this Studio file): over it, or with
    /// `saveAs`, as a new file beside it.
    #[serde(default)]
    pub save: Option<String>,
    #[serde(default, rename = "saveAs")]
    pub save_as: Option<String>,
    /// An agent asks (`mosim video export`): Mosim's window picks the jobs up and renders them.
    #[serde(default)]
    pub agent: Option<bool>,
}

/// What an edit would give each destination, with any sizes and fits picked so far.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StudioExportPlanParams {
    pub project: String,
    /// The edit.
    pub id: String,
    #[serde(default)]
    pub outputs: Vec<ExportRequest>,
}

/// The encoder tracks of a starting export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StudioExportTracksParams {
    pub project: String,
    pub job: String,
    pub tracks: Vec<ExportTrack>,
}

/// One export job.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StudioExportJobParams {
    pub project: String,
    pub job: String,
}

/// Stop an export; with `error`, it failed (and says why).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct StudioExportCancelParams {
    pub project: String,
    pub job: String,
    pub error: Option<String>,
}

/// A mix's loudness, as measured here.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LoudnessView {
    /// LUFS; `null` for silence.
    pub integrated: Option<f64>,
    /// dBTP.
    pub true_peak: f64,
}

struct Live {
    project: PathBuf,
    job: ExportJob,
    writer: Option<Mp4Writer>,
    seen: Instant,
    published: Instant,
}

fn live() -> &'static Mutex<HashMap<String, Live>> {
    static L: OnceLock<Mutex<HashMap<String, Live>>> = OnceLock::new();
    L.get_or_init(Default::default)
}

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    super::rpc_error(crate::api::RpcErrorCode::Invalid, msg)
}

fn spool(file: &Path) -> PathBuf {
    let mut s = file.as_os_str().to_owned();
    s.push(".spool");
    PathBuf::from(s)
}

fn part(file: &Path) -> PathBuf {
    let mut s = file.as_os_str().to_owned();
    s.push(".part");
    PathBuf::from(s)
}

/// Exports for the Studio part: running and failed ones here, then finished ones on disk. Jobs
/// whose editor went quiet are marked stopped.
#[must_use]
pub fn list(project: &Project) -> Vec<ExportJob> {
    let mut out: Vec<ExportJob> = {
        let mut all = live().lock().expect("exports lock");
        let now = Instant::now();
        all.values_mut()
            .filter(|l| l.project == project.root())
            .map(|l| {
                let running = matches!(l.job.state, ExportState::Waiting | ExportState::Rendering);
                if running && now.duration_since(l.seen) > STALE {
                    l.writer = None;
                    l.job.state = ExportState::Failed;
                    l.job.error = Some("The export stopped: Mosim was closed or reloaded.".into());
                    if let Ok(file) = export::job_file(project, &l.job) {
                        let _ = std::fs::remove_file(spool(&file));
                    }
                }
                l.job.clone()
            })
            .collect()
    };
    out.sort_by(|a, b| a.created.total_cmp(&b.created).then(a.id.cmp(&b.id)));
    let ids: Vec<String> = out.iter().map(|j| j.id.clone()).collect();
    out.extend(
        export::records(project)
            .into_iter()
            .filter(|j| !ids.contains(&j.id)),
    );
    out
}

fn key(project: &str, job: &str) -> String {
    format!("{project}\u{0}{job}")
}

/// Runs `f` on a live job (refreshing its last-seen time).
fn with_job<T>(
    project: &str,
    job: &str,
    f: impl FnOnce(&mut Live) -> RpcResult<T>,
) -> RpcResult<T> {
    let mut all = live().lock().expect("exports lock");
    let l = all
        .get_mut(&key(project, job))
        .ok_or_else(|| invalid("That export isn't running."))?;
    l.seen = Instant::now();
    f(l)
}

impl Daemon {
    async fn publish_exports(self: &Arc<Self>, project: &str) {
        if let Ok(handle) = self.project(project) {
            self.publish_parts(&handle, &["studioExports"]).await;
        }
    }

    /// Every destination and what the edit would give each.
    pub(crate) async fn studio_export_plan(
        self: &Arc<Self>,
        params: StudioExportPlanParams,
    ) -> RpcResult<ExportPlan> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            Ok(export::plan(
                &handle.project(),
                &params.id,
                &params.outputs,
            )?)
        })
        .await
    }

    /// Queues one export per destination. The editor then renders them one by one.
    pub(crate) async fn studio_export_start(
        self: &Arc<Self>,
        params: StudioExportStartParams,
    ) -> RpcResult<Vec<ExportJob>> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        let agent = params.agent.filter(|a| *a);
        let jobs = blocking(move || {
            let save = params
                .save
                .as_deref()
                .map(|from| export::save_target(&project, from, params.save_as.as_deref()))
                .transpose()?;
            Ok(export::jobs(
                &project,
                &params.id,
                &params.outputs,
                save.as_ref(),
                unix_ms(),
            )?
            .into_iter()
            .map(|j| ExportJob { agent, ..j })
            .collect::<Vec<_>>())
        })
        .await?;
        {
            let mut all = live().lock().expect("exports lock");
            let now = Instant::now();
            for j in &jobs {
                all.insert(
                    key(&handle.id, &j.id),
                    Live {
                        project: handle.project().root().to_path_buf(),
                        job: j.clone(),
                        writer: None,
                        seen: now,
                        published: now,
                    },
                );
            }
        }
        self.publish_exports(&handle.id).await;
        Ok(jobs)
    }

    /// Every export of the project: running, failed and finished.
    pub(crate) async fn studio_exports(
        self: &Arc<Self>,
        params: crate::api::ProjectRef,
    ) -> RpcResult<Vec<ExportJob>> {
        let handle = self.project(&params.project)?;
        blocking(move || Ok(list(&handle.project()))).await
    }

    /// The export's encoders are ready: start its file.
    pub(crate) async fn studio_export_tracks(
        self: &Arc<Self>,
        params: StudioExportTracksParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        let id = handle.id.clone();
        blocking(move || {
            with_job(&id, &params.job, |l| {
                if l.writer.is_some() {
                    return Err(invalid("That export has started already."));
                }
                let file = export::job_file(&project, &l.job)?;
                let configs: Vec<_> = params.tracks.iter().map(ExportTrack::config).collect();
                let w = Mp4Writer::create(&spool(&file), &configs)
                    .map_err(|e| invalid(format!("The export can't start: {e}")))?;
                l.writer = Some(w);
                l.job.state = ExportState::Rendering;
                Ok(())
            })
        })
        .await?;
        self.publish_exports(&handle.id).await;
        Ok(Ack { ok: true })
    }

    /// Encoded chunks from the editor: `[u32 LE length][chunk frame]…`. `done` = progress 0..1.
    pub(crate) async fn studio_export_chunks(
        self: &Arc<Self>,
        project: &str,
        job: &str,
        body: Vec<u8>,
        done: f64,
    ) -> RpcResult<()> {
        let handle = self.project(project)?;
        let id = handle.id.clone();
        let job = job.to_owned();
        let publish = blocking(move || {
            with_job(&id, &job, |l| {
                let w = l
                    .writer
                    .as_mut()
                    .ok_or_else(|| invalid("That export hasn't started."))?;
                let mut at = 0usize;
                while at + 4 <= body.len() {
                    let n = u32::from_le_bytes([body[at], body[at + 1], body[at + 2], body[at + 3]])
                        as usize;
                    let end = at + 4 + n;
                    if end > body.len() {
                        return Err(invalid("A chunk was cut off."));
                    }
                    let chunk =
                        Chunk::parse(&body[at + 4..end]).map_err(|e| invalid(e.to_string()))?;
                    w.push(&chunk)
                        .map_err(|e| invalid(format!("The export couldn't be written: {e}")))?;
                    at = end;
                }
                l.job.progress = done.clamp(0.0, 1.0);
                l.job.bytes = w.bytes();
                let now = Instant::now();
                let due = now.duration_since(l.published) >= PUBLISH_EVERY;
                if due {
                    l.published = now;
                }
                Ok(due)
            })
        })
        .await?;
        if publish {
            self.publish_exports(project).await;
        }
        Ok(())
    }

    /// Keeps the measured loudness of the export's mix on the job.
    pub(crate) fn studio_export_loudness(
        self: &Arc<Self>,
        project: &str,
        job: &str,
        l: mosim_media::Loudness,
    ) -> RpcResult<LoudnessView> {
        let handle = self.project(project)?;
        with_job(&handle.id, job, |live| {
            live.job.loudness = l.integrated;
            Ok(())
        })?;
        Ok(LoudnessView {
            integrated: l.integrated,
            true_peak: l.true_peak,
        })
    }

    /// Every chunk is in: write the file, check it, and keep its record.
    pub(crate) async fn studio_export_finish(
        self: &Arc<Self>,
        params: StudioExportJobParams,
    ) -> RpcResult<ExportJob> {
        let handle = self.project(&params.project)?;
        let id = handle.id.clone();
        let (writer, job) = with_job(&id, &params.job, |l| {
            let w = l
                .writer
                .take()
                .ok_or_else(|| invalid("That export hasn't started."))?;
            l.job.state = ExportState::Saving;
            l.job.progress = 1.0;
            Ok((w, l.job.clone()))
        })?;
        self.publish_exports(&id).await;
        let project = handle.project();
        let saved = {
            let job = job.clone();
            blocking(move || {
                let file = export::job_file(&project, &job)?;
                let tmp = part(&file);
                let out = std::fs::File::create(&tmp)
                    .map_err(|e| invalid(format!("The export couldn't be saved: {e}")))?;
                let result = writer
                    .finish(out)
                    .map_err(|e| invalid(format!("The export couldn't be saved: {e}")))
                    .and_then(|_| {
                        std::fs::rename(&tmp, &file)
                            .map_err(|e| invalid(format!("The export couldn't be saved: {e}")))
                    });
                if let Err(e) = result {
                    let _ = std::fs::remove_file(&tmp);
                    return Err(e);
                }
                let (checks, bytes) = export::check_file(&job, &file)?;
                let mut done = job;
                done.state = ExportState::Done;
                done.checks = checks;
                done.bytes = bytes;
                done.finished = Some(unix_ms());
                match &done.save {
                    // A save goes into Studio as a file of its own; no export record.
                    Some(s) => export::place_save(&project, &file, s)?,
                    None => export::save_record(&project, &done)?,
                }
                Ok(done)
            })
            .await
        };
        let out = {
            let mut all = live().lock().expect("exports lock");
            let k = key(&id, &params.job);
            match saved {
                Ok(done) => {
                    all.remove(&k);
                    Ok(done)
                }
                Err(e) => {
                    if let Some(l) = all.get_mut(&k) {
                        l.job.state = ExportState::Failed;
                        l.job.error = Some(e.message.clone());
                    }
                    Err(e)
                }
            }
        };
        self.publish_exports(&id).await;
        // A finished export is a new file in Studio (its Files show exports).
        if out.is_ok() {
            self.publish_parts(&handle, &["studio"]).await;
        }
        out
    }

    /// Stops an export (cancelled, or failed with a reason) and drops what it wrote.
    pub(crate) async fn studio_export_cancel(
        self: &Arc<Self>,
        params: StudioExportCancelParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let project = handle.project();
        {
            let mut all = live().lock().expect("exports lock");
            let k = key(&handle.id, &params.job);
            if let Some(l) = all.get_mut(&k) {
                l.writer = None;
                if let Ok(file) = export::job_file(&project, &l.job) {
                    let _ = std::fs::remove_file(spool(&file));
                }
                match params.error {
                    Some(e) => {
                        l.job.state = ExportState::Failed;
                        l.job.error = Some(e);
                    }
                    None => {
                        all.remove(&k);
                    }
                }
            }
        }
        self.publish_exports(&handle.id).await;
        Ok(Ack { ok: true })
    }

    /// Forgets a failed export, or deletes a finished one's file.
    pub(crate) async fn studio_export_remove(
        self: &Arc<Self>,
        params: StudioExportJobParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let gone = live()
            .lock()
            .expect("exports lock")
            .remove(&key(&handle.id, &params.job));
        if gone.is_none() {
            let project = handle.project();
            blocking(move || {
                let job = export::records(&project)
                    .into_iter()
                    .find(|j| j.id == params.job)
                    .ok_or_else(|| invalid("That export is gone."))?;
                Ok(export::delete(&project, &job)?)
            })
            .await?;
        }
        self.publish_exports(&handle.id).await;
        self.publish_parts(&handle, &["studio"]).await;
        Ok(Ack { ok: true })
    }
}
