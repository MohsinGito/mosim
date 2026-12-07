//! App sources (doc 15, I3/I6): unpack, engine detect, decoder plugins.
//!
//! Same shape as `Harness`: every engine is one [`Decoder`] in its own file and one line in
//! [`all`]; nothing else knows an engine. A decoder detects its engine from the unpacked file
//! names and first bytes (never the file name alone) and lists its steps. Each step writes into
//! `raw/<plugin>/` (tables as `tables/<name>.json` row lists, a `<step>.report.json`) and is
//! stamped, so a re-scan skips what is done. What every engine ends with is the same, so the agent
//! side never changes: `index/tables.db`, `digests/`, `media/`.
//!
//! The app is untrusted: it is unzipped and parsed, never installed or run. Tools get paths as
//! arguments; Python decoders run with `-I` in the research venv.

pub mod cocos;
pub mod generic;
pub mod godot;
pub mod python;
pub mod unity;
pub mod unpack;
pub mod unreal;
pub mod web;

use std::collections::BTreeMap;
use std::io::Read as _;
use std::path::{Path, PathBuf};

use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::sources::{SourceStep, StepStatus};
use crate::stamp;

/// The unpacked files of an app: the folder and every file in it, relative, with `/`.
#[derive(Debug, Clone)]
pub struct Listing {
    pub root: PathBuf,
    pub files: Vec<String>,
}

impl Listing {
    #[must_use]
    pub fn new(root: &Path) -> Self {
        let mut files: Vec<String> = stamp::walk(root)
            .iter()
            .filter_map(|p| p.strip_prefix(root).ok())
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .collect();
        files.sort();
        Self {
            root: root.to_path_buf(),
            files,
        }
    }

    /// Whether any file's path matches.
    pub fn any(&self, f: impl Fn(&str) -> bool) -> bool {
        self.files.iter().any(|p| f(p))
    }

    /// Files whose path matches.
    pub fn matching(&self, f: impl Fn(&str) -> bool) -> Vec<&str> {
        self.files
            .iter()
            .filter(|p| f(p))
            .map(String::as_str)
            .collect()
    }

    #[must_use]
    pub fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    /// The first `n` bytes of a file.
    #[must_use]
    pub fn head(&self, rel: &str, n: usize) -> Vec<u8> {
        let mut buf = vec![0; n];
        let got = std::fs::File::open(self.path(rel))
            .and_then(|mut f| f.read(&mut buf))
            .unwrap_or(0);
        buf.truncate(got);
        buf
    }
}

/// Lower-case extension of a path (`assets/a.PNG` → `png`).
#[must_use]
pub fn ext(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default()
}

/// What a decoder found the app to be.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Detected {
    /// The plugin id (`unity`, `cocos`…).
    pub plugin: String,
    /// Shown on Scan: `Unity 2022.3.10f1 IL2CPP`.
    pub label: String,
    /// What else it uses: `HybridCLR`, `Luban tables`, `YooAsset`, `Wwise`.
    #[serde(default)]
    pub traits: Vec<String>,
}

impl Detected {
    #[must_use]
    pub fn has(&self, t: &str) -> bool {
        self.traits.iter().any(|x| x == t)
    }
}

/// A format the app has that no step decoded, with the reader Mosim found for it (if any).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct NotDecoded {
    pub format: String,
    pub files: u64,
    /// The code that reads it (`FBPLReader.Load`), or the tool that would.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reader: Option<String>,
    pub why: String,
}

/// One table's decode: rows read and bytes left over (0 when it decoded cleanly).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Coverage {
    pub table: String,
    pub rows: u64,
    pub bytes_left: u64,
    pub ok: bool,
}

/// An animation clip with measured timing (UI clips feed the Feel reference).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Clip {
    pub name: String,
    /// Milliseconds.
    pub duration: f64,
    /// Scale keys as `0.7→1.023→1.0`, when it animates scale.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub curve: Option<String>,
    /// Where it was read (`anim/clips/UIDialog_Show`).
    pub cite: String,
}

