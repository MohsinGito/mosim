//! Playable ads (plan `studio-content`, Phase 6). A playable is a small copy of a slice of the
//! game (a scenario, its actors, its sounds), never the game itself. It lives in a Studio folder:
//!
//! - `studio.json` (kind `playable-ad`) and `playable.json` ([`PlayableDoc`]): its steps, the
//!   things the user can pick and change, its settings, networks and store links.
//! - `src/`: the copy, a small web page (`index.html` and what it loads). The agent makes it.
//! - `out/`: what [`pack`] makes: `playable.html` for Studio's live view and one file per
//!   network.
//!
//! The playable's code reads its settings from `window.mosimPlayable` (see `helper.js`), so the
//! user changes them in the editor without touching code.

use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::util::slug;

pub mod networks;
mod pack;

pub use pack::{PackOutcome, PackedFile, SizeParts, inline_page, pack};

/// The playable's document, beside its code.
pub const PLAYABLE: &str = "playable.json";
/// The copy of the game the agent makes.
pub const SRC: &str = "src";
/// What packing makes.
pub const OUT: &str = "out";
/// The format id of a playable's Studio folder.
pub const KIND: &str = "playable-ad";
const STEPS_MAX: usize = 12;
const KNOBS_MAX: usize = 48;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct PlayableDoc {
    pub name: String,
    /// `portrait`, `landscape` or `both`.
    pub orientation: String,
    pub steps: Vec<PlayStep>,
    /// Things in the playable the user can pick in the live view and change.
    pub things: Vec<PlayThing>,
    /// Settings for the whole ad.
    pub knobs: Vec<PlayKnob>,
    /// The networks it's packed for (`studio::playable::networks`).
    pub networks: Vec<String>,
    /// The store pages the install button opens.
    pub store: StoreLinks,
    /// What it was copied from in the game (`scene:coin-run`, `actor:hero`), for the list.
    pub from: Vec<String>,
}

impl Default for PlayableDoc {
    fn default() -> Self {
        let step = |id: &str, kind, name: &str, note: &str| PlayStep {
            id: id.into(),
            kind,
            name: name.into(),
            note: note.into(),
            ..PlayStep::default()
        };
        Self {
            name: String::new(),
            orientation: "portrait".into(),
            steps: vec![
                PlayStep {
                    hint: true,
                    text: Some("Tap to play!".into()),
                    ..step("intro", PlayStepKind::Intro, "Intro", "")
                },
                PlayStep {
                    difficulty: Some("easy".into()),
                    seconds: Some(20.0),
                    ends: Some("time-or-fail".into()),
                    ..step("play", PlayStepKind::Play, "Play", "")
                },
                step("end", PlayStepKind::End, "End card", ""),
            ],
            things: Vec::new(),
            knobs: Vec::new(),
            networks: vec!["applovin".into(), "unity".into(), "meta".into()],
            store: StoreLinks::default(),
            from: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PlayStepKind {
    #[default]
    Intro,
    Play,
    Moment,
    End,
}

/// One step of the playable, in order. Every field but `id`, `kind` and `name` is optional; the
/// playable's code reads the ones it uses.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct PlayStep {
    pub id: String,
    pub kind: PlayStepKind,
    pub name: String,
    /// One line under its name.
    pub note: String,
    /// Play: the level (the copied scenario).
    pub level: Option<String>,
    /// Play: `easy`, `normal` or `real` (as in the game).
    pub difficulty: Option<String>,
    /// How long it lasts.
    pub seconds: Option<f64>,
    /// Play: what ends it (`time`, `fail`, `goal`, `time-or-fail`).
    pub ends: Option<String>,
    /// The step after it (by id); none = the next one.
    pub next: Option<String>,
    /// Show the tap hint (a hand).
    pub hint: bool,
    /// Words on screen.
    pub text: Option<String>,
    /// Intro and end card: a picture made in the picture editor (project-relative).
    pub picture: Option<String>,
    /// Its own settings (jump, speed, juice…).
    pub knobs: Vec<PlayKnob>,
}

/// A thing in the playable (coins, spikes, the hero) and its settings.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct PlayThing {
    pub id: String,
    pub label: String,
    /// How many there are, when it's a group.
    pub count: Option<u32>,
    pub knobs: Vec<PlayKnob>,
}

/// One setting. Its kind follows its value: a number (a slider between `min` and `max`), a
/// choice (`options`), words, or on/off.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct PlayKnob {
    pub id: String,
    pub label: String,
    #[ts(type = "number | string | boolean")]
    pub value: Value,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub step: Option<f64>,
    pub options: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export, optional_fields)]
