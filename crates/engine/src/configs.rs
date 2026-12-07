//! Configs (plan doc 18): the values a game is tuned by, in the game's own `<id>.tuning.json`
//! files (read with `content.config("<id>")` from its loader, doc 30) or, in a game on the
//! runtime, `.mosim/content/config/<id>.json`. Each file has
//! free-shaped `values`, optional `knobs` metadata by path and named `presets`. This module turns
//! a file into knobs (the metadata merged with what the value itself implies), searches them by
//! words, sets one value with its range checked. The tab, the CLI (`mosim config list|find|set`) and the checks all
//! read knobs from here.

use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use crate::{Error, Result};

/// The control a knob shows as.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum KnobView {
    Slider,
    Toggle,
    Choice,
    Color,
    Vector,
    Curve,
    Table,
    Text,
}

impl KnobView {
    fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "slider" => Self::Slider,
            "toggle" => Self::Toggle,
            "choice" => Self::Choice,
            "color" => Self::Color,
            "vector" => Self::Vector,
            "curve" => Self::Curve,
            "table" => Self::Table,
            "text" => Self::Text,
            _ => return None,
        })
    }
}

/// When a change reaches the running game.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Apply {
    /// The game reads it at the time of use: it changes at once.
    #[default]
    Live,
    /// Restart the scene to see it.
    Scene,
    /// Reload the game to see it.
    Restart,
}

/// One tunable value with everything the tab needs to draw it.
#[allow(
    clippy::struct_excessive_bools,
    reason = "flags read straight from the knob's JSON"
)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Knob {
    /// The file id (`player`).
    pub config: String,
    /// Dotted path inside `values` (`jump.height`, `waves.2.count`).
    pub path: String,
    /// JSON pointer into the file (`/values/jump/height`), for live patches.
    pub pointer: String,
    pub name: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub says: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub low: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub high: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<f64>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    pub view: KnobView,
    #[ts(type = "Array<string | number>")]
    pub options: Vec<Value>,
    pub key: bool,
    pub advanced: bool,
    /// The scenario where it shows: the knob's own `see`, else the file's.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub see: Option<String>,
    pub apply: Apply,
    pub tags: Vec<String>,
    #[ts(type = "unknown")]
    pub value: Value,
    /// `min`/`max` are written in the file (a check), not inferred from the value.
    pub ranged: bool,
    /// Nobody wrote `says` for it yet.
    pub needs_words: bool,
    /// Columns of a table (the fields of its records).
    pub columns: Vec<String>,
}

/// A named partial override.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Preset {
    pub name: String,
    /// Path → value.
    #[ts(type = "Record<string, unknown>")]
    pub values: Map<String, Value>,
}

/// One config file, read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ConfigFile {
    pub id: String,
    /// Content-relative (`config/player.json`).
    pub file: String,
    pub name: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub says: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub see: Option<String>,
    pub knobs: Vec<Knob>,
    pub presets: Vec<Preset>,
    /// Why the file can't be read (bad JSON, no `values`); its knobs are then empty.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

/// Rows of a list are knobs too, but a long table only gets this many row knobs.
const MAX_ROWS: usize = 500;

/// `coyoteMs` → `Coyote ms`, `jump.height` → `Jump height`, `waves.2.count` → `Waves count`.
#[must_use]
pub fn humanize(path: &str) -> String {
    let mut words: Vec<String> = Vec::new();
    for seg in path.split('.') {
        if seg.is_empty() || seg == "*" || seg.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let seg = seg.trim_end_matches("[*]");
        let mut word = String::new();
        let mut prev_lower = false;
        for c in seg.chars() {
            if c == '_' || c == '-' || c == ' ' {
                if !word.is_empty() {
                    words.push(std::mem::take(&mut word));
                }
                prev_lower = false;
                continue;
            }
            if c.is_ascii_uppercase() && prev_lower && !word.is_empty() {
                words.push(std::mem::take(&mut word));
            }
            prev_lower = c.is_ascii_lowercase() || c.is_ascii_digit();
            word.push(c.to_ascii_lowercase());
        }
        if !word.is_empty() {
            words.push(word);
        }
    }
    let mut out = words.join(" ");
    if let Some(first) = out.get(..1) {
        out = first.to_ascii_uppercase() + &out[1..];
    }
    out
}

