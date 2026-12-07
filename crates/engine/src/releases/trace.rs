//! The trace report (plan doc 25 Part G): every visible object in the running game counted as a
//! content node, a code site (hand-editable or computed) or untraced, with the sites listed:
//! `34 objects · 28 hand-editable · 6 computed (Level.ts:42 ×5, Hud.ts:10)`. Measured from the
//! live link's hierarchy, never estimated. The only failure is untraced objects: they mean the
//! trace is broken, never "too many computed". Saved per task next to its replay.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::PathBuf;

use mosim_index::Lang;
use mosim_index::sites::{self, CodeMap, ValueKind};
use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::shots_dir;

/// One code site and how many visible objects it made.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TraceSite {
    /// `src/scenes/Level.ts:42:5`.
    pub site: String,
    pub count: u32,
    /// Why it isn't hand-editable: `x = width / 2`.
    pub why: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TraceReport {
    /// Visible objects counted.
    pub objects: u32,
    /// Built from content files (actors, scenes, layouts).
    pub content: u32,
    /// Made by code whose position is a literal or a constant.
    pub editable: u32,
    /// Made by code whose position is computed.
    pub computed: u32,
    /// Made by code Mosim couldn't trace to a line.
    pub untraced: u32,
    /// The computed sites, most objects first.
    pub computed_sites: Vec<TraceSite>,
    /// Scenes with untraced objects.
    pub untraced_in: Vec<String>,
    #[ts(type = "number")]
    pub at: u64,
}

impl TraceReport {
    /// `34 objects · 28 hand-editable · 6 computed (Level.ts:42 ×5, Hud.ts:10)`.
    #[must_use]
    pub fn line(&self) -> String {
        let mut out = format!("{} objects", self.objects);
        if self.content > 0 {
            let _ = write!(out, " · {} from content", self.content);
        }
        let _ = write!(out, " · {} hand-editable", self.editable);
        if self.computed > 0 {
            let sites: Vec<String> = self
                .computed_sites
                .iter()
                .take(4)
                .map(|s| {
                    let short = short_site(&s.site);
                    if s.count > 1 {
                        format!("{short} ×{}", s.count)
                    } else {
                        short
                    }
                })
                .collect();
            let _ = write!(out, " · {} computed ({})", self.computed, sites.join(", "));
        }
        if self.untraced > 0 {
            let _ = write!(out, " · {} untraced", self.untraced);
        }
        out
    }
}

/// `Level.ts:42` from `src/scenes/Level.ts:42:5`.
fn short_site(site: &str) -> String {
    let mut parts = site.rsplitn(3, ':');
    let _col = parts.next();
    let line = parts.next().unwrap_or_default();
    let file = parts.next().unwrap_or(site);
    format!("{}:{line}", file.rsplit('/').next().unwrap_or(file))
}

/// The property table's code mapping for `x` and `y` of a Phaser type, from the generated
/// `phaser-props` schema (`x-code`), so Rust never repeats the table.
fn position_codes(kind: &str) -> Option<BTreeMap<String, CodeMap>> {
    static TABLE: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    let table = TABLE.get_or_init(|| {
        mosim_project::schema::SCHEMAS
            .iter()
            .find(|(n, _)| *n == "phaser-props")
            .and_then(|(_, src)| serde_json::from_str(src).ok())
            .unwrap_or(Value::Null)
    });
    let props = table.pointer(&format!("/$defs/{kind}/properties"))?;
    let mut out = BTreeMap::new();
    for p in ["x", "y"] {
        let code = props.get(p)?.get("x-code")?;
        out.insert(p.to_owned(), serde_json::from_value(code.clone()).ok()?);
    }
    Some(out)
}

/// How one code site writes its objects' position: `None` when hand-editable, else why not.
fn computed_why(
    site: &str,
    kind: &str,
    resolve: &dyn Fn(&str) -> Option<(PathBuf, String)>,
) -> Option<String> {
    let Some(codes) = position_codes(kind) else {
        return Some(format!("Mosim can't edit a {kind} by hand yet"));
    };
    let mut parts = site.rsplitn(3, ':');
    let col = parts.next().and_then(|c| c.parse().ok());
    let line = parts.next().and_then(|l| l.parse().ok());
    let path = parts.next();
    let (Some(col), Some(line), Some(path)) = (col, line, path) else {
        return Some("unreadable site".to_owned());
    };
    let Some((abs, rel)) = resolve(path) else {
        return Some(format!("{path} isn't in this project"));
    };
    let (Some(lang), Ok(text)) = (Lang::from_path(&rel), std::fs::read_to_string(abs)) else {
        return Some(format!("can't read {rel}"));
    };
    let Some(info) = sites::describe_site(lang, &text, line, col, &codes) else {
        return Some(format!("line {line} isn't a call Mosim can edit"));
    };
    info.props
        .iter()
        .find(|(_, v)| v.kind == ValueKind::Computed)
        .map(|(p, v)| format!("{p} = {}", v.text))
}