pub struct StoreLinks {
    pub ios: Option<String>,
    pub android: Option<String>,
}

/// A playable as the editor gets it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PlayableState {
    pub id: String,
    pub doc: PlayableDoc,
    /// The copy has been made (`src/index.html` is there).
    pub made: bool,
    /// The project-relative live-view file, when packed.
    pub preview: Option<String>,
    /// Unix ms the live-view file was packed.
    pub packed: Option<f64>,
    /// The code changed since it was packed (settings changes don't need a pack to show).
    pub stale: bool,
    /// Files packed per network (from the last pack).
    pub files: Vec<PackedFile>,
}

pub(crate) fn dir(project: &Project, id: &str) -> Result<PathBuf> {
    if !mosim_project::content::is_valid_id(id) {
        return Err(Error::Invalid(format!("{id:?} is not a valid playable id")));
    }
    let d = crate::studio::studio_dir(project).join(id);
    if !d.join(PLAYABLE).is_file() {
        return Err(Error::NotFound(format!("playable {id}")));
    }
    Ok(d)
}

/// Whether a Studio folder is a playable.
#[must_use]
pub fn is_playable(dir: &Path) -> bool {
    dir.join(PLAYABLE).is_file()
}

/// Keeps a document in bounds: known networks only, ids on steps, at most so many steps and
/// settings. Refuses what can't be fixed.
pub fn validate(doc: &PlayableDoc) -> Result<()> {
    if doc.steps.is_empty() || doc.steps.len() > STEPS_MAX {
        return Err(Error::Invalid(format!(
            "a playable has 1 to {STEPS_MAX} steps"
        )));
    }
    let mut ids = std::collections::HashSet::new();
    for s in &doc.steps {
        if s.id.is_empty() || !ids.insert(s.id.as_str()) {
            return Err(Error::Invalid(format!(
                "step id {:?} is empty or taken",
                s.id
            )));
        }
        if let Some(n) = &s.next
            && !doc.steps.iter().any(|x| &x.id == n)
        {
            return Err(Error::Invalid(format!(
                "step {}: no step {n} to go to",
                s.id
            )));
        }
    }
    for n in &doc.networks {
        if networks::get(n).is_none() {
            return Err(Error::Invalid(format!("no ad network {n}")));
        }
    }
    if !["portrait", "landscape", "both"].contains(&doc.orientation.as_str()) {
        return Err(Error::Invalid(
            "orientation is portrait, landscape or both".into(),
        ));
    }
    let knobs = doc.knobs.len()
        + doc.steps.iter().map(|s| s.knobs.len()).sum::<usize>()
        + doc.things.iter().map(|t| t.knobs.len()).sum::<usize>();
    if knobs > KNOBS_MAX {
        return Err(Error::Invalid(format!(
            "at most {KNOBS_MAX} settings in a playable"
        )));
    }
    Ok(())
}

fn modified_ms(path: &Path) -> Option<f64> {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
}

/// The newest change in a folder's files (skipping `node_modules`).
fn newest(dir: &Path) -> f64 {
    let mut out = 0.0f64;
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        if p.is_dir() {
            if e.file_name() != "node_modules" {
                out = out.max(newest(&p));
            }
        } else if let Some(m) = modified_ms(&p) {
            out = out.max(m);
        }
    }
    out
}

