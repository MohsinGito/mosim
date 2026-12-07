//! Exports of a video edit (plan `studio-video`, Phase 5): what each destination gets (size,
//! frame rate, length, quality), the export records kept beside the files, and the destination's
//! checks on the finished file.
//!
//! The editor renders and encodes (the machine's video chip, through `WebCodecs`); the core
//! muxes what it sends into `.mosim/studio/edits/<id>/exports/<name>.mp4` and writes
//! `<name>.export.json` (the job, with its checks) next to it.

use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::destinations::{self, Destination, ExportCheck, Facts};
use super::edit::{self, EditDoc};
use crate::error::{Error, Result};
use crate::util::slug;

const EXPORTS: &str = "exports";
const RECORD: &str = ".export.json";

/// How a picture of another shape fills the frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ExportFit {
    /// Fill the frame, keeping the game's hero in view (from the recording's `focus.bin`).
    #[default]
    Fill,
    /// The whole picture, with bars.
    Whole,
}

/// What one destination gets from an edit.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExportOutput {
    pub destination: String,
    /// The destination's name.
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    /// Exported length (µs): the edit's, cut to the destination's longest.
    #[ts(type = "number")]
    pub length_us: i64,
    /// The edit is longer than the destination takes, so the end is cut.
    pub trimmed: bool,
    pub video_bitrate: u32,
    pub audio_bitrate: u32,
    pub sample_rate: u32,
    /// LUFS the mix is evened to; `None` = as mixed.
    pub loudness: Option<f64>,
    pub fit: ExportFit,
    /// The destination's rules on what this export will be (before it's made).
    pub checks: Vec<ExportCheck>,
}

/// Every destination and what the edit would give each.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExportPlan {
    pub destinations: Vec<Destination>,
    /// One per destination, same order.
    pub outputs: Vec<ExportOutput>,
}

/// One export the user asks for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct ExportRequest {
    pub destination: String,
    /// One of the destination's sizes (default: the one matching the edit's shape).
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fit: Option<ExportFit>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ExportState {
    Waiting,
    Rendering,
    /// Writing the file and checking it.
    Saving,
    Done,
    Failed,
    Cancelled,
}

/// One export, while it runs and after.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExportJob {
    pub id: String,
    /// The edit's id and name.
    pub edit: String,
    pub edit_name: String,
    pub output: ExportOutput,
    pub state: ExportState,
    /// 0..1 while rendering.
    pub progress: f64,
    /// Project-relative path of the file.
    pub path: String,
    #[ts(type = "number")]
    pub bytes: u64,
    pub error: Option<String>,
    /// The destination's rules on the finished file.
    pub checks: Vec<ExportCheck>,
    /// The mix's loudness before evening it (LUFS), when measured.
    pub loudness: Option<f64>,
    pub created: f64,
    pub finished: Option<f64>,
    /// A quick editor's Save or Save as: the finished file goes into Studio here, not into the
    /// edit's exports (and keeps no export record).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub save: Option<ExportSave>,
    /// An agent asked for it (`mosim video export`): Mosim's window renders it on its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub agent: Option<bool>,
}

/// Where a quick editor's Save or Save as puts its video.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExportSave {
    /// The Studio file it becomes (project-relative).
    pub path: String,
    /// The file it replaces, when that had another name (a `.webm` saved as `.mp4`).
    pub replaces: Option<String>,
}

/// Where saving the video opened from `from` goes: over it (Save, as an `.mp4`), or with `name`,
/// a new file beside it (Save as, a free name).
pub fn save_target(project: &Project, from: &str, name: Option<&str>) -> Result<ExportSave> {
    let file = super::studio_file(project, from)?;
    let dir = file
        .parent()
        .ok_or_else(|| bad(format!("{from} has no folder")))?;
    let target = match name {
        None => {
            let mp4 = file.with_extension("mp4");
            if mp4 == file || !mp4.exists() {
                mp4
            } else {
                let stem = file.file_stem().unwrap_or_default().to_string_lossy();
                super::free_name(dir, &stem, "mp4")
            }
        }
        Some(n) => {
            let base = slug(n);
            if base.is_empty() {
                return Err(bad("Give the new video a name."));
            }
            super::free_name(dir, &base, "mp4")
        }
    };
    let path = project.relative(&target).unwrap_or_default();
    let replaces = (name.is_none() && path != from).then(|| from.to_owned());
    Ok(ExportSave { path, replaces })
}

