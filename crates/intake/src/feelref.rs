//! The Feel reference (doc 15, "Feel: from presets to a reference"): a reference game's moments
//! with **measured** timings and its quality bar, in `.mosim/content/feel/reference.json`.
//!
//! Timings come from tools: decoded animation clips (`raw/report.json` clips) and the timed
//! changes between video keyframes (`media/feel.csv`), named by the vision read
//! (`reads/moments.json`). The Feel lock session only writes the mapping,
//! `.mosim/reference/<source>/feel-map.json`:
//!
//! ```json
//! { "moments": [ { "ref": "UIDialog_Show", "id": "popup.open", "ours": "popup.open" },
//!                { "ref": "video:12.40", "id": "gacha.reveal.one", "notes": "rarity light 0.67→0.08" } ],
//!   "bar": { "vfx_density": "high on skills, low on taps" } }
//! ```
//!
//! Mosim looks every `ref` up in the measurements, writes `feel/reference.json`, and for moments
//! with `ours` writes `feel/<ours>.feel.json` with the measured timing and curve (0 extra tokens).
//! Decided feel files that already exist are left alone unless the area is "copy exactly".

use std::collections::BTreeMap;
use std::path::Path;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::app::{Clip, Report};
use crate::sources;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct MapMoment {
    /// A clip name, or `video:<seconds>` for a timed change in the video.
    #[serde(rename = "ref")]
    pub reference: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ours: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub layers: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub notes: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FeelMap {
    #[serde(default)]
    pub moments: Vec<MapMoment>,
    #[serde(default)]
    pub bar: BTreeMap<String, String>,
}

/// A measured moment, as `feel/reference.json` stores it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Measured {
    pub duration: f64,
    pub curve: Option<String>,
    pub cite: String,
}

/// A source's clips (decoded) and timed video changes, in the order they were measured, with
/// their names as written (`video:<seconds>` for video changes).
#[must_use]
pub fn measured(dir: &Path, source_id: &str) -> Vec<(String, Measured)> {
    let mut out = Vec::new();
    let report: Report = fsutil::read_json(&dir.join("raw/report.json")).unwrap_or_default();
    for Clip {
        name,
        duration,
        curve,
        cite,
    } in report.clips
    {
        out.push((
            name,
            Measured {
                duration,
                curve,
                cite: format!("app:{source_id}#feel ({cite})"),
            },
        ));
    }
    if let Ok(csv) = std::fs::read_to_string(dir.join("media/feel.csv")) {
        for line in csv.lines().skip(1) {
            let cells: Vec<&str> = line.split(',').collect();
            if let [start, _end, ms, ..] = cells[..]
                && let (Ok(s), Ok(ms)) = (start.parse::<f64>(), ms.parse::<f64>())
            {
                out.push((
                    format!("video:{s:.2}"),
                    Measured {
                        duration: ms,
                        curve: None,
                        cite: format!("video:{source_id}#video ({s:.2} s)"),
                    },
                ));
            }
        }
    }
    out
}

/// A source's measurements, keyed for lookup (the first clip of a name wins).
fn measurements(dir: &Path, source_id: &str) -> BTreeMap<String, Measured> {
    let mut out = BTreeMap::new();
    for (name, m) in measured(dir, source_id) {
        if name.starts_with("video:") {
            out.insert(name, m);
        } else {
            out.entry(name.to_ascii_lowercase()).or_insert(m);
        }
    }
    out
}

/// A source's feel map (`feel-map.json`), when it has one.
#[must_use]
pub fn map_of(dir: &Path) -> Option<FeelMap> {
    fsutil::read_json(&dir.join("feel-map.json")).ok()
}

/// The measurement a feel-map `ref` names.
#[must_use]
pub fn find<'a>(m: &'a BTreeMap<String, Measured>, reference: &str) -> Option<&'a Measured> {
    lookup(m, reference)
}

/// [`measurements`], for [`find`].
#[must_use]
pub fn keyed(dir: &Path, source_id: &str) -> BTreeMap<String, Measured> {
    measurements(dir, source_id)
}