/// A playable's state.
pub fn open(project: &Project, id: &str) -> Result<PlayableState> {
    let d = dir(project, id)?;
    let doc: PlayableDoc = fsutil::read_json(&d.join(PLAYABLE))
        .map_err(|e| Error::Invalid(format!("{id}/{PLAYABLE}: {e}")))?;
    let preview = d.join(OUT).join(pack::PREVIEW);
    let packed = modified_ms(&preview);
    let src = d.join(SRC);
    let made = src.join("index.html").is_file();
    // Settings reach the live view at once (and every pack); only the code needs a new pack.
    let stale = made && packed.is_none_or(|p| newest(&src) > p);
    let files =
        fsutil::read_json::<Vec<PackedFile>>(&d.join(OUT).join(pack::RECORD)).unwrap_or_default();
    Ok(PlayableState {
        id: id.to_owned(),
        doc,
        made,
        preview: packed.map(|_| project.relative(&preview).unwrap_or_default()),
        packed,
        stale,
        files,
    })
}

/// Saves a playable's document (from the editor or an agent).
pub fn save(project: &Project, id: &str, doc: &PlayableDoc) -> Result<PlayableState> {
    validate(doc)?;
    let d = dir(project, id)?;
    fsutil::write_json(&d.join(PLAYABLE), doc)?;
    let mut meta: crate::studio::StudioMeta =
        fsutil::read_json(&d.join("studio.json")).unwrap_or_default();
    if !doc.name.trim().is_empty() && meta.name.as_deref() != Some(doc.name.trim()) {
        meta.name = Some(doc.name.trim().to_owned());
        fsutil::write_json(&d.join("studio.json"), &meta)?;
    }
    open(project, id)
}

/// Starts a playable in Studio: its folder with `studio.json` and a first `playable.json` (an
/// intro, play and end card). The copy of the game is the agent's to make. Answers its state.
pub fn create(project: &Project, name: Option<&str>) -> Result<PlayableState> {
    let title = name
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .unwrap_or("Playable ad")
        .to_owned();
    let base = Some(slug(&title))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "playable".to_owned());
    let studio = crate::studio::studio_dir(project);
    let mut id = base.clone();
    let mut n = 2;
    while studio.join(&id).exists() {
        id = format!("{base}-{n}");
        n += 1;
    }
    crate::studio::save(
        project,
        &id,
        &crate::studio::StudioMeta {
            name: Some(title.clone()),
            kind: Some(KIND.to_owned()),
            ..crate::studio::StudioMeta::default()
        },
    )?;
    let doc = PlayableDoc {
        name: title,
        ..PlayableDoc::default()
    };
    fsutil::write_json(&studio.join(&id).join(PLAYABLE), &doc)?;
    open(project, &id)
}

/// Deletes a playable: its folder, code and packed files. The game isn't touched.
pub fn delete(project: &Project, id: &str) -> Result<()> {
    let d = dir(project, id)?;
    std::fs::remove_dir_all(&d).map_err(|e| Error::Invalid(format!("couldn't delete {id}: {e}")))
}

/// Every playable's state, newest first.
#[must_use]
pub fn list(project: &Project) -> Vec<PlayableState> {
    let mut out: Vec<(f64, PlayableState)> = std::fs::read_dir(crate::studio::studio_dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| is_playable(&e.path()))
        .filter_map(|e| {
            let id = e.file_name().to_str()?.to_owned();
            let at = modified_ms(&e.path().join(PLAYABLE)).unwrap_or(0.0);
            Some((at, open(project, &id).ok()?))
        })
        .collect();
    out.sort_by(|a, b| b.0.total_cmp(&a.0));
    out.into_iter().map(|(_, s)| s).collect()
}

#[cfg(test)]
mod tests;