/// What a step (or a whole plugin) found. Steps write one each; Scan merges them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Report {
    /// `sprites`, `textures`, `audio`, `video`, `fonts`, `ui_screens`, `popups`, `ui_clips`,
    /// `effects`, `scripts`, `prefabs`, `scenes`, `atlases`.
    #[serde(default)]
    pub counts: BTreeMap<String, u64>,
    /// Formats it read, so the generic sweep doesn't list them as not decoded.
    #[serde(default)]
    pub handled: Vec<String>,
    #[serde(default)]
    pub not_decoded: Vec<NotDecoded>,
    #[serde(default)]
    pub coverage: Vec<Coverage>,
    /// Sample images (source-relative) for contact sheets.
    #[serde(default)]
    pub images: Vec<String>,
    #[serde(default)]
    pub clips: Vec<Clip>,
    #[serde(default)]
    pub notes: Vec<String>,
    /// Tools ([`crate::tools`] ids) the step couldn't run without.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(skip)]
    pub needs: Vec<String>,
}

impl Report {
    /// A step skipped for want of a tool.
    #[must_use]
    pub fn needs(tool: &str) -> Self {
        Self {
            needs: vec![tool.to_owned()],
            ..Self::default()
        }
    }

    pub fn count(&mut self, key: &str, n: u64) {
        if n > 0 {
            *self.counts.entry(key.to_owned()).or_default() += n;
        }
    }

    pub fn merge(&mut self, other: Self) {
        for (k, v) in other.counts {
            *self.counts.entry(k).or_default() += v;
        }
        self.handled.extend(other.handled);
        self.not_decoded.extend(other.not_decoded);
        self.coverage.extend(other.coverage);
        self.images.extend(other.images);
        self.clips.extend(other.clips);
        self.notes.extend(other.notes);
        self.needs.extend(other.needs);
    }
}

/// Where a step runs.
pub struct Ctx<'a> {
    /// `.mosim/reference/<id>/`.
    pub source: &'a Path,
    pub files: &'a Listing,
    /// `.mosim/reference/<id>/raw/<plugin>/`.
    pub out: PathBuf,
    pub detected: &'a Detected,
}

impl Ctx<'_> {
    /// `raw/<plugin>/tables/`: where a step puts the tables it decoded.
    #[must_use]
    pub fn tables(&self) -> PathBuf {
        self.out.join("tables")
    }

    /// Source-relative path of a file under the source folder.
    #[must_use]
    pub fn rel(&self, path: &Path) -> String {
        path.strip_prefix(self.source)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/")
    }

    /// `raw/<other plugin>/`.
    #[must_use]
    pub fn raw(&self, plugin: &str) -> PathBuf {
        self.source.join("raw").join(plugin)
    }
}

/// How a step ended.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// Ran: a short detail line and what it found.
    Done(String, Report),
    /// Couldn't run here (a tool missing, nothing for it); says what to do.
    Skip(String, Report),
    Failed(String),
}

/// One tool step of a decoder.
pub struct Step {
    pub name: &'static str,
    /// Bump when the step's output changes, so stamps re-run it.
    pub version: &'static str,
    pub run: fn(&Ctx<'_>) -> Outcome,
}

/// An engine decoder: detect by entry names and magic bytes, then a list of steps.
pub trait Decoder: Send + Sync {
    fn id(&self) -> &'static str;
    fn detect(&self, files: &Listing) -> Option<Detected>;
    fn steps(&self, detected: &Detected) -> Vec<Step>;
}

/// Every decoder; `generic` is the fallback and always runs (last, so it can skip what the
/// engine plugins handled).
#[must_use]
pub fn all() -> Vec<&'static dyn Decoder> {
    vec![
        &unity::UNITY,
        &cocos::COCOS,
        &godot::GODOT,
        &unreal::UNREAL,
        &web::WEB,
        &generic::GENERIC,
    ]
}