fn is_color(s: &str) -> bool {
    s.strip_prefix('#').is_some_and(|hex| {
        matches!(hex.len(), 3 | 4 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit())
    })
}

/// The view a value implies when its knob doesn't name one.
fn infer_view(value: &Value) -> KnobView {
    match value {
        Value::Bool(_) => KnobView::Toggle,
        Value::String(s) if is_color(s) => KnobView::Color,
        Value::Array(list) if !list.is_empty() && list.iter().all(Value::is_number) => {
            if (2..=4).contains(&list.len()) {
                KnobView::Vector
            } else {
                KnobView::Curve
            }
        }
        Value::Array(list) if list.iter().any(Value::is_object) => KnobView::Table,
        Value::Number(_) => KnobView::Slider,
        _ => KnobView::Text,
    }
}

/// 0 to 2× the value (or ±1 for 0).
fn infer_range(v: f64) -> (f64, f64) {
    if v > 0.0 {
        (0.0, v * 2.0)
    } else if v < 0.0 {
        (v * 2.0, 0.0)
    } else {
        (-1.0, 1.0)
    }
}

/// A slider step: whole numbers for integers over a wide range, else about a hundredth of the
/// range, rounded to 1, 2 or 5 of a power of ten.
fn nice_step(lo: f64, hi: f64, integer: bool) -> f64 {
    let span = (hi - lo).abs();
    if integer && span >= 10.0 {
        return 1.0;
    }
    if span == 0.0 {
        return 1.0;
    }
    let raw = span / 100.0;
    let mag = 10f64.powf(raw.log10().floor());
    let n = raw / mag;
    let nice = if n < 1.5 {
        1.0
    } else if n < 3.5 {
        2.0
    } else if n < 7.5 {
        5.0
    } else {
        10.0
    };
    nice * mag
}

/// Whether a dotted path (`waves.2.count`) matches a knob key (`waves[*].count`, `waves.2.count`).
fn key_matches(key: &str, path: &str) -> bool {
    let key = key.replace("[*]", ".*");
    let mut k = key.split('.');
    let mut p = path.split('.');
    loop {
        match (k.next(), p.next()) {
            (None, None) => return true,
            (Some("*"), Some(seg)) if seg.chars().all(|c| c.is_ascii_digit()) => {}
            (Some(a), Some(b)) if a == b => {}
            _ => return false,
        }
    }
}

/// Whether a knob key (`jump.height`, `waves[*].count`) names a path the values have.
#[must_use]
pub fn key_exists(values: &Value, key: &str) -> bool {
    fn walk(v: &Value, segs: &[&str]) -> bool {
        let Some((first, rest)) = segs.split_first() else {
            return true;
        };
        match (v, *first) {
            (Value::Array(a), "*") => a.iter().any(|x| walk(x, rest)),
            (Value::Array(a), i) => i
                .parse::<usize>()
                .ok()
                .and_then(|i| a.get(i))
                .is_some_and(|x| walk(x, rest)),
            (Value::Object(o), k) => o.get(k).is_some_and(|x| walk(x, rest)),
            _ => false,
        }
    }
    let key = key.replace("[*]", ".*");
    let segs: Vec<&str> = key.split('.').collect();
    walk(values, &segs)
}

/// The metadata for a path: an exact key wins over a `[*]` one.
fn meta_for<'a>(knobs: &'a Map<String, Value>, path: &str) -> Option<&'a Map<String, Value>> {
    knobs
        .get(path)
        .or_else(|| {
            knobs
                .iter()
                .find(|(k, _)| k.contains("[*]") && key_matches(k, path))
                .map(|(_, v)| v)
        })
        .and_then(Value::as_object)
}

fn text_of(meta: Option<&Map<String, Value>>, key: &str) -> Option<String> {
    meta.and_then(|m| m.get(key))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn pointer_of(path: &str) -> String {
    let mut out = String::from("/values");
    for seg in path.split('.') {
        out.push('/');
        out.push_str(&seg.replace('~', "~0").replace('/', "~1"));
    }
    out
}

struct Walk<'a> {
    config: &'a str,
    file_see: Option<&'a str>,
    knobs: &'a Map<String, Value>,
    out: Vec<Knob>,
}

