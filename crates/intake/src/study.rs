//! One studied game, as Study shows it (`docs/plans/study.md`): its X-ray (the nine areas, each
//! with cited facts), screens, systems, feel, characters, and what the user wants from it.
//!
//! Tools measure; the study agent writes what it learned per area in
//! `.mosim/reference/<id>/xray.json`:
//!
//! ```json
//! { "now": "Reading the shop",
//!   "areas": { "economy": { "status": "learned", "summary": "Stars earned, gems bought.",
//!                           "facts": [ { "text": "Cheapest hat 200 stars", "cite": "TbHat" } ],
//!                           "missing": ["How long the top hat takes"] } } }
//! ```
//!
//! Areas it hasn't written fall back to what tools found (digests that are evidence for it).
//! The user's Skip / Idea / Copy per area goes in `picks.json`; names for decoded characters in
//! `characters.json` (`{ "<rig>": { "name": "Cloud kid", "role": "player" } }`).

use std::collections::BTreeMap;
use std::path::Path;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::bank::AREAS;
use crate::sources::{self, Source, SourceKind};
use crate::{datalock, feelref, media, systems, tables, teardown};

/// Facts shown per area at most.
const MAX_FACTS: usize = 6;
/// Measured moments shown that no feel map names.
const MAX_CLIPS: usize = 40;

/// One fact and where it came from (a screen, a video second, a table, a clip).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Fact {
    pub text: String,
    #[serde(default)]
    pub cite: String,
}

/// How far an area of a game is known.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum AreaLight {
    /// The study wrote what it learned.
    Learned,
    /// The study is reading it now.
    Reading,
    /// Tools found material for it; nobody read it yet.
    Found,
    /// Nothing yet.
    None,
}

/// One of the nine areas of a game.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct XrayArea {
    pub id: String,
    pub light: AreaLight,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub facts: Vec<Fact>,
    /// What was looked for and not found ("not measured").
    pub missing: Vec<String>,
}

/// A game's X-ray: every area, and what the study is doing on it now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GameXray {
    pub source: String,
    pub areas: Vec<XrayArea>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<String>,
    /// A picture of it: its first store shot, else a contact sheet (project-relative).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct XrayFile {
    #[serde(default)]
    now: Option<String>,
    #[serde(default)]
    areas: BTreeMap<String, XrayFileArea>,
}

#[derive(Debug, Default, Deserialize)]
struct XrayFileArea {
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    summary: Option<String>,
    #[serde(default)]
    facts: Vec<FactIn>,
    #[serde(default)]
    missing: Vec<String>,
}

/// A fact as written: `{ "text", "cite" }` or a plain line.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum FactIn {
    Full(Fact),
    Line(String),
}

impl From<FactIn> for Fact {
    fn from(f: FactIn) -> Self {
        match f {
            FactIn::Full(f) => f,
            FactIn::Line(text) => Self {
                text,
                cite: String::new(),
            },
        }
    }
}

/// The sources Study shows as games (everything but the user's own words).
pub fn games(all: &[Source]) -> impl Iterator<Item = &Source> {
    all.iter().filter(|s| s.kind != SourceKind::Idea)
}

/// A game's X-ray. `studying`: the study session is running, so "reading" stays lit.
#[must_use]
pub fn xray(project: &Project, source: &Source, studying: bool) -> GameXray {
    let dir = sources::reference_dir(project).join(&source.id);
    let file: XrayFile = fsutil::read_json(&dir.join("xray.json")).unwrap_or_default();
    let mut written = file.areas;
    let areas = AREAS
        .iter()
        .map(|info| {
            let found = source.evidence(info.id) > 0;
            let Some(a) = written.remove(info.id) else {
                return XrayArea {
                    id: info.id.to_owned(),
                    light: if found {
                        AreaLight::Found
                    } else {
                        AreaLight::None
                    },
                    summary: None,
                    facts: Vec::new(),
                    missing: Vec::new(),
                };
            };
            let facts: Vec<Fact> = a
                .facts
                .into_iter()
                .map(Fact::from)
                .filter(|f| !f.text.trim().is_empty())
                .take(MAX_FACTS)
                .collect();
            let light = match a.status.as_deref().map(str::to_ascii_lowercase).as_deref() {
                Some("reading" | "busy") if studying => AreaLight::Reading,
                Some("none" | "missing") if facts.is_empty() => {
                    if found {
                        AreaLight::Found
                    } else {
                        AreaLight::None
                    }
                }
                _ if facts.is_empty() && a.summary.is_none() => {
                    if found {
                        AreaLight::Found
                    } else {
                        AreaLight::None
                    }
                }
                _ => AreaLight::Learned,
            };
            XrayArea {
                id: info.id.to_owned(),
                light,
                summary: a.summary.filter(|s| !s.trim().is_empty()),
                facts,
                missing: a.missing,
            }
        })
        .collect();
    GameXray {
        source: source.id.clone(),
        areas,
        now: file.now.filter(|n| studying && !n.trim().is_empty()),
        cover: cover(project, source),
    }
}