/// Engine label for Scan: the engine plugins found, joined (`Unity IL2CPP · Luban tables`).
#[must_use]
pub fn engine_label(found: &[Detected]) -> String {
    let main: Vec<String> = found
        .iter()
        .filter(|d| d.plugin != "generic")
        .map(|d| {
            if d.traits.is_empty() {
                d.label.clone()
            } else {
                format!("{} + {}", d.label, d.traits.join(" · "))
            }
        })
        .collect();
    if main.is_empty() {
        "Unknown engine (assets and data files only)".to_owned()
    } else {
        main.join(" · ")
    }
}

/// The result of scanning an app's files.
#[derive(Debug, Clone, Default)]
pub struct AppScan {
    pub detected: Vec<Detected>,
    pub steps: Vec<SourceStep>,
    pub report: Report,
}

/// Runs every detected decoder's steps over unpacked files.
#[must_use]
pub fn decode(source: &Path, files: &Listing) -> AppScan {
    let mut scan = AppScan::default();
    // Inputs of every step: the unpacked files and the user's curation.
    let print = stamp::fingerprint(&[files.root.clone(), source.join("overrides.json")]);
    let raw = source.join("raw");
    for decoder in all() {
        let Some(detected) = decoder.detect(files) else {
            continue;
        };
        let out = source.join("raw").join(decoder.id());
        // Once a step runs again, the steps after it (which read its output) do too.
        let mut forced = false;
        for step in decoder.steps(&detected) {
            let cx = Ctx {
                source,
                files,
                out: out.clone(),
                detected: &detected,
            };
            let name = format!("{}: {}", decoder.id(), step.name);
            let key = format!("{}.{}", decoder.id(), step.name);
            let report_path = out.join(format!("{}.report.json", step.name.replace(' ', "-")));
            let stamped = if forced {
                None
            } else {
                stamp::current(&raw, &key, step.version, print)
            };
            let (status, detail, report) = if let Some(s) = stamped {
                (
                    StepStatus::Ok,
                    s.detail,
                    fsutil::read_json::<Report>(&report_path).unwrap_or_default(),
                )
            } else {
                forced = true;
                let started = std::time::Instant::now();
                let outcome = (step.run)(&cx);
                tracing::debug!(step = %name, ms = started.elapsed().as_millis(), "intake step");
                match outcome {
                    Outcome::Done(detail, report) => {
                        let _ = fsutil::write_json(&report_path, &report);
                        stamp::write(
                            &raw,
                            &stamp::Stamp {
                                step: key,
                                version: step.version.to_owned(),
                                inputs: print,
                                ok: true,
                                detail: detail.clone(),
                                at: mosim_engine::sessions::now(),
                            },
                        );
                        (StepStatus::Ok, detail, report)
                    }
                    Outcome::Skip(why, report) => (StepStatus::Skipped, why, report),
                    Outcome::Failed(why) => (StepStatus::Failed, why, Report::default()),
                }
            };
            scan.steps.push(SourceStep {
                name,
                status,
                detail: (!detail.is_empty()).then_some(detail),
                needs: report.needs.clone(),
            });
            scan.report.merge(report);
        }
        scan.detected.push(detected);
    }
    // A format an engine plugin read isn't "not decoded" because the sweep saw it too.
    let handled: Vec<String> = scan.report.handled.clone();
    scan.report
        .not_decoded
        .retain(|n| !handled.iter().any(|h| h == &n.format));
    scan
}

/// Runs a command with a time limit, returning stdout or a short reason. Stdin is closed and
/// nothing from the app is on the command line except paths.
pub fn run_tool(
    cmd: &mut std::process::Command,
    timeout: std::time::Duration,
) -> std::result::Result<String, String> {
    let ran = run_capture(cmd, timeout, None)?;
    if ran.code == Some(0) {
        Ok(ran.stdout)
    } else {
        Err(ran.tail())
    }
}