/// Measures the report from the live link's hierarchies (one per connected game). `resolve`
/// maps a path the game reports to the code file in the project.
#[must_use]
pub fn measure(
    trees: &[Vec<Value>],
    resolve: &dyn Fn(&str) -> Option<(PathBuf, String)>,
) -> TraceReport {
    let mut report = TraceReport {
        at: crate::util::now_ms(),
        ..TraceReport::default()
    };
    // Site → (Phaser type, objects).
    let mut by_site: BTreeMap<String, (String, u32)> = BTreeMap::new();
    for tree in trees {
        for node in tree {
            let kind = node.get("type").and_then(Value::as_str).unwrap_or_default();
            // `site` nodes group a site's objects; the objects are counted themselves.
            if kind == "site" || node.get("visible") == Some(&Value::Bool(false)) {
                continue;
            }
            let source = node.get("source");
            report.objects += 1;
            if source.and_then(|s| s.get("file")).is_some() {
                report.content += 1;
                continue;
            }
            let code = source
                .and_then(|s| s.get("code"))
                .and_then(Value::as_str)
                .unwrap_or("untraced");
            if let Some(scene) = code.strip_prefix("untraced") {
                report.untraced += 1;
                let scene = scene.trim_start_matches(" in ").to_owned();
                if !scene.is_empty() && !report.untraced_in.contains(&scene) {
                    report.untraced_in.push(scene);
                }
                continue;
            }
            let entry = by_site
                .entry(code.to_owned())
                .or_insert_with(|| (kind.to_owned(), 0));
            entry.1 += 1;
        }
    }
    for (site, (kind, count)) in by_site {
        match computed_why(&site, &kind, resolve) {
            None => report.editable += count,
            Some(why) => {
                report.computed += count;
                report.computed_sites.push(TraceSite { site, count, why });
            }
        }
    }
    report
        .computed_sites
        .sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.site.cmp(&b.site)));
    report
}

/// Saves the report for a task (shown on its card).
pub fn save(project: &Project, task: &str, report: &TraceReport) -> std::io::Result<()> {
    let dir = shots_dir(project, task);
    std::fs::create_dir_all(&dir)?;
    fsutil::write_json(&dir.join("trace.json"), report).map_err(std::io::Error::other)
}

/// The task's last trace report, if any.
#[must_use]
pub fn last(project: &Project, task: &str) -> Option<TraceReport> {
    fsutil::read_json(&shots_dir(project, task).join("trace.json")).ok()
}

/// The A9 measurement row (doc 25) for one task: what its sessions recorded and its last trace
/// report. Unrecorded values say "not measured".
#[must_use]
pub fn measure_row(project: &Project, task: &super::Task, arm: &str) -> String {
    let records: Vec<_> = task
        .sessions
        .iter()
        .filter_map(|s| crate::sessions::load(project, s).ok())
        .collect();
    let mut tokens = crate::sessions::harness::Usage::default();
    let (mut turns, mut cost) = (0u32, 0f64);
    for r in &records {
        tokens.add(r.tokens);
        turns += r.turns;
        cost += r.cost;
    }
    let trace = last(project, &task.id).map_or_else(|| "not measured".to_owned(), |t| t.line());
    format!(
        "| {} | {arm} | {} | {turns} | {} in · {} out · {} cached | ${cost:.2} | {trace} |",
        task.title,
        records.len(),
        tokens.input,
        tokens.output,
        tokens.cache_read,
    )
}

/// The header for [`measure_row`] rows.
pub const MEASURE_HEADER: &str =
    "| Task | Arm | Sessions | Turns | Tokens | Cost | Trace |\n|---|---|---|---|---|---|---|";

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn counts_content_code_and_untraced() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("src")).unwrap();
        std::fs::write(
            dir.path().join("src/Level.ts"),
            "export function f(s, w) {\n  s.add.image(640, 288, 'dino');\n  for (let i = 0; i < 2; i++) s.add.image(w / 2, 10, 'coin');\n}\n",
        )
        .unwrap();
        let root = dir.path().to_path_buf();
        let resolve = move |p: &str| {
            let abs = root.join(p);
            abs.is_file().then(|| (abs, p.to_owned()))
        };
        let tree = vec![
            json!({ "id": "a", "type": "Image", "visible": true,
                    "source": { "file": "scenes/a.scene.json", "pointer": "/root" } }),
            json!({ "id": "b", "type": "Image", "visible": true,
                    "source": { "code": "src/Level.ts:2:3" } }),
            json!({ "id": "s", "type": "site", "visible": true,
                    "source": { "code": "src/Level.ts:3:31" } }),
            json!({ "id": "c1", "type": "Image", "visible": true, "parent": "s",
                    "source": { "code": "src/Level.ts:3:31" } }),
            json!({ "id": "c2", "type": "Image", "visible": true, "parent": "s",
                    "source": { "code": "src/Level.ts:3:31" } }),
            json!({ "id": "d", "type": "Text", "visible": true,
                    "source": { "code": "untraced in Level" } }),
            json!({ "id": "e", "type": "Image", "visible": false,
                    "source": { "code": "src/Level.ts:2:3" } }),
        ];
        let r = measure(&[tree], &resolve);
        assert_eq!(
            (r.objects, r.content, r.editable, r.computed, r.untraced),
            (5, 1, 1, 2, 1)
        );
        assert_eq!(r.computed_sites[0].why, "x = w / 2");
        assert_eq!(r.untraced_in, vec!["Level"]);
        assert_eq!(
            r.line(),
            "5 objects · 1 from content · 1 hand-editable · 2 computed (Level.ts:3 ×2) · 1 untraced"
        );
    }
}