/// The game's picture: a store shot, else an image it is, else a contact sheet.
fn cover(project: &Project, source: &Source) -> Option<String> {
    let m = teardown::media_index(project, &source.id);
    let base = format!(".mosim/reference/{}", source.id);
    m.shots
        .first()
        .map(|s| format!("{base}/{s}"))
        .or_else(|| {
            (source.kind == SourceKind::Image)
                .then(|| source.files.first().cloned())
                .flatten()
        })
        .or_else(|| {
            m.sheets
                .first()
                .map(|s| format!("{base}/{}", s.file.to_string_lossy()))
        })
}

// ---------------------------------------------------------------------------------------------
// The game page

/// A contact sheet: many frames in one picture.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SheetInfo {
    /// Project-relative.
    pub file: String,
    pub frames: u32,
    #[ts(optional)]
    pub from: Option<f64>,
    #[ts(optional)]
    pub to: Option<f64>,
}

/// A timed moment: a scene cut, or a feel moment the study named.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TimedMoment {
    /// Seconds into the video.
    pub start: f64,
    pub ms: f64,
    #[ts(optional)]
    pub name: Option<String>,
}

/// What media steps made: store shots, the palette, contact sheets and the video's timeline.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct GameMedia {
    /// Project-relative.
    pub shots: Vec<String>,
    pub palette: Vec<String>,
    pub sheets: Vec<SheetInfo>,
    /// Scene cuts, timed by tools.
    pub cuts: Vec<TimedMoment>,
    /// Feel moments in the video the study named (`feel-map.json` `video:<s>` refs).
    pub moments: Vec<TimedMoment>,
    #[ts(optional)]
    pub seconds: Option<f64>,
}

/// One table of a system.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SystemTable {
    pub name: String,
    pub rows: u32,
}

/// A system: tables grouped by tools (and the study), with how it works.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SystemInfo {
    pub id: String,
    pub name: String,
    pub areas: Vec<String>,
    pub tables: Vec<SystemTable>,
    /// A few words on how it works (empty until the study writes them).
    pub how: String,
    /// The study's page on it (`systems/<id>.md`), project-relative, when written.
    #[ts(optional)]
    pub page: Option<String>,
}

/// A measured moment: how long it takes and its speed shape, with where it was measured.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FeelMoment {
    /// The name the study gave it, else the clip's own.
    pub name: String,
    pub ms: f64,
    #[ts(optional)]
    pub curve: Option<String>,
    pub cite: String,
    /// Named by the study (in its feel map).
    pub named: bool,
}

/// One line of the quality bar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BarLine {
    pub key: String,
    pub text: String,
}

/// A move of a character, timed from its skeleton.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CharacterMove {
    pub name: String,
    pub ms: f64,
}

/// A character pulled from the game's own skeletons.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CharacterInfo {
    /// The rig folder (`character_Female_1`): Animation opens it as `_ref/<source>/<rig>`.
    pub rig: String,
    /// The study's name for it, else the rig's.
    pub name: String,
    /// `player`, `enemy`, `friend`… when the study said.
    #[ts(optional)]
    pub role: Option<String>,
    pub moves: Vec<CharacterMove>,
    pub bones: u32,
    /// Picture parts (slots).
    pub parts: u32,
    pub skins: Vec<String>,
    /// Project-relative skeleton JSON.
    pub json: String,
}