/// Moves a finished save into Studio (over the file it replaces, or as a new file).
pub fn place_save(project: &Project, file: &Path, save: &ExportSave) -> Result<()> {
    let target = project.root().join(&save.path);
    if save.path.split('/').any(|p| p == ".." || p.is_empty())
        || !target.starts_with(super::studio_dir(project))
    {
        return Err(bad("not a Studio path"));
    }
    std::fs::rename(file, &target).map_err(io)?;
    if let Some(old) = save.replaces.as_deref().filter(|o| *o != save.path)
        && let Ok(f) = super::studio_file(project, old)
    {
        let _ = std::fs::remove_file(f);
    }
    Ok(())
}

/// One encoder track the editor sends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExportTrack {
    /// `video` or `audio`.
    pub kind: String,
    pub codec: String,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub sample_rate: u32,
    #[serde(default)]
    pub channels: u16,
    /// The encoder's `decoderConfig.description`.
    #[serde(default)]
    pub description: Vec<u8>,
}

impl ExportTrack {
    #[must_use]
    pub fn config(&self) -> mosim_media::TrackConfig {
        mosim_media::TrackConfig {
            kind: if self.kind == "video" {
                mosim_media::TrackKind::Video
            } else {
                mosim_media::TrackKind::Audio
            },
            codec: self.codec.clone(),
            width: self.width,
            height: self.height,
            sample_rate: self.sample_rate,
            channels: self.channels,
            description: self.description.clone(),
        }
    }
}

#[allow(clippy::needless_pass_by_value)]
fn io(e: std::io::Error) -> Error {
    bad(format!("couldn't write the export: {e}"))
}

fn bad(msg: impl Into<String>) -> Error {
    Error::Invalid(msg.into())
}

/// What `d` gets from `doc`.
#[must_use]
pub fn output(d: &Destination, doc: &EditDoc, req: Option<&ExportRequest>) -> ExportOutput {
    let s = doc.settings;
    let [w, h] = match req.and_then(|r| Some([r.width?, r.height?])) {
        Some([w, h]) if d.takes(w, h) && w >= 16 && h >= 16 => [w, h],
        _ => d.size_for(s.width, s.height),
    };
    // Video encoders want even sizes.
    let (w, h) = ((w / 2) * 2, (h / 2) * 2);
    let fps = d.fps_for(s.fps);
    let full = doc.duration();
    let length_us = d.max_us.map_or(full, |m| full.min(m));
    let sample_rate = if d.sample_rates.is_empty() || d.sample_rates.contains(&48_000) {
        48_000
    } else {
        d.sample_rates[0]
    };
    let checks = destinations::check(
        d,
        &Facts {
            width: w,
            height: h,
            fps,
            duration_us: length_us,
            sound: Some((sample_rate, 2)),
            bytes: None,
        },
    );
    ExportOutput {
        destination: d.id.clone(),
        name: d.name.clone(),
        width: w,
        height: h,
        fps,
        length_us,
        trimmed: length_us < full,
        video_bitrate: d.bitrate(w, h, fps),
        audio_bitrate: d.audio_bitrate,
        sample_rate,
        loudness: d.loudness,
        fit: req.and_then(|r| r.fit).unwrap_or_default(),
        checks,
    }
}

/// Every destination and what this edit would give it (with the size and fit asked for, when a
/// request names the destination).
pub fn plan(project: &Project, id: &str, requests: &[ExportRequest]) -> Result<ExportPlan> {
    let doc = edit::load(&edit::edit_file(project, id)?, id)?;
    let destinations = destinations::all();
    let outputs = destinations
        .iter()
        .map(|d| output(d, &doc, requests.iter().find(|r| r.destination == d.id)))
        .collect();
    Ok(ExportPlan {
        destinations,
        outputs,
    })
}

fn exports_dir(project: &Project, id: &str) -> Result<PathBuf> {
    let file = edit::edit_file(project, id)?;
    Ok(file.parent().map(|p| p.join(EXPORTS)).unwrap_or_default())
}