/// What a tool run gave: its exit code (`None` when killed by a signal) and its output.
#[derive(Debug, Clone, Default)]
pub struct Ran {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl Ran {
    /// The last few non-empty lines of stderr then stdout, clipped: the reason it failed.
    #[must_use]
    pub fn tail(&self) -> String {
        let lines: Vec<&str> = self
            .stderr
            .lines()
            .chain(self.stdout.lines())
            .filter(|l| !l.trim().is_empty())
            .collect();
        let tail = lines[lines.len().saturating_sub(3)..].join(" / ");
        crate::sources::clip(if tail.is_empty() { "failed" } else { &tail }, 300)
    }
}

/// Runs a command with a time limit and returns its exit code and output, whatever the code.
/// `stdin` is written to it (then closed) when given; else stdin is closed. `Err` only when it
/// couldn't start or ran out of time (then it is killed).
pub fn run_capture(
    cmd: &mut std::process::Command,
    timeout: std::time::Duration,
    stdin: Option<&[u8]>,
) -> std::result::Result<Ran, String> {
    use std::io::Write as _;
    use std::process::Stdio;
    let mut child = cmd
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    if let (Some(bytes), Some(mut pipe)) = (stdin, child.stdin.take()) {
        // Small inputs (a form body): written whole, then closed so the tool sees EOF.
        let _ = pipe.write_all(bytes);
    }
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let out_reader = std::thread::spawn(move || {
        let mut s = Vec::new();
        if let Some(o) = stdout.as_mut() {
            let _ = o.read_to_end(&mut s);
        }
        s
    });
    let err_reader = std::thread::spawn(move || {
        let mut s = Vec::new();
        if let Some(e) = stderr.as_mut() {
            let _ = e.read_to_end(&mut s);
        }
        s
    });
    let started = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("timed out after {} s", timeout.as_secs()));
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(50)),
            Err(e) => return Err(e.to_string()),
        }
    };
    Ok(Ran {
        code: status.code(),
        stdout: String::from_utf8_lossy(&out_reader.join().unwrap_or_default()).into_owned(),
        stderr: String::from_utf8_lossy(&err_reader.join().unwrap_or_default()).into_owned(),
    })
}

/// Writes a decoded table as a JSON list of rows.
pub fn write_table(dir: &Path, name: &str, rows: &[serde_json::Value]) -> std::io::Result<()> {
    let safe: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.') {
                c
            } else {
                '_'
            }
        })
        .take(120)
        .collect();
    std::fs::create_dir_all(dir)?;
    let text = serde_json::to_vec(rows).map_err(std::io::Error::other)?;
    std::fs::write(dir.join(format!("{safe}.json")), text)
}

/// Rows from JSON text: a list of objects, a list of lists (columns `c0…`), an object holding
/// exactly one such list, or an object of objects keyed by id. `None` for anything else.
#[must_use]
pub fn rows_of_json(value: &serde_json::Value) -> Option<Vec<serde_json::Value>> {
    use serde_json::Value;
    let is_rows = |v: &Vec<Value>| {
        v.len() >= 2
            && (v.iter().take(20).all(Value::is_object) || v.iter().take(20).all(Value::is_array))
    };
    let normalize = |v: &Vec<Value>| -> Vec<Value> {
        v.iter()
            .map(|r| match r {
                Value::Array(cells) => Value::Object(
                    cells
                        .iter()
                        .enumerate()
                        .map(|(i, c)| (format!("c{i}"), c.clone()))
                        .collect(),
                ),
                other => other.clone(),
            })
            .collect()
    };
    match value {
        Value::Array(v) if is_rows(v) => Some(normalize(v)),
        Value::Object(map) => {
            let lists: Vec<&Vec<Value>> = map
                .values()
                .filter_map(Value::as_array)
                .filter(|v| is_rows(v) && v.iter().take(20).all(Value::is_object))
                .collect();
            if lists.len() == 1 {
                return Some(normalize(lists[0]));
            }
            // `{ "1001": { "name": … }, "1002": { … } }`: a table keyed by id.
            if map.len() >= 3
                && map.values().take(20).all(Value::is_object)
                && map
                    .values()
                    .take(20)
                    .filter_map(Value::as_object)
                    .map(serde_json::Map::len)
                    .min()
                    .unwrap_or(0)
                    >= 2
            {
                let keys: Vec<Vec<&String>> = map
                    .values()
                    .take(5)
                    .filter_map(Value::as_object)
                    .map(|o| o.keys().collect())
                    .collect();
                let same = keys.windows(2).all(|w| {
                    let shared = w[0].iter().filter(|k| w[1].contains(k)).count();
                    shared * 2 >= w[0].len().max(1)
                });
                if same {
                    return Some(
                        map.iter()
                            .map(|(k, v)| {
                                let mut row = serde_json::Map::new();
                                row.insert("key".to_owned(), Value::String(k.clone()));
                                if let Some(o) = v.as_object() {
                                    for (c, x) in o {
                                        row.insert(c.clone(), x.clone());
                                    }
                                }
                                Value::Object(row)
                            })
                            .collect(),
                    );
                }
            }
            None
        }
        _ => None,
    }
}