/// What the user wants from one area of a game.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Pick {
    Skip,
    Idea,
    Copy,
}

/// One row of "Bring to my game".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PickRow {
    pub area: String,
    #[ts(optional)]
    pub pick: Option<Pick>,
    /// Files tools generate for it on Copy (content-relative), from the study's mapping.
    pub files: Vec<String>,
    /// The user's changes to copied numbers, as they read.
    pub tweaks: Vec<String>,
    /// Feel moments copied with their measured timing.
    pub moments: u32,
}

/// Everything the game page shows beyond the X-ray.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct GameDetail {
    pub source: String,
    pub media: GameMedia,
    pub systems: Vec<SystemInfo>,
    pub feel: Vec<FeelMoment>,
    pub bar: Vec<BarLine>,
    pub characters: Vec<CharacterInfo>,
    pub picks: Vec<PickRow>,
    /// It has decoded tables (Numbers).
    pub tables: bool,
}

/// The game page's data.
#[must_use]
pub fn detail(project: &Project, source: &Source) -> GameDetail {
    let dir = sources::reference_dir(project).join(&source.id);
    let map = feelref::map_of(&dir);
    GameDetail {
        source: source.id.clone(),
        media: media_of(project, &source.id, map.as_ref()),
        systems: systems_of(project, &dir),
        feel: feel_of(&dir, &source.id, map.as_ref()),
        bar: map
            .as_ref()
            .map(|m| {
                m.bar
                    .iter()
                    .map(|(k, v)| BarLine {
                        key: k.replace('_', " "),
                        text: v.clone(),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        characters: characters(project, &source.id),
        picks: picks_of(project, &source.id, map.as_ref()),
        tables: tables::db_path(&dir).is_file(),
    }
}

fn media_of(project: &Project, id: &str, map: Option<&feelref::FeelMap>) -> GameMedia {
    let m = teardown::media_index(project, id);
    let base = format!(".mosim/reference/{id}");
    let cuts = m
        .transitions
        .iter()
        .map(|t: &media::Transition| TimedMoment {
            start: t.start,
            ms: t.ms,
            name: None,
        })
        .collect::<Vec<_>>();
    let moments = map
        .map(|map| {
            map.moments
                .iter()
                .filter_map(|mo| {
                    let t: f64 = mo.reference.strip_prefix("video:")?.parse().ok()?;
                    let ms = cuts
                        .iter()
                        .filter(|c| (c.start - t).abs() <= 0.1)
                        .map(|c| c.ms)
                        .next()?;
                    Some(TimedMoment {
                        start: t,
                        ms,
                        name: Some(mo.id.clone()),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    GameMedia {
        shots: m.shots.iter().map(|s| format!("{base}/{s}")).collect(),
        palette: m.palette,
        sheets: m
            .sheets
            .iter()
            .map(|s| SheetInfo {
                file: format!("{base}/{}", s.file.to_string_lossy()),
                frames: u32::try_from(s.frames).unwrap_or(u32::MAX),
                from: s.from,
                to: s.to,
            })
            .collect(),
        cuts,
        moments,
        seconds: m.seconds,
    }
}

fn systems_of(project: &Project, dir: &Path) -> Vec<SystemInfo> {
    let Ok(conn) = tables::open(dir) else {
        return Vec::new();
    };
    let infos = tables::tables(&conn);
    let rows: BTreeMap<&str, u64> = infos.iter().map(|t| (t.name.as_str(), t.rows)).collect();
    systems::routes(dir, &infos)
        .systems
        .into_iter()
        .map(|r| {
            let page = dir.join("systems").join(format!("{}.md", r.id));
            SystemInfo {
                tables: r
                    .tables
                    .iter()
                    .map(|t| SystemTable {
                        rows: u32::try_from(rows.get(t.as_str()).copied().unwrap_or(0))
                            .unwrap_or(u32::MAX),
                        name: t.clone(),
                    })
                    .collect(),
                page: page.is_file().then(|| sources::rel(project, &page)),
                id: r.id,
                name: r.name,
                areas: r.areas,
                how: r.how,
            }
        })
        .collect()
}

fn feel_of(dir: &Path, id: &str, map: Option<&feelref::FeelMap>) -> Vec<FeelMoment> {
    let keyed = feelref::keyed(dir, id);
    let mut out = Vec::new();
    let mut used = Vec::new();
    if let Some(map) = map {
        for mo in &map.moments {
            if let Some(m) = feelref::find(&keyed, &mo.reference) {
                used.push(m.cite.clone());
                out.push(FeelMoment {
                    name: mo.id.clone(),
                    ms: m.duration,
                    curve: m.curve.clone(),
                    cite: m.cite.clone(),
                    named: true,
                });
            }
        }
    }
    // Clips no map names yet: still measured, shown by their own names.
    out.extend(
        feelref::measured(dir, id)
            .into_iter()
            .filter(|(name, m)| !name.starts_with("video:") && !used.contains(&m.cite))
            .take(MAX_CLIPS)
            .map(|(name, m)| FeelMoment {
                name,
                ms: m.duration,
                curve: m.curve,
                cite: m.cite,
                named: false,
            }),
    );
    out
}

// ---------------------------------------------------------------------------------------------
// Characters

#[derive(Debug, Default, Deserialize)]
struct Named {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    role: Option<String>,
}

/// Every character decoded from a game's skeletons, with its moves timed and its parts counted
/// (all by tools), named by the study when it did.
#[must_use]
pub fn characters(project: &Project, id: &str) -> Vec<CharacterInfo> {
    let dir = sources::reference_dir(project).join(id);
    let names: BTreeMap<String, Named> =
        fsutil::read_json(&dir.join("characters.json")).unwrap_or_default();
    mosim_engine::anim::references(project)
        .into_iter()
        .filter(|r| r.source == id)
        .filter_map(|r| {
            let text = std::fs::read_to_string(project.root().join(&r.json)).ok()?;
            let v: Value = serde_json::from_str(&text).ok()?;
            let given = names.get(&r.name);
            Some(CharacterInfo {
                name: given
                    .and_then(|n| n.name.clone())
                    .unwrap_or_else(|| r.name.replace(['_', '-'], " ")),
                role: given.and_then(|n| n.role.clone()),
                moves: moves(&v),
                bones: count(&v, "bones"),
                parts: count(&v, "slots"),
                skins: skins(&v),
                json: r.json,
                rig: r.name,
            })
        })
        .collect()
}

fn count(v: &Value, key: &str) -> u32 {
    let n = match v.get(key) {
        Some(Value::Array(a)) => a.len(),
        Some(Value::Object(o)) => o.len(),
        _ => 0,
    };
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// Skin names: Spine 4 lists them (`[{ "name" }]`), 3.x keys them.
fn skins(v: &Value) -> Vec<String> {
    match v.get("skins") {
        Some(Value::Array(a)) => a
            .iter()
            .filter_map(|s| s.get("name")?.as_str().map(str::to_owned))
            .collect(),
        Some(Value::Object(o)) => o.keys().cloned().collect(),
        _ => Vec::new(),
    }
}

/// Each animation and how long it runs: its last key's `time`.
fn moves(v: &Value) -> Vec<CharacterMove> {
    let Some(Value::Object(anims)) = v.get("animations") else {
        return Vec::new();
    };
    anims
        .iter()
        .map(|(name, a)| CharacterMove {
            name: name.clone(),
            ms: (last_time(a) * 1000.0).round(),
        })
        .collect()
}

fn last_time(v: &Value) -> f64 {
    match v {
        Value::Object(o) => o
            .iter()
            .map(|(k, x)| {
                if k == "time" {
                    x.as_f64().unwrap_or(0.0)
                } else {
                    last_time(x)
                }
            })
            .fold(0.0, f64::max),
        Value::Array(a) => a.iter().map(last_time).fold(0.0, f64::max),
        _ => 0.0,
    }
}

// ---------------------------------------------------------------------------------------------
// Bring to my game

fn picks_path(project: &Project, id: &str) -> std::path::PathBuf {
    sources::reference_dir(project).join(id).join("picks.json")
}

/// What the user picked per area of a game.
#[must_use]
pub fn picks(project: &Project, id: &str) -> BTreeMap<String, Pick> {
    fsutil::read_json(&picks_path(project, id)).unwrap_or_default()
}

/// Sets (or, `None`, clears) the user's pick for one area of a game.
///
/// # Errors
/// An unknown area or game, or the file can't be written.
pub fn set_pick(project: &Project, id: &str, area: &str, pick: Option<Pick>) -> Result<(), String> {
    if !AREAS.iter().any(|a| a.id == area) {
        return Err(format!("no area `{area}`"));
    }
    sources::load(project, id).map_err(|e| e.to_string())?;
    let mut all = picks(project, id);
    match pick {
        Some(p) => {
            all.insert(area.to_owned(), p);
        }
        None => {
            all.remove(area);
        }
    }
    fsutil::write_json(&picks_path(project, id), &all).map_err(|e| e.to_string())
}

fn picks_of(project: &Project, id: &str, map: Option<&feelref::FeelMap>) -> Vec<PickRow> {
    let chosen = picks(project, id);
    let maps: Vec<datalock::Mapping> = datalock::mappings(project)
        .into_iter()
        .filter(|(s, _, _)| s == id)
        .flat_map(|(_, _, m)| m)
        .collect();
    let feel_moments = map.map_or(0, |m| {
        u32::try_from(m.moments.iter().filter(|x| x.ours.is_some()).count()).unwrap_or(0)
    });
    AREAS
        .iter()
        .map(|a| {
            let outputs = maps
                .iter()
                .filter(|m| m.area == a.id)
                .flat_map(|m| m.outputs.iter());
            let (mut files, mut tweaks) = (Vec::new(), Vec::new());
            for o in outputs {
                files.push(o.file.clone());
                tweaks.extend(o.transforms.iter().map(datalock::Transform::describe));
            }
            PickRow {
                area: a.id.to_owned(),
                pick: chosen.get(a.id).copied(),
                files,
                tweaks,
                moments: if a.id == "feel" { feel_moments } else { 0 },
            }
        })
        .collect()
}

/// What "Bring them in" did.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BringResult {
    /// Files written (content-relative).
    pub written: Vec<String>,
    pub problems: Vec<String>,
    /// Copy areas with nothing mapped yet: Design brings them in.
    pub waiting: Vec<String>,
    /// Areas going to Design as ideas.
    pub ideas: Vec<String>,
}

/// Brings in what the user picked from a game: tools copy the mapped numbers and measured
/// feel of Copy areas exactly; Idea areas go to Design (its task names them).
#[must_use]
pub fn bring(project: &Project, id: &str) -> BringResult {
    let dir = sources::reference_dir(project).join(id);
    let rows = picks_of(project, id, feelref::map_of(&dir).as_ref());
    let mut out = BringResult::default();
    for row in &rows {
        match row.pick {
            Some(Pick::Copy) => {
                let mut any = false;
                if !row.files.is_empty() {
                    let (w, p) = datalock::apply(project, Some(&row.area));
                    out.written.extend(w);
                    out.problems.extend(p);
                    any = true;
                }
                if row.area == "feel" && row.moments > 0 {
                    let (w, p) = feelref::apply(project, true);
                    out.written.extend(w);
                    out.problems.extend(p);
                    any = true;
                }
                if !any {
                    out.waiting.push(row.area.clone());
                }
            }
            Some(Pick::Idea) => out.ideas.push(row.area.clone()),
            Some(Pick::Skip) | None => {}
        }
    }
    out.written.sort();
    out.written.dedup();
    out
}

/// The user's picks from every game, as lines for Design's task (empty when none).
#[must_use]
pub fn picks_text(project: &Project) -> String {
    use std::fmt::Write as _;
    let mut out = String::new();
    for s in games(&sources::list(project)) {
        let chosen = picks(project, &s.id);
        if chosen.is_empty() {
            continue;
        }
        let of = |want: Pick| {
            chosen
                .iter()
                .filter(|(_, p)| **p == want)
                .map(|(a, _)| a.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        };
        let _ = write!(out, "- {} (`.mosim/reference/{}/`):", s.name, s.id);
        for (label, want) in [
            ("copy exactly", Pick::Copy),
            ("ideas only", Pick::Idea),
            ("leave out", Pick::Skip),
        ] {
            let list = of(want);
            if !list.is_empty() {
                let _ = write!(out, " {label}: {list};");
            }
        }
        out.push('\n');
    }
    out
}
