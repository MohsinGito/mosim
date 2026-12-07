//! The state the `project/<id>/intake` topic sends: the sources, the study session and what the
//! docs cover so far.

use mosim_engine::sessions::{self, SessionRecord, SessionStatus};
use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::bank::{self, AREAS};
use crate::sources::{self, Source};

/// The study's job in the intake section (`sections/intake/section.json`).
pub const STUDY: &str = "study";
/// The copy's job: a game the user brought becomes this game, set up in Mosim.
pub const COPY: &str = "copy";

/// How far a file the tabs read got.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum FileStatus {
    Missing,
    /// Written, not `decided` yet (docs only).
    Draft,
    Done,
}

/// A doc or Direction card the tabs read, project-relative.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AreaFile {
    pub path: String,
    pub status: FileStatus,
}

/// One area of the checklist: the overview files the tabs read for it, and whether they exist.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AreaState {
    pub id: String,
    pub name: String,
    pub files: Vec<AreaFile>,
    /// The Direction cards this area's step after the study writes.
    pub cards: Vec<String>,
    /// Every file is written.
    pub covered: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum JobStatus {
    Running,
    Checking,
    Waiting,
    Done,
    Failed,
    Stopped,
}

impl From<SessionStatus> for JobStatus {
    fn from(s: SessionStatus) -> Self {
        match s {
            SessionStatus::Running => Self::Running,
            SessionStatus::Checking => Self::Checking,
            SessionStatus::Waiting => Self::Waiting,
            SessionStatus::Done => Self::Done,
            SessionStatus::Failed => Self::Failed,
            SessionStatus::Stopped => Self::Stopped,
        }
    }
}

/// An intake job (the study or the copy): its newest session, and what every session of it cost.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IntakeJob {
    pub session: String,
    pub status: JobStatus,
    pub cost: f64,
    pub started: f64,
}

/// Topic `project/<id>/intake`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IntakeState {
    pub sources: Vec<Source>,
    pub areas: Vec<AreaState>,
    #[ts(optional)]
    pub study: Option<IntakeJob>,
    /// Copying a game in as ours, in place of the study and Design.
    #[ts(optional)]
    pub copy: Option<IntakeJob>,
    /// Files in `docs/`.
    pub docs: u32,
    /// Spent by every intake session.
    pub total: f64,
    /// Every area's overview files are written (by Design's docs): Start has done its job.
    pub settled: bool,
    /// The roadmap has releases (Plan the game ran, doc 23).
    pub roadmap: bool,
    /// Tools sources are waiting for; nothing installs until the user presses Install.
    pub tools: Vec<crate::tools::NeededTool>,
    /// Every game's X-ray (each brought source but the user's words), in source order.
    pub xrays: Vec<crate::study::GameXray>,
}

/// The overview docs an area's tabs read, and how far each got. Its Direction cards are the step
/// after the study, so they are not on the study's checklist.
#[must_use]
pub fn area_files(project: &Project, area: &bank::AreaInfo) -> Vec<AreaFile> {
    area.docs
        .iter()
        .map(|d| {
            let status = match std::fs::read_to_string(project.docs_dir().join(d)) {
                Ok(t) if t.trim().is_empty() => FileStatus::Missing,
                Err(_) => FileStatus::Missing,
                Ok(t) if mosim_engine::docs::status_of(&t) == "decided" => FileStatus::Done,
                Ok(_) => FileStatus::Draft,
            };
            AreaFile {
                path: format!("docs/{d}"),
                status,
            }
        })
        .collect()
}

/// Intake sessions, newest first.
fn intake_sessions(project: &Project) -> Vec<SessionRecord> {
    sessions::list(project)
        .into_iter()
        .filter(|s| s.section == "intake")
        .collect()
}

/// Builds the topic state.
#[must_use]
pub fn state(project: &Project) -> IntakeState {
    let records = intake_sessions(project);
    let job = |name: &str| {
        records
            .iter()
            .find(|r| r.job == name && !r.removed)
            .map(|r| IntakeJob {
                session: r.id.clone(),
                status: r.status.into(),
                cost: records
                    .iter()
                    .filter(|o| o.job == name)
                    .map(|o| o.cost)
                    .sum(),
                started: r.started,
            })
    };
    let study = job(STUDY);
    let copy = job(COPY);
    let areas: Vec<AreaState> = AREAS
        .iter()
        .map(|info| {
            let files = area_files(project, info);
            AreaState {
                id: info.id.to_owned(),
                name: info.name.to_owned(),
                cards: info.direction.iter().map(|c| (*c).to_owned()).collect(),
                covered: files.iter().all(|f| f.status != FileStatus::Missing),
                files,
            }
        })
        .collect();
    let sources = sources::list(project);
    let studying = study
        .as_ref()
        .is_some_and(|j| matches!(j.status, JobStatus::Running | JobStatus::Checking));
    let xrays = crate::study::games(&sources)
        .map(|s| crate::study::xray(project, s, studying))
        .collect();
    let docs = crate::stamp::walk(&project.docs_dir()).len();
    IntakeState {
        settled: areas.iter().all(|a| a.covered),
        roadmap: mosim_engine::releases::load_roadmap(project)
            .is_ok_and(|r| !r.releases.is_empty()),
        tools: crate::tools::needed(&sources),
        xrays,
        sources,
        areas,
        study,
        copy,
        docs: u32::try_from(docs).unwrap_or(u32::MAX),
        total: records.iter().map(|r| r.cost).sum(),
    }
}