/// Rows from CSV or TSV text with a header row (quoted cells handled).
#[must_use]
pub fn rows_of_csv(text: &str) -> Option<Vec<serde_json::Value>> {
    let mut lines = text.lines().filter(|l| !l.trim().is_empty());
    let head = lines.next()?;
    let sep = if head.matches('\t').count() > head.matches(',').count() {
        '\t'
    } else {
        ','
    };
    let header = split_csv(head, sep);
    if header.len() < 2
        || header
            .iter()
            .any(|h| h.trim().is_empty() && header.len() < 3)
    {
        return None;
    }
    let mut rows = Vec::new();
    for line in lines {
        let cells = split_csv(line, sep);
        if cells.len() != header.len() {
            // Not a clean table (multi-line cells, prose): don't guess.
            if rows.len() < 2 {
                return None;
            }
            continue;
        }
        rows.push(serde_json::Value::Object(
            header
                .iter()
                .zip(cells)
                .map(|(h, c)| (h.trim().to_owned(), cell_value(&c)))
                .collect(),
        ));
    }
    (rows.len() >= 2).then_some(rows)
}

fn split_csv(line: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                cur.push('"');
                chars.next();
            }
            '"' => quoted = !quoted,
            c if c == sep && !quoted => out.push(std::mem::take(&mut cur)),
            c => cur.push(c),
        }
    }
    out.push(cur);
    out
}

/// A CSV cell as a JSON number when it is one, else a string.
fn cell_value(c: &str) -> serde_json::Value {
    let t = c.trim();
    if let Ok(i) = t.parse::<i64>() {
        return i.into();
    }
    if t.contains('.')
        && let Ok(f) = t.parse::<f64>()
        && f.is_finite()
    {
        return f.into();
    }
    serde_json::Value::String(t.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rows_come_from_any_table_shape() {
        assert_eq!(
            rows_of_json(&json!([{"id":1,"g":5},{"id":2,"g":9}]))
                .unwrap()
                .len(),
            2
        );
        let keyed =
            rows_of_json(&json!({"a":{"hp":1,"atk":2},"b":{"hp":3,"atk":4},"c":{"hp":5,"atk":6}}))
                .unwrap();
        assert_eq!(keyed[0]["key"], "a");
        let cols = rows_of_json(&json!([[1, "x"], [2, "y"]])).unwrap();
        assert_eq!(cols[1]["c1"], "y");
        assert!(rows_of_json(&json!({"name":"x","version":2})).is_none());
        let csv = rows_of_csv("id,name,price\n1,\"Sword, big\",100\n2,Shield,2.5\n").unwrap();
        assert_eq!(csv[0]["name"], "Sword, big");
        assert_eq!(csv[1]["price"], 2.5);
        assert!(rows_of_csv("just some prose\nnothing here").is_none());
    }
}