/// New export jobs for an edit (not started), each with a free file name.
pub fn jobs(
    project: &Project,
    id: &str,
    requests: &[ExportRequest],
    save: Option<&ExportSave>,
    now: f64,
) -> Result<Vec<ExportJob>> {
    let doc = edit::load(&edit::edit_file(project, id)?, id)?;
    if doc.duration() <= 0 {
        return Err(bad("The edit is empty: add a clip first."));
    }
    if requests.is_empty() {
        return Err(bad("Pick where the video is going."));
    }
    if save.is_some() && requests.len() != 1 {
        return Err(bad("A save makes one video."));
    }
    let dir = exports_dir(project, id)?;
    std::fs::create_dir_all(&dir).map_err(io)?;
    let base = match slug(&doc.name) {
        s if s.is_empty() => id.to_owned(),
        s => s,
    };
    let mut taken: Vec<PathBuf> = Vec::new();
    let mut out = Vec::new();
    for (i, r) in requests.iter().enumerate() {
        let d = destinations::get(&r.destination)
            .ok_or_else(|| bad(format!("{} isn't a place Mosim exports to", r.destination)))?;
        let o = output(&d, &doc, Some(r));
        let stem = format!("{base}-{}", d.id);
        let mut file = dir.join(format!("{stem}.mp4"));
        let mut n = 2;
        while file.exists() || taken.contains(&file) {
            file = dir.join(format!("{stem}-{n}.mp4"));
            n += 1;
        }
        taken.push(file.clone());
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let stamp = now as u64;
        out.push(ExportJob {
            id: format!("x{stamp}-{i}"),
            edit: id.to_owned(),
            edit_name: doc.name.clone(),
            output: o,
            state: ExportState::Waiting,
            progress: 0.0,
            path: project.relative(&file).unwrap_or_default(),
            bytes: 0,
            error: None,
            checks: Vec::new(),
            loudness: None,
            created: now,
            finished: None,
            save: save.cloned(),
            agent: None,
        });
    }
    Ok(out)
}

/// The file a job writes, checked to be an export path inside the project.
pub fn job_file(project: &Project, job: &ExportJob) -> Result<PathBuf> {
    let file = project.root().join(&job.path);
    let dir = exports_dir(project, &job.edit)?;
    if job.path.split('/').any(|p| p == ".." || p.is_empty()) || !file.starts_with(&dir) {
        return Err(bad("not an export path"));
    }
    Ok(file)
}

/// Drops a deleted export's record, so it isn't listed as an export anymore.
pub(crate) fn forget_record(file: &Path) {
    let _ = std::fs::remove_file(record_path(file));
}

fn record_path(file: &Path) -> PathBuf {
    let mut s = file.with_extension("").into_os_string();
    s.push(RECORD);
    PathBuf::from(s)
}

/// The destination's checks on a finished file, and its size.
pub fn check_file(job: &ExportJob, file: &Path) -> Result<(Vec<ExportCheck>, u64)> {
    let bytes = std::fs::metadata(file).map_err(io)?.len();
    let probe = mosim_media::probe(std::io::BufReader::new(
        std::fs::File::open(file).map_err(io)?,
    ))
    .map_err(|e| bad(format!("the exported file can't be read back: {e}")))?;
    let index = mosim_media::index(std::io::BufReader::new(
        std::fs::File::open(file).map_err(io)?,
    ))
    .map_err(|e| bad(format!("the exported file can't be read back: {e}")))?;
    let sound = index
        .tracks
        .iter()
        .find(|t| t.kind == Some(mosim_media::IndexKind::Audio))
        .map(|t| (t.sample_rate, t.channels));
    let d =
        destinations::get(&job.output.destination).ok_or_else(|| bad("the destination is gone"))?;
    let facts = Facts {
        width: probe.width,
        height: probe.height,
        fps: probe.fps,
        duration_us: probe.duration_us,
        sound,
        bytes: Some(bytes),
    };
    Ok((destinations::check(&d, &facts), bytes))
}

/// Saves a finished (or failed) job beside its file.
pub fn save_record(project: &Project, job: &ExportJob) -> Result<()> {
    let file = job_file(project, job)?;
    fsutil::write_json(&record_path(&file), job)?;
    Ok(())
}

