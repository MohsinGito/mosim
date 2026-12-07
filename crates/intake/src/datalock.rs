//! Data lock (doc 15): copying a reference's numbers is done by tools, not by the model.
//!
//! The study writes a small mapping, `.mosim/reference/<source>/mapping.json`: per data file, a
//! read-only SQL query over the source's `tables.db` whose column aliases are our field names, plus
//! the transforms the user asked for, as a short list they can read. Mosim generates the files
//! from the tables (`mosim ref data`, and again when the study is done), so every number is the
//! reference's, and [`verify`] re-runs the mapping and compares the files cell for cell.
//!
//! ```json
//! { "area": "economy",
//!   "outputs": [
//!     { "file": "economy/currencies.json",
//!       "sql": "select id, name_en as name, max_stack as cap from TbItem where type = 1",
//!       "transforms": [ { "op": "drop", "where": { "id": "energy" } } ] },
//!     { "file": "economy/curves/player-level.csv", "sql": "select level, exp from TbPlayerLevel order by level" } ] }
//! ```

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use crate::sources;
use crate::tables;

/// One transform the user asked for ("halve gacha prices", "no energy").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Transform {
    /// `mul`, `add`, `round`, `set`, `drop`, `map`.
    pub op: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub value: Value,
    /// Only rows whose fields equal these values.
    #[serde(default, rename = "where", skip_serializing_if = "Map::is_empty")]
    pub filter: Map<String, Value>,
}

impl Transform {
    /// How it reads in the Economy tab.
    #[must_use]
    pub fn describe(&self) -> String {
        let field = self.field.as_deref().unwrap_or("?");
        let mut s = match self.op.as_str() {
            "mul" => format!("{field} × {}", self.value),
            "add" => format!("{field} + {}", self.value),
            "round" => format!("round {field}"),
            "set" => format!("{field} = {}", self.value),
            "map" => format!("rename {field} values {}", self.value),
            "drop" => "drop rows".to_owned(),
            other => format!("{other} {field}"),
        };
        if !self.filter.is_empty() {
            let w: Vec<String> = self
                .filter
                .iter()
                .map(|(k, v)| format!("{k} = {}", plain(v)))
                .collect();
            let _ = write!(s, " where {}", w.join(", "));
        }
        s
    }
}