impl Walk<'_> {
    fn value(&mut self, path: &str, value: &Value) {
        let meta = meta_for(self.knobs, path);
        let named_view = text_of(meta, "view").and_then(|v| KnobView::parse(&v));
        match value {
            // Objects are folders, unless the knob says how to show them.
            Value::Object(map) if named_view.is_none() => {
                for (k, v) in map {
                    self.value(&join(path, k), v);
                }
            }
            Value::Null => {}
            _ => {
                let view = named_view.unwrap_or_else(|| infer_view(value));
                self.push(path, value, view, meta);
                // A table's cells are knobs too, so a row can be set, checked and found.
                if view == KnobView::Table
                    && let Value::Array(rows) = value
                {
                    for (i, row) in rows.iter().enumerate().take(MAX_ROWS) {
                        for (k, v) in row.as_object().into_iter().flatten() {
                            let cell = format!("{path}.{i}.{k}");
                            let meta = meta_for(self.knobs, &cell);
                            let view = text_of(meta, "view")
                                .and_then(|v| KnobView::parse(&v))
                                .unwrap_or_else(|| infer_view(v));
                            if !v.is_object() && !v.is_null() {
                                self.push(&cell, v, view, meta);
                                if let Some(last) = self.out.last_mut() {
                                    last.advanced = true;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    fn push(
        &mut self,
        path: &str,
        value: &Value,
        view: KnobView,
        meta: Option<&Map<String, Value>>,
    ) {
        let num = |k: &str| meta.and_then(|m| m.get(k)).and_then(Value::as_f64);
        let flag = |k: &str| {
            meta.and_then(|m| m.get(k))
                .and_then(Value::as_bool)
                .unwrap_or(false)
        };
        let (mut min, mut max, mut step) = (num("min"), num("max"), num("step"));
        let ranged = min.is_some() || max.is_some();
        if let Some(v) = value.as_f64() {
            let (imin, imax) = infer_range(v);
            let lo = min.unwrap_or(imin.min(v));
            let hi = max.unwrap_or(imax.max(v));
            step = step.or_else(|| Some(nice_step(lo, hi, value.is_i64() || value.is_u64())));
            min = Some(lo);
            max = Some(hi);
        }
        let says = text_of(meta, "says");
        let apply = match text_of(meta, "apply").as_deref() {
            Some("scene") => Apply::Scene,
            Some("restart") => Apply::Restart,
            _ => Apply::Live,
        };
        let list = |k: &str| -> Vec<Value> {
            meta.and_then(|m| m.get(k))
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
        };
        let columns = match value {
            Value::Array(rows) if view == KnobView::Table => {
                let mut seen = Vec::<String>::new();
                for k in rows.iter().filter_map(Value::as_object).flat_map(Map::keys) {
                    if !seen.contains(k) {
                        seen.push(k.clone());
                    }
                }
                seen
            }
            _ => Vec::new(),
        };
        let advanced = flag("advanced");
        self.out.push(Knob {
            config: self.config.to_owned(),
            path: path.to_owned(),
            pointer: pointer_of(path),
            name: text_of(meta, "name").unwrap_or_else(|| humanize(path)),
            needs_words: says.is_none() && !advanced,
            says,
            low: text_of(meta, "low"),
            high: text_of(meta, "high"),
            min,
            max,
            step,
            unit: text_of(meta, "unit"),
            view,
            options: list("options"),
            key: flag("key"),
            advanced,
            see: text_of(meta, "see").or_else(|| self.file_see.map(str::to_owned)),
            apply,
            tags: list("tags")
                .into_iter()
                .filter_map(|t| t.as_str().map(str::to_owned))
                .collect(),
            value: value.clone(),
            ranged,
            columns,
        });
    }
}

fn join(prefix: &str, key: &str) -> String {
    if prefix.is_empty() {
        key.to_owned()
    } else {
        format!("{prefix}.{key}")
    }
}

/// Reads one config file's JSON into knobs and presets.
#[must_use]
pub fn parse(id: &str, json: &Value) -> ConfigFile {
    let str_of = |k: &str| {
        json.get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let see = str_of("see");
    let empty = Map::new();
    let knobs = json
        .get("knobs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let mut walk = Walk {
        config: id,
        file_see: see.as_deref(),
        knobs,
        out: Vec::new(),
    };
    let problem = match json.get("values") {
        Some(Value::Object(values)) => {
            for (k, v) in values {
                walk.value(k, v);
            }
            None
        }
        _ => Some("no `values` object".to_owned()),
    };
    let knobs = walk.out;
    let presets = json
        .get("presets")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .map(|(name, values)| Preset {
            name: name.clone(),
            values: values.as_object().cloned().unwrap_or_default(),
        })
        .collect();
    ConfigFile {
        id: id.to_owned(),
        file: format!("config/{id}.json"),
        name: str_of("name").unwrap_or_else(|| humanize(id)),
        says: str_of("says"),
        see,
        knobs,
        presets,
        problem,
    }
}

fn config_dir(project: &Project) -> PathBuf {
    project.content_dir().join("config")
}

/// Every config file, by id: the game's own `<id>.tuning.json` files, then the content folder's.
#[must_use]
pub fn load_all(project: &Project) -> Vec<ConfigFile> {
    let owned = crate::content_files::list(project, mosim_project::content::ContentKind::Config);
    let mut out: Vec<ConfigFile> = owned
        .iter()
        .map(|(id, rel)| {
            let file = crate::content_files::name(project, rel);
            match fsutil::read_json::<Value>(&project.root().join(rel)) {
                Ok(json) => ConfigFile {
                    file,
                    ..parse(id, &json)
                },
                Err(err) => ConfigFile {
                    file,
                    name: humanize(id),
                    id: id.clone(),
                    says: None,
                    see: None,
                    knobs: Vec::new(),
                    presets: Vec::new(),
                    problem: Some(err.to_string()),
                },
            }
        })
        .collect();
    out.extend(
        load_legacy(project)
            .into_iter()
            .filter(|f| !owned.contains_key(&f.id)),
    );
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// The content folder's `config/<id>.json` files (a game on the runtime).
fn load_legacy(project: &Project) -> Vec<ConfigFile> {
    let mut names: Vec<String> = std::fs::read_dir(config_dir(project))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_file())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| is_json(n) && !n.ends_with(".schema.json") && !n.starts_with('.'))
        .collect();
    names.sort();
    names
        .into_iter()
        .map(|n| {
            let id = n.trim_end_matches(".json").to_owned();
            let path = config_dir(project).join(&n);
            match fsutil::read_json::<Value>(&path) {
                Ok(json) => parse(&id, &json),
                Err(err) => ConfigFile {
                    file: format!("config/{n}"),
                    name: humanize(&id),
                    id,
                    says: None,
                    see: None,
                    knobs: Vec::new(),
                    presets: Vec::new(),
                    problem: Some(err.to_string()),
                },
            }
        })
        .collect()
}

/// `player.jump.height` → (`player`, `jump.height`).
pub fn split_path(full: &str) -> Result<(&str, &str)> {
    full.split_once('.')
        .filter(|(id, path)| !id.is_empty() && !path.is_empty())
        .ok_or_else(|| {
            Error::Invalid(format!(
                "{full}: give the file and the path, like player.jump.height"
            ))
        })
}

/// The value at a dotted path inside `values`.
#[must_use]
pub fn value_at<'a>(values: &'a Value, path: &str) -> Option<&'a Value> {
    path.split('.').try_fold(values, |v, seg| match v {
        Value::Object(o) => o.get(seg),
        Value::Array(a) => seg.parse::<usize>().ok().and_then(|i| a.get(i)),
        _ => None,
    })
}

fn value_at_mut<'a>(values: &'a mut Value, path: &str) -> Option<&'a mut Value> {
    path.split('.').try_fold(values, |v, seg| match v {
        Value::Object(o) => o.get_mut(seg),
        Value::Array(a) => seg.parse::<usize>().ok().and_then(|i| a.get_mut(i)),
        _ => None,
    })
}

/// Reads a value typed on a command line: JSON when it parses (`480`, `true`, `[1, 2]`), else
/// the text itself (`#ffd27a`, `arcade`).
#[must_use]
pub fn parse_value(raw: &str) -> Value {
    serde_json::from_str(raw).unwrap_or_else(|_| Value::String(raw.to_owned()))
}

/// Why `value` can't go in `knob` (a range or a type), or `None`.
#[must_use]
pub fn reject(knob: &Knob, value: &Value) -> Option<String> {
    if knob.value.is_number() && !value.is_number() {
        return Some(format!("{} is a number", knob.path));
    }
    if knob.value.is_boolean() && !value.is_boolean() {
        return Some(format!("{} is true or false", knob.path));
    }
    if let Some(v) = value.as_f64()
        && knob.ranged
    {
        let below = knob.min.is_some_and(|m| v < m);
        let above = knob.max.is_some_and(|m| v > m);
        if below || above {
            return Some(format!(
                "{v} is outside {} ({}–{}{})",
                knob.path,
                fmt_num(knob.min),
                fmt_num(knob.max),
                knob.unit
                    .as_deref()
                    .map(|u| format!(" {u}"))
                    .unwrap_or_default()
            ));
        }
    }
    if knob.view == KnobView::Choice && !knob.options.is_empty() && !knob.options.contains(value) {
        return Some(format!(
            "{} is one of {}",
            knob.path,
            knob.options
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    None
}

fn fmt_num(n: Option<f64>) -> String {
    n.map_or_else(|| "…".to_owned(), |v| format!("{v}"))
}

/// What `set` changed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SetOutcome {
    /// Content-relative file.
    pub file: String,
    pub pointer: String,
    #[ts(type = "unknown")]
    pub before: Value,
    #[ts(type = "unknown")]
    pub after: Value,
}

/// Checks a change to `<id>.<path>` against its knob and the current file: the file's JSON
/// with the value set, plus where it went. Nothing is written.
pub fn prepare_set(project: &Project, full: &str, value: Value) -> Result<(Value, SetOutcome)> {
    let (id, path) = split_path(full)?;
    let name = file_of(project, id);
    let file = project.content_paths().file(&name)?;
    if !file.is_file() {
        return Err(Error::NotFound(format!(
            "config {id} (no {id}.tuning.json in the game)"
        )));
    }
    let mut json: Value = fsutil::read_json(&file)?;
    let parsed = parse(id, &json);
    if let Some(knob) = parsed.knobs.iter().find(|k| k.path == path)
        && let Some(why) = reject(knob, &value)
    {
        return Err(Error::Invalid(why));
    }
    let values = json
        .get_mut("values")
        .ok_or_else(|| Error::Invalid(format!("{id} has no values")))?;
    let slot = value_at_mut(values, path)
        .ok_or_else(|| Error::NotFound(format!("{path} in config {id}")))?;
    let before = std::mem::replace(slot, value.clone());
    Ok((
        json,
        SetOutcome {
            file: name,
            pointer: pointer_of(path),
            before,
            after: value,
        },
    ))
}

/// `mosim config set player.jump.height 480`: checks the range and writes the file. The watcher
/// carries it to the tab and the running game.
pub fn set(project: &Project, full: &str, value: Value) -> Result<SetOutcome> {
    let (json, outcome) = prepare_set(project, full, value)?;
    let path = project.content_paths().file(&outcome.file)?;
    fsutil::write_atomic(&path, fsutil::format_json(&json).as_bytes())?;
    Ok(outcome)
}

/// The `(pointer, value)` pairs a preset sets, after checking each path exists.
pub fn preset_changes(file: &ConfigFile, json: &Value, name: &str) -> Result<Vec<(String, Value)>> {
    let preset = file
        .presets
        .iter()
        .find(|p| p.name == name)
        .ok_or_else(|| Error::NotFound(format!("preset {name} in config {}", file.id)))?;
    let values = json.get("values").unwrap_or(&Value::Null);
    let mut out = Vec::new();
    for (path, v) in &preset.values {
        if value_at(values, path).is_none() {
            return Err(Error::Invalid(format!(
                "preset {name} sets {path}, which {} doesn't have",
                file.id
            )));
        }
        out.push((pointer_of(path), v.clone()));
    }
    Ok(out)
}

// --- Words --------------------------------------------------------------------------------------

/// `floatier` → `float`: enough stemming for knob words.
fn stem(word: &str) -> String {
    let w = word.to_lowercase();
    for suffix in [
        "iest", "ier", "ness", "ing", "est", "ed", "er", "ly", "y", "s",
    ] {
        if let Some(base) = w.strip_suffix(suffix)
            && base.len() >= 3
        {
            return base.to_owned();
        }
    }
    w
}

fn words(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut word = String::new();
    let mut prev_lower = false;
    for c in text.chars() {
        if !c.is_alphanumeric() {
            if !word.is_empty() {
                out.push(stem(&std::mem::take(&mut word)));
            }
            prev_lower = false;
            continue;
        }
        if c.is_uppercase() && prev_lower && !word.is_empty() {
            out.push(stem(&std::mem::take(&mut word)));
        }
        prev_lower = c.is_lowercase();
        word.push(c);
    }
    if !word.is_empty() {
        out.push(stem(&word));
    }
    out
}

/// Small words a request is made of that say nothing about which knob.
const STOP: [&str; 24] = [
    "the", "a", "an", "it", "make", "more", "less", "feel", "feels", "too", "bit", "littl", "much",
    "very", "is", "of", "to", "and", "when", "on", "in", "game", "player", "should",
];

/// How well `query` matches a knob's words: name, `low`/`high` and tags count most, then the
/// path, then `says`. 0 is no match.
#[must_use]
pub fn score(knob: &Knob, file_name: &str, query: &str) -> u32 {
    let q: Vec<String> = words(query)
        .into_iter()
        .filter(|w| w.len() > 1 && !STOP.contains(&w.as_str()))
        .collect();
    if q.is_empty() {
        return 0;
    }
    let fields: [(u32, Vec<String>); 5] = [
        (4, words(&knob.name)),
        (
            4,
            [knob.low.as_deref(), knob.high.as_deref()]
                .into_iter()
                .flatten()
                .flat_map(words)
                .chain(knob.tags.iter().flat_map(|t| words(t)))
                .collect(),
        ),
        (2, words(&knob.path)),
        (1, words(knob.says.as_deref().unwrap_or(""))),
        (1, words(file_name)),
    ];
    let mut total = 0;
    for w in &q {
        let best = fields
            .iter()
            .filter(|(_, ws)| {
                ws.iter()
                    .any(|x| x == w || (w.len() >= 4 && x.starts_with(w.as_str())))
            })
            .map(|(weight, _)| *weight)
            .max();
        total += best.unwrap_or(0);
    }
    if total > 0 && knob.key {
        total += 1;
    }
    total
}

/// `mosim config find <words>`: matching knobs, best first (row cells left out).
#[must_use]
pub fn find<'a>(files: &'a [ConfigFile], query: &str) -> Vec<(&'a ConfigFile, &'a Knob)> {
    let mut hits: Vec<(u32, &ConfigFile, &Knob)> = files
        .iter()
        .flat_map(|f| f.knobs.iter().map(move |k| (f, k)))
        .filter(|(_, k)| !is_cell(k))
        .map(|(f, k)| (score(k, &f.name, query), f, k))
        .filter(|(s, _, _)| *s > 0)
        .collect();
    hits.sort_by_key(|h| std::cmp::Reverse(h.0));
    hits.into_iter().map(|(_, f, k)| (f, k)).collect()
}

/// A table's cell (`waves.2.count`): listed under its table, not on its own.
#[must_use]
pub fn is_cell(knob: &Knob) -> bool {
    knob.path
        .split('.')
        .any(|s| s.chars().all(|c| c.is_ascii_digit()))
}

/// One line for `mosim config list|find`: path, value, range, says.
#[must_use]
pub fn line(knob: &Knob) -> String {
    let value = match &knob.value {
        Value::Array(rows) if knob.view == KnobView::Table => format!("[{} rows]", rows.len()),
        v => v.to_string(),
    };
    let unit = knob
        .unit
        .as_deref()
        .map(|u| format!(" {u}"))
        .unwrap_or_default();
    let range = match (knob.min, knob.max) {
        (Some(lo), Some(hi)) if knob.ranged => format!(" ({lo}–{hi}{unit})"),
        _ if !unit.is_empty() => format!(" ({})", unit.trim()),
        _ => String::new(),
    };
    let mut flags = String::new();
    if knob.key {
        flags.push_str(" ★");
    }
    if knob.apply != Apply::Live {
        flags.push_str(match knob.apply {
            Apply::Scene => " [scene]",
            _ => " [restart]",
        });
    }
    let says = knob
        .says
        .as_deref()
        .map_or_else(|| " · needs words".to_owned(), |s| format!(" · {s}"));
    format!(
        "{}.{} = {value}{range}{flags}{says}",
        knob.config, knob.path
    )
}

/// The name (as edits use it) of a config's file: the game's own `<id>.tuning.json` when it has
/// one, the content folder's `config/<id>.json` when that exists, else where a new one goes (the
/// content folder in a game on the runtime, `src/tuning/<id>.tuning.json` otherwise).
#[must_use]
pub fn file_of(project: &Project, id: &str) -> String {
    use crate::content_files as files;
    if let Some(rel) = files::find(project, mosim_project::content::ContentKind::Config, id) {
        return files::name(project, &rel);
    }
    let legacy = format!("config/{id}.json");
    if config_dir(project).join(format!("{id}.json")).is_file() || files::on_runtime(project) {
        return legacy;
    }
    let dir = if project.root().join("src").is_dir() {
        "src/tuning"
    } else {
        "tuning"
    };
    format!("/{dir}/{id}.tuning.json")
}

fn is_json(name: &str) -> bool {
    Path::new(name)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("json"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn player() -> Value {
        json!({
            "id": "player", "name": "Player", "see": "start",
            "values": {
                "run": { "speed": 320, "accel": 2400 },
                "jump": { "height": 420, "coyoteMs": 90 },
                "maxHp": 5, "trail": "#ffd27a", "god": false, "spawn": [10, 20],
                "waves": [ { "count": 3, "boss": false }, { "count": 5 } ]
            },
            "knobs": {
                "jump.height": { "says": "How high the hero jumps.", "min": 200, "max": 800,
                                 "unit": "px", "low": "heavy", "high": "floaty", "key": true, "see": "jump-pit" },
                "jump.coyoteMs": { "name": "Forgiving jumps", "advanced": true },
                "waves[*].count": { "min": 1, "max": 50 }
            },
            "presets": { "Easy": { "maxHp": 8 } }
        })
    }

    #[test]
    fn set_checks_range_and_writes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(".mosim")).unwrap();
        std::fs::create_dir_all(root.join(".mosim/content/config")).unwrap();
        std::fs::write(
            root.join(".mosim/project.json"),
            r#"{ "name": "T", "content": ".mosim/content" }"#,
        )
        .unwrap();
        std::fs::write(
            root.join(".mosim/content/config/player.json"),
            serde_json::to_string(&player()).unwrap(),
        )
        .unwrap();
        let project = Project::open(root).unwrap();
        let err = set(&project, "player.jump.height", json!(900)).unwrap_err();
        assert!(err.to_string().contains("outside jump.height (200–800 px)"));
        assert!(set(&project, "player.waves.1.count", json!(99)).is_err());
        assert!(set(&project, "player.nope", json!(1)).is_err());
        assert!(set(&project, "player.maxHp", json!("lots")).is_err());
        let out = set(&project, "player.jump.height", json!(480)).unwrap();
        assert_eq!((out.before, out.after), (json!(420), json!(480)));
        let files = load_all(&project);
        let jump = files[0]
            .knobs
            .iter()
            .find(|k| k.path == "jump.height")
            .unwrap();
        assert_eq!(jump.value, json!(480));

        let file = &load_all(&project)[0];
        let json: Value =
            fsutil::read_json(&root.join(".mosim/content/config/player.json")).unwrap();
        assert_eq!(
            preset_changes(file, &json, "Easy").unwrap(),
            [("/values/maxHp".to_owned(), json!(8))]
        );
        assert!(preset_changes(file, &json, "Hard").is_err());
    }
}