fn lookup<'a>(m: &'a BTreeMap<String, Measured>, reference: &str) -> Option<&'a Measured> {
    let key = reference.to_ascii_lowercase();
    if let Some(x) = m.get(&key) {
        return Some(x);
    }
    // `video:12.4` matches the nearest timed change within 0.1 s.
    let t: f64 = key.strip_prefix("video:")?.parse().ok()?;
    m.iter()
        .filter_map(|(k, v)| Some((k.strip_prefix("video:")?.parse::<f64>().ok()?, v)))
        .filter(|(s, _)| (s - t).abs() <= 0.1)
        .min_by(|a, b| (a.0 - t).abs().total_cmp(&(b.0 - t).abs()))
        .map(|(_, v)| v)
}

/// Keys of a curve string (`0.7→1.023→1.0`).
fn keys(curve: &str) -> Vec<f64> {
    curve
        .split(['→', ',', ' '])
        .filter_map(|k| k.trim().parse().ok())
        .collect()
}

/// Writes `feel/reference.json` and the mapped feel files from every source's `feel-map.json`.
/// Returns `(files written, problems)`.
#[must_use]
pub fn apply(project: &Project, overwrite: bool) -> (Vec<String>, Vec<String>) {
    let mut written = Vec::new();
    let mut problems = Vec::new();
    let mut moments = Vec::new();
    let mut bar = BTreeMap::new();
    let mut from = Vec::new();
    for s in sources::list(project) {
        let dir = sources::reference_dir(project).join(&s.id);
        let path = dir.join("feel-map.json");
        if !path.is_file() {
            continue;
        }
        let map: FeelMap = match fsutil::read_json(&path) {
            Ok(m) => m,
            Err(e) => {
                problems.push(format!(".mosim/reference/{}/feel-map.json: {e}", s.id));
                continue;
            }
        };
        from.push(s.id.clone());
        let measured = measurements(&dir, &s.id);
        bar.extend(map.bar);
        for m in map.moments {
            let Some(x) = lookup(&measured, &m.reference) else {
                problems.push(format!(
                    ".mosim/reference/{}/feel-map.json {}: `{}` is not a measured clip or video change (see the source's feel digest and media/feel.csv)",
                    s.id, m.id, m.reference
                ));
                continue;
            };
            let mut row = json!({ "id": m.id, "duration": x.duration, "cite": x.cite });
            if let Some(o) = &m.ours {
                row["ours"] = json!(o);
            }
            if let Some(c) = &x.curve {
                row["curve"] = json!(c);
            }
            if !m.layers.is_empty() {
                row["layers"] = json!(m.layers);
            }
            if !m.notes.is_empty() {
                row["notes"] = json!(m.notes);
            }
            moments.push(row);
            if let Some(ours) = &m.ours {
                if !mosim_project::content::is_valid_id(ours) {
                    problems.push(format!(
                        "feel-map {}: `{ours}` is not a valid moment id",
                        m.id
                    ));
                    continue;
                }
                let file = project
                    .content_dir()
                    .join("feel")
                    .join(format!("{ours}.feel.json"));
                if file.is_file() && !overwrite {
                    continue;
                }
                let mut layer = json!({ "t": 0, "type": "tween", "label": format!("{} (reference)", m.id), "duration": x.duration, "target": "at" });
                if let Some(c) = &x.curve {
                    let k = keys(c);
                    if !k.is_empty() {
                        layer["prop"] = json!("scale");
                        layer["keys"] = json!(k);
                    }
                }
                let feel = json!({
                    "$schema": mosim_project::schema::schema_url("feel"),
                    "id": ours,
                    "moment": ours,
                    "duration": x.duration,
                    "description": format!("Measured from the reference ({}). {}", x.cite, m.notes).trim().to_owned(),
                    "layers": [layer],
                });
                if fsutil::write_json(&file, &feel).is_ok() {
                    written.push(format!("{}/feel/{ours}.feel.json", project.config.content));
                }
            }
        }
    }
    if moments.is_empty() && from.is_empty() {
        return (written, problems);
    }
    let reference = json!({
        "$schema": mosim_project::schema::schema_url("feel-reference"),
        "source": from.join(", "),
        "moments": moments,
        "bar": bar,
    });
    let path = project.content_dir().join("feel/reference.json");
    match fsutil::write_json(&path, &reference) {
        Ok(()) => written.insert(0, format!("{}/feel/reference.json", project.config.content)),
        Err(e) => problems.push(e.to_string()),
    }
    (written, problems)
}