fn plain(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Output {
    /// Content-relative (`economy/currencies.json`, `economy/curves/xp.csv`).
    pub file: String,
    pub sql: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub transforms: Vec<Transform>,
    /// "Make it ours" (doc 17): Mosim no longer generates or checks the file, but keeps the query
    /// so the tabs can still show the reference's values behind ours.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ours: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Mapping {
    #[serde(default)]
    pub area: String,
    #[serde(default)]
    pub outputs: Vec<Output>,
}

/// Every mapping of every source: `(source id, mapping file, mapping)`.
#[must_use]
pub fn mappings(project: &Project) -> Vec<(String, PathBuf, Vec<Mapping>)> {
    sources::list(project)
        .into_iter()
        .filter_map(|s| {
            let path = sources::reference_dir(project)
                .join(&s.id)
                .join("mapping.json");
            let maps = read(&path).ok()?;
            Some((s.id, path, maps))
        })
        .collect()
}

/// `mapping.json` holds one mapping or a list of them (one per area).
fn read(path: &Path) -> Result<Vec<Mapping>, String> {
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_str(&text).map_err(|e| format!("not valid JSON ({e})"))?;
    match v {
        Value::Array(_) => serde_json::from_value(v).map_err(|e| e.to_string()),
        Value::Object(ref o) if o.contains_key("mappings") => {
            serde_json::from_value(o["mappings"].clone()).map_err(|e| e.to_string())
        }
        other => serde_json::from_value::<Mapping>(other)
            .map(|m| vec![m])
            .map_err(|e| e.to_string()),
    }
}

/// Column names and rows of one output.
type Rows = (Vec<String>, Vec<Map<String, Value>>);

/// Rows of one output: the query, then its transforms.
fn rows(source_dir: &Path, out: &Output) -> Result<Rows, String> {
    let conn = tables::open(source_dir)?;
    let (cols, data) =
        tables::query(&conn, &out.sql, 1_000_000).map_err(|e| format!("sql: {e}"))?;
    let mut rows: Vec<Map<String, Value>> = data
        .into_iter()
        .map(|r| cols.iter().cloned().zip(r).collect())
        .collect();
    let mut cols = cols;
    for t in &out.transforms {
        let matches = |row: &Map<String, Value>| {
            t.filter
                .iter()
                .all(|(k, v)| row.get(k).is_some_and(|x| plain(x) == plain(v)))
        };
        match t.op.as_str() {
            "drop" => rows.retain(|r| !matches(r)),
            "mul" | "add" | "round" | "set" | "map" => {
                let field = t
                    .field
                    .clone()
                    .ok_or_else(|| format!("transform {} needs a field", t.op))?;
                if t.op == "set" && !cols.contains(&field) {
                    cols.push(field.clone());
                }
                for r in rows.iter_mut().filter(|r| matches(r)) {
                    let cur = r.get(&field).cloned().unwrap_or(Value::Null);
                    let next = match t.op.as_str() {
                        "mul" | "add" => {
                            let (Some(a), Some(b)) = (cur.as_f64(), t.value.as_f64()) else {
                                continue;
                            };
                            let n = if t.op == "mul" { a * b } else { a + b };
                            number(n, cur.is_i64() && t.value.is_i64())
                        }
                        "round" => cur
                            .as_f64()
                            .map_or(cur.clone(), |a| number(a.round(), true)),
                        "set" => t.value.clone(),
                        _ => t.value.get(plain(&cur)).cloned().unwrap_or(cur),
                    };
                    r.insert(field.clone(), next);
                }
            }
            other => {
                return Err(format!(
                    "unknown transform {other:?} (mul, add, round, set, drop, map)"
                ));
            }
        }
    }
    Ok((cols, rows))
}

#[allow(clippy::cast_possible_truncation)]
fn number(n: f64, int: bool) -> Value {
    if int || (n.fract() == 0.0 && n.abs() < 9e15) {
        Value::from(n as i64)
    } else {
        Value::from((n * 1e6).round() / 1e6)
    }
}

fn csv_cell(v: &Value) -> String {
    let s = plain(v);
    if s.contains([',', '"', '\n']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else if v.is_null() {
        String::new()
    } else {
        s
    }
}

fn content_path(project: &Project, file: &str) -> Result<PathBuf, String> {
    if file.contains("..") || file.starts_with('/') {
        return Err(format!("{file}: must be inside the content folder"));
    }
    if mosim_project::classify_content(file).is_none_or(|c| {
        !matches!(
            c.kind,
            mosim_project::ContentKind::Economy | mosim_project::ContentKind::Curve
        )
    }) {
        return Err(format!(
            "{file}: data lock writes economy/*.json|csv and economy/curves/*.csv only"
        ));
    }
    Ok(project.content_dir().join(file))
}

/// What one output generates, as file text.
fn render(source_id: &str, file: &str, cols: &[String], rows: &[Map<String, Value>]) -> String {
    if file.ends_with(".csv") {
        let mut out = cols.join(",");
        out.push('\n');
        for r in rows {
            let cells: Vec<String> = cols
                .iter()
                .map(|c| csv_cell(r.get(c).unwrap_or(&Value::Null)))
                .collect();
            out.push_str(&cells.join(","));
            out.push('\n');
        }
        return out;
    }
    let stem = Path::new(file)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let mut doc = Map::new();
    doc.insert(
        "$schema".to_owned(),
        Value::String(mosim_project::schema::schema_url("economy")),
    );
    doc.insert("source".to_owned(), Value::String(source_id.to_owned()));
    doc.insert(
        stem,
        Value::Array(rows.iter().cloned().map(Value::Object).collect()),
    );
    let mut text = serde_json::to_string_pretty(&Value::Object(doc)).unwrap_or_default();
    text.push('\n');
    text
}

/// Runs one output and writes its file. Returns the project-relative path written.
fn write_output(
    project: &Project,
    source_id: &str,
    dir: &Path,
    out: &Output,
) -> Result<String, String> {
    let target = content_path(project, &out.file)?;
    let (cols, rows) = rows(dir, out)?;
    if rows.is_empty() {
        return Err(format!("the query returns no rows ({})", cols.join(", ")));
    }
    let text = render(source_id, &out.file, &cols, &rows);
    fsutil::write_atomic(&target, text.as_bytes()).map_err(|e| e.to_string())?;
    Ok(format!("{}/{}", project.config.content, out.file))
}

/// Generates every mapped data file. Returns the files written and the problems found.
#[must_use]
pub fn apply(project: &Project, area: Option<&str>) -> (Vec<String>, Vec<String>) {
    let mut written = Vec::new();
    let mut problems = Vec::new();
    for (id, path, maps) in mappings(project) {
        let dir = path.parent().unwrap_or(project.root()).to_path_buf();
        for m in maps
            .iter()
            .filter(|m| area.is_none_or(|a| m.area == a || m.area.is_empty()))
        {
            for out in m.outputs.iter().filter(|o| !o.ours) {
                match write_output(project, &id, &dir, out) {
                    Ok(file) => written.push(file),
                    Err(e) => problems.push(format!(
                        ".mosim/reference/{id}/mapping.json {}: {e}",
                        out.file
                    )),
                }
            }
        }
    }
    (written, problems)
}

/// Re-runs the mappings and compares each data file cell for cell. Empty when they all match.
#[must_use]
pub fn verify(project: &Project) -> Vec<String> {
    let mut problems = Vec::new();
    for (id, path, maps) in mappings(project) {
        let dir = path.parent().unwrap_or(project.root()).to_path_buf();
        for out in maps
            .iter()
            .flat_map(|m| m.outputs.iter())
            .filter(|o| !o.ours)
        {
            let rel = format!("{}/{}", project.config.content, out.file);
            let Ok(target) = content_path(project, &out.file) else {
                continue;
            };
            let Ok(now) = std::fs::read_to_string(&target) else {
                problems.push(format!("{rel}: missing (generated from {id})"));
                continue;
            };
            let Ok((cols, rows)) = rows(&dir, out) else {
                continue;
            };
            let expect = render(&id, &out.file, &cols, &rows);
            if now == expect {
                continue;
            }
            problems.push(first_difference(&rel, &now, &expect));
        }
    }
    problems
}

fn first_difference(rel: &str, now: &str, expect: &str) -> String {
    for (i, (a, b)) in now.lines().zip(expect.lines()).enumerate() {
        if a != b {
            return format!(
                "{rel} line {}: `{}` but the reference gives `{}` (the file is generated; change the mapping, not the file)",
                i + 1,
                crate::sources::clip(a.trim(), 60),
                crate::sources::clip(b.trim(), 60)
            );
        }
    }
    format!(
        "{rel}: {} lines, the reference gives {}",
        now.lines().count(),
        expect.lines().count()
    )
}

/// A data file Mosim generates from a reference, as the Economy and Progression tabs show it
/// (doc 17): edits to it become transforms on the mapping, or it is made ours.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Generated {
    /// Content-relative (`economy/currencies.json`).
    pub file: String,
    pub source: String,
    pub area: String,
    /// The changes on the copy (`price × 0.5`).
    pub transforms: Vec<String>,
}

/// Every generated data file.
#[must_use]
pub fn generated(project: &Project) -> Vec<Generated> {
    let mut out = Vec::new();
    for (id, _, maps) in mappings(project) {
        for m in maps {
            for o in m.outputs.into_iter().filter(|o| !o.ours) {
                out.push(Generated {
                    transforms: o.transforms.iter().map(Transform::describe).collect(),
                    file: o.file,
                    source: id.clone(),
                    area: m.area.clone(),
                });
            }
        }
    }
    out
}

/// The reference's own rows for a generated file (the query without the user's transforms), for
/// the "reference ghost". `None` when no mapping writes the file (made-ours files still count).
pub fn reference_rows(
    project: &Project,
    file: &str,
    limit: usize,
) -> Result<Option<(String, Rows)>, String> {
    for (id, path, maps) in mappings(project) {
        let dir = path.parent().unwrap_or(project.root()).to_path_buf();
        if let Some(out) = maps
            .iter()
            .flat_map(|m| m.outputs.iter())
            .find(|o| o.file == file)
        {
            let plain = Output {
                transforms: Vec::new(),
                ..out.clone()
            };
            let (cols, mut rows) = rows(&dir, &plain)?;
            rows.truncate(limit);
            return Ok(Some((id, (cols, rows))));
        }
    }
    Ok(None)
}

/// Finds the mapping that generates `file` and lets `edit` change its outputs, then writes the
/// mapping back (as a list) and returns the source id and the folder its tables are in.
fn edit_mapping(
    project: &Project,
    file: &str,
    edit: impl FnOnce(&mut Vec<Output>, usize, &str) -> Result<(), String>,
) -> Result<(String, PathBuf), String> {
    for (id, path, mut maps) in mappings(project) {
        let Some((mi, oi)) = maps.iter().enumerate().find_map(|(mi, m)| {
            m.outputs
                .iter()
                .position(|o| o.file == file && !o.ours)
                .map(|oi| (mi, oi))
        }) else {
            continue;
        };
        let area = maps[mi].area.clone();
        edit(&mut maps[mi].outputs, oi, &area)?;
        fsutil::write_json(&path, &maps).map_err(|e| e.to_string())?;
        let dir = path.parent().unwrap_or(project.root()).to_path_buf();
        return Ok((id, dir));
    }
    Err(format!("{file} isn't generated from a reference"))
}

/// Keeps an edit to a generated file as a change on the copy ("copy, with changes"): adds the
/// transform (a `set` with the same field and filter replaces the earlier one), then regenerates
/// the file.
pub fn add_transform(project: &Project, file: &str, t: Transform) -> Result<(), String> {
    let (id, dir) = edit_mapping(project, file, |outputs, oi, _area| {
        let list = &mut outputs[oi].transforms;
        if t.op == "set"
            && let Some(old) = list
                .iter_mut()
                .find(|o| o.op == "set" && o.field == t.field && o.filter == t.filter)
        {
            old.value = t.value;
        } else {
            list.push(t);
        }
        Ok(())
    })?;
    let out = mappings(project)
        .into_iter()
        .filter(|(sid, _, _)| *sid == id)
        .flat_map(|(_, _, maps)| maps)
        .flat_map(|m| m.outputs)
        .find(|o| o.file == file && !o.ours)
        .ok_or_else(|| format!("{file}: mapping vanished"))?;
    write_output(project, &id, &dir, &out).map(|_| ())
}

/// "Make it ours": the file is a plain data file from now on (the file itself stays as it is).
/// The output stays in the mapping, marked `ours`, for the reference ghost.
pub fn detach(project: &Project, file: &str) -> Result<(), String> {
    edit_mapping(project, file, |outputs, oi, _| {
        outputs[oi].ours = true;
        Ok(())
    })
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn transforms_apply_and_read_plainly() {
        let t = Transform {
            op: "mul".to_owned(),
            field: Some("price".to_owned()),
            value: json!(0.5),
            filter: json!({"currency":"gems"}).as_object().unwrap().clone(),
        };
        assert_eq!(t.describe(), "price × 0.5 where currency = gems");
        assert_eq!(number(50.0, false), json!(50));
        assert_eq!(number(12.5, false), json!(12.5));
    }
}