/// Finished exports of every edit, newest first (records whose file is gone are left out).
#[must_use]
pub fn records(project: &Project) -> Vec<ExportJob> {
    let mut out: Vec<ExportJob> = std::fs::read_dir(edit::edits_dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .flat_map(|e| {
            std::fs::read_dir(e.path().join(EXPORTS))
                .into_iter()
                .flatten()
                .flatten()
        })
        .filter(|e| e.file_name().to_string_lossy().ends_with(RECORD))
        .filter_map(|e| fsutil::read_json::<ExportJob>(&e.path()).ok())
        .filter(|j| project.root().join(&j.path).is_file())
        .collect();
    out.sort_by(|a, b| b.created.total_cmp(&a.created));
    out
}

/// Deletes an export's file and record.
pub fn delete(project: &Project, job: &ExportJob) -> Result<()> {
    let file = job_file(project, job)?;
    let _ = std::fs::remove_file(record_path(&file));
    match std::fs::remove_file(&file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(io(e)),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::studio::edit::{ClipSource, EditClip, EditOp};

    fn project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let p = mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
            .unwrap();
        (dir, p)
    }

    fn color_edit(p: &Project, secs: i64) -> String {
        let s = edit::create(p, "Launch trailer", &[], None).unwrap();
        let clip = EditClip {
            id: "c1".into(),
            source: ClipSource::Color {
                color: "#ff0000".into(),
            },
            out: secs * 1_000_000,
            ..EditClip::default()
        };
        edit::apply_ops(
            p,
            &s.id,
            &[EditOp::Insert {
                track: "v1".into(),
                clip,
                ripple: None,
            }],
        )
        .unwrap();
        s.id
    }

    #[test]
    fn plan_cuts_to_the_longest_and_flags_short_edits() {
        let (_d, p) = project();
        let id = color_edit(&p, 40);
        let plan = plan(&p, &id, &[]).unwrap();
        let app = plan
            .outputs
            .iter()
            .find(|o| o.destination == "app-store")
            .unwrap();
        assert_eq!((app.width, app.height, app.fps), (1920, 886, 30.0));
        assert_eq!(app.length_us, 30_000_000);
        assert!(app.trimmed);
        assert!(app.checks.iter().all(|c| c.ok), "{:?}", app.checks);
        let yt = plan
            .outputs
            .iter()
            .find(|o| o.destination == "youtube")
            .unwrap();
        assert_eq!(
            (yt.width, yt.height, yt.length_us),
            (1920, 1080, 40_000_000)
        );

        let short = color_edit(&p, 5);
        let plan = super::plan(&p, &short, &[]).unwrap();
        let app = &plan.outputs[0];
        assert!(app.checks.iter().any(|c| !c.ok));
    }

    #[test]
    fn save_goes_over_the_file_and_save_as_beside_it() {
        let (_d, p) = project();
        let dir = super::super::studio_dir(&p).join("captures");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("run.webm"), b"old").unwrap();
        std::fs::write(dir.join("clip.mp4"), b"old").unwrap();
        let rel = |n: &str| p.relative(&dir.join(n)).unwrap();

        // Save over an .mp4 keeps its name; over another kind, it becomes an .mp4 that replaces it.
        let same = save_target(&p, &rel("clip.mp4"), None).unwrap();
        assert_eq!(
            (same.path.as_str(), same.replaces),
            (rel("clip.mp4").as_str(), None)
        );
        let webm = save_target(&p, &rel("run.webm"), None).unwrap();
        assert_eq!(webm.path, rel("run.mp4"));
        assert_eq!(webm.replaces, Some(rel("run.webm")));

        // Save as: a free name beside it.
        let new = save_target(&p, &rel("clip.mp4"), Some("Clip")).unwrap();
        assert_eq!((new.path, new.replaces), (rel("clip-2.mp4"), None));
        assert!(save_target(&p, &rel("clip.mp4"), Some("  ")).is_err());

        let made = dir.join("made.mp4");
        std::fs::write(&made, b"new").unwrap();
        place_save(&p, &made, &webm).unwrap();
        assert_eq!(std::fs::read(dir.join("run.mp4")).unwrap(), b"new");
        assert!(!dir.join("run.webm").exists());
        assert!(
            place_save(
                &p,
                &made,
                &ExportSave {
                    path: "../x.mp4".into(),
                    replaces: None
                }
            )
            .is_err()
        );
    }
}
