//! Run (plan doc 09): sections the game defines in data. View specs rendered with Mosim's
//! widgets, adapters Mosim runs (no agent, no tokens), actions that preview before they apply,
//! `mosim ops check`, `mosim section new`, and the stats figures on the Roadmap.

pub mod adapter;
pub mod view;

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::io::Write as _;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::sections::{Registry, Section, SectionGroup};
use crate::util::now_ms;
use adapter::Mode;
pub use view::{ViewSpec, Widget, WidgetType};

/// Default seconds before a view's data is fetched again.
pub const DEFAULT_REFRESH: u32 = 60;

/// One view file of a section.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ViewEntry {
    pub id: String,
    /// Project-relative.
    pub path: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spec: Option<ViewSpec>,
    /// Why it can't be shown, or what is wrong in it.
    pub problems: Vec<String>,
    /// A page the agent designed (`views/<id>.html`), shown as it is instead of from a spec.
    #[serde(default)]
    pub page: bool,
}

/// An adapter file and what static reading finds in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AdapterInfo {
    /// Project-relative.
    pub path: String,
    pub exists: bool,
    pub exports: Vec<String>,
    /// Hash of the adapter and the files it imports.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
}

/// A section with views (built-in Run sections and every game section).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RunSection {
    pub id: String,
    pub name: String,
    pub description: String,
    pub icon: String,
    pub group: SectionGroup,
    pub builtin: bool,
    /// Project-relative folder (`.mosim/sections/liveops`).
    pub dir: String,
    pub adapter: AdapterInfo,
    pub views: Vec<ViewEntry>,
    /// `ideas.md`: panels the game wants but has no data for yet.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ideas: Option<String>,
    /// JSON Schemas in `schema/` (project-relative), e.g. for the catalog's `extra`.
    pub schemas: Vec<String>,
    pub refresh: u32,
}

/// `.mosim/content/ops/<id>.json`: config the game reads, edited as a form when it has a schema.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct OpsConfig {
    pub id: String,
    /// Project-relative.
    pub path: String,
    /// The `<id>.schema.json` beside it, if any.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    /// Title from the schema.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// Topic `project/<id>/run`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RunState {
    pub sections: Vec<RunSection>,
    pub configs: Vec<OpsConfig>,
    /// `.mosim/adapters/stats.ts`, when the game has one (the Roadmap's figures).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stats: Option<AdapterInfo>,
    /// `node 22.15.0 (sandboxed)`, or none when no runtime is installed.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime: Option<String>,
}

fn rel(project: &Project, path: &std::path::Path) -> String {
    project
        .relative(path)
        .unwrap_or_else(|| path.display().to_string())
}

/// Reads an adapter without running it.
#[must_use]
pub fn adapter_info(project: &Project, path: &str) -> AdapterInfo {
    let file = project.resolve(path).ok().filter(|p| p.is_file());
    AdapterInfo {
        path: path.to_owned(),
        exists: file.is_some(),
        exports: file
            .as_ref()
            .and_then(|f| std::fs::read_to_string(f).ok())
            .map(|s| adapter::exports(&s))
            .unwrap_or_default(),
        hash: adapter::code_hash(project, path),
    }
}

fn sorted_files(dir: &std::path::Path, suffix: &str) -> Vec<std::path::PathBuf> {
    let mut files: Vec<_> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.is_file()
                        && p.file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| n.ends_with(suffix))
                })
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    files
}

/// The views of a section, in `section.json` order, then any other view files by name.
#[must_use]
pub fn views(project: &Project, section: &Section) -> Vec<ViewEntry> {
    let dir = project
        .sections_dir()
        .join(&section.manifest.id)
        .join("views");
    let adapter = adapter_info(project, &section.manifest.adapter_path());
    let mut ids: Vec<String> = section.manifest.views.clone();
    let mut files = sorted_files(&dir, ".json");
    files.extend(sorted_files(&dir, ".html"));
    for file in files {
        if let Some(id) = file.file_stem().and_then(|s| s.to_str()) {
            if !ids.iter().any(|i| i == id) {
                ids.push(id.to_owned());
            }
        }
    }
    ids.into_iter()
        .map(|id| {
            let path = dir.join(format!("{id}.json"));
            let html = dir.join(format!("{id}.html"));
            if !path.is_file() && html.is_file() {
                return ViewEntry {
                    path: rel(project, &html),
                    id,
                    spec: None,
                    problems: Vec::new(),
                    page: true,
                };
            }
            let rel_path = rel(project, &path);
            if !path.is_file() {
                return ViewEntry {
                    problems: vec![format!(
                        "section.json lists view {id:?} but {rel_path} does not exist"
                    )],
                    id,
                    path: rel_path,
                    spec: None,
                    page: false,
                };
            }
            let parsed = fsutil::read_json::<Value>(&path)
                .map_err(|e| e.to_string())
                .and_then(|v| serde_json::from_value::<ViewSpec>(v).map_err(|e| e.to_string()));
            match parsed {
                Ok(spec) => {
                    let mut problems = view::problems(&spec, &id);
                    if adapter.exists {
                        for (_, func, _, _) in view::functions(&spec) {
                            if !adapter::is_exported(&adapter.exports, func) {
                                problems
                                    .push(format!("{func} is not exported by {}", adapter.path));
                            }
                        }
                    } else if !view::functions(&spec).is_empty() {
                        problems.push(format!(
                            "the view calls functions but {} does not exist",
                            adapter.path
                        ));
                    }
                    for w in spec.widgets.values() {
                        if let Some(file) = &w.file {
                            if !project.resolve(file).is_ok_and(|p| p.is_file()) {
                                problems.push(format!("file {file} does not exist"));
                            }
                        }
                    }
                    ViewEntry {
                        id,
                        path: rel_path,
                        spec: Some(spec),
                        problems,
                        page: false,
                    }
                }
                Err(err) => ViewEntry {
                    id,
                    path: rel_path,
                    spec: None,
                    problems: vec![err],
                    page: false,
                },
            }
        })
        .collect()
}

fn run_section(project: &Project, section: &Section) -> RunSection {
    let m = &section.manifest;
    let dir = project.sections_dir().join(&m.id);
    RunSection {
        id: m.id.clone(),
        name: m.name.clone(),
        description: m.description.clone(),
        icon: m.icon.clone(),
        group: m.group,
        builtin: section.builtin,
        dir: rel(project, &dir),
        adapter: adapter_info(project, &m.adapter_path()),
        views: views(project, section),
        ideas: std::fs::read_to_string(dir.join("ideas.md")).ok(),
        schemas: sorted_files(&dir.join("schema"), ".json")
            .iter()
            .map(|p| rel(project, p))
            .collect(),
        refresh: m.refresh.unwrap_or(DEFAULT_REFRESH),
    }
}

/// Whether a section belongs on the Run side: built-in Run sections and game sections.
fn has_views(project: &Project, section: &Section) -> bool {
    !section.builtin
        || section.manifest.group == SectionGroup::Run
        || project
            .sections_dir()
            .join(&section.manifest.id)
            .join("views")
            .is_dir()
}

/// The `.mosim/content/ops/*.json` configs and their schemas.
#[must_use]
pub fn configs(project: &Project) -> Vec<OpsConfig> {
    let dir = project.content_dir().join("ops");
    sorted_files(&dir, ".json")
        .into_iter()
        .filter(|p| {
            !p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(".schema.json"))
        })
        .filter_map(|p| {
            let id = p.file_stem()?.to_str()?.to_owned();
            let schema = dir.join(format!("{id}.schema.json"));
            let title = fsutil::read_json::<Value>(&schema)
                .ok()
                .and_then(|s| s.get("title").and_then(Value::as_str).map(str::to_owned));
            Some(OpsConfig {
                path: rel(project, &p),
                schema: schema.is_file().then(|| rel(project, &schema)),
                title,
                id,
            })
        })
        .collect()
}

/// The `run` topic.
#[must_use]
pub fn state(project: &Project, registry: &Registry) -> RunState {
    let stats = adapter_info(project, STATS_ADAPTER);
    RunState {
        sections: registry
            .all()
            .iter()
            .filter(|s| has_views(project, s))
            .map(|s| run_section(project, s))
            .collect(),
        configs: configs(project),
        stats: stats.exists.then_some(stats),
        runtime: adapter::runtime().map(adapter::Runtime::label),
    }
}

// ---------------------------------------------------------------------------------------------
// Calls, cached.

/// The Roadmap's figures (doc 09 · Stats).
pub const STATS_ADAPTER: &str = ".mosim/adapters/stats.ts";

/// The adapter a section's views call. `stats` is the Roadmap's figures adapter.
#[must_use]
pub fn adapter_for(registry: &Registry, section: &str) -> String {
    match registry.get(section) {
        Some(s) => s.manifest.adapter_path(),
        None if section == "stats" => STATS_ADAPTER.to_owned(),
        None => format!(".mosim/adapters/{section}.ts"),
    }
}

/// A function's result, fresh or from the cache.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CallResult {
    #[ts(type = "unknown")]
    pub value: Value,
    /// When it was computed (ms since the epoch).
    pub at: f64,
    pub ms: u32,
    pub cached: bool,
    pub logs: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct CacheEntry {
    hash: String,
    at: f64,
    ms: u32,
    value: Value,
}

fn cache_path(project: &Project, section: &str, func: &str, args: &Value) -> std::path::PathBuf {
    let key = adapter::fnv(format!("{func}\u{0}{args}").as_bytes());
    project
        .local_dir()
        .join("cache/run")
        .join(crate::util::slug(section))
        .join(format!("{func}-{key:016x}.json"))
}

/// Runs a read function, or returns its cached result when it is younger than `max_age`
/// seconds and the adapter code is unchanged. Blocking.
pub fn call(
    project: &Project,
    registry: &Registry,
    section: &str,
    func: &str,
    args: &Value,
    max_age: u32,
) -> Result<CallResult> {
    let adapter = adapter_for(registry, section);
    let hash = adapter::code_hash(project, &adapter)
        .ok_or_else(|| Error::NotFound(format!("adapter {adapter}")))?;
    let path = cache_path(project, section, func, args);
    #[allow(clippy::cast_precision_loss)]
    let now = now_ms() as f64;
    if max_age > 0 {
        if let Ok(entry) = fsutil::read_json::<CacheEntry>(&path) {
            if entry.hash == hash && now - entry.at < f64::from(max_age) * 1000.0 {
                return Ok(CallResult {
                    value: entry.value,
                    at: entry.at,
                    ms: entry.ms,
                    cached: true,
                    logs: Vec::new(),
                });
            }
        }
    }
    let out = adapter::run(project, &adapter, func, args, Mode::Read, adapter::TIMEOUT)?;
    let entry = CacheEntry {
        hash,
        at: now,
        ms: out.ms,
        value: out.value,
    };
    if let Err(err) = fsutil::write_json(&path, &entry) {
        tracing::debug!(%err, "could not cache an adapter result");
    }
    Ok(CallResult {
        value: entry.value,
        at: now,
        ms: out.ms,
        cached: false,
        logs: out.logs,
    })
}

// ---------------------------------------------------------------------------------------------
// Actions: preview (dry run) → the user confirms → apply. Every apply is logged.

/// A dry run's result.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ActionPreview {
    /// Hand this back to apply the same call.
    pub id: String,
    pub section: String,
    #[serde(rename = "fn")]
    pub func: String,
    #[ts(type = "Record<string, unknown>")]
    pub args: Value,
    /// What the function says would change.
    #[ts(type = "unknown")]
    pub preview: Value,
    pub ms: u32,
    pub logs: Vec<String>,
}

/// One line of `.mosim/local/ops/actions.jsonl`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ActionLog {
    pub at: f64,
    pub section: String,
    #[serde(rename = "fn")]
    pub func: String,
    #[ts(type = "Record<string, unknown>")]
    pub args: Value,
    #[ts(type = "unknown")]
    pub preview: Value,
    #[ts(type = "unknown")]
    pub result: Value,
    pub ok: bool,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub ms: u32,
}

/// Runs an action as a dry run. Blocking.
pub fn preview(
    project: &Project,
    registry: &Registry,
    section: &str,
    func: &str,
    args: &Value,
) -> Result<ActionPreview> {
    let adapter = adapter_for(registry, section);
    let out = adapter::run(
        project,
        &adapter,
        func,
        args,
        Mode::Preview,
        adapter::TIMEOUT,
    )?;
    let id = format!(
        "{:016x}",
        adapter::fnv(format!("{}{section}{func}{args}", now_ms()).as_bytes())
    );
    Ok(ActionPreview {
        id,
        section: section.to_owned(),
        func: func.to_owned(),
        args: args.clone(),
        preview: out.value,
        ms: out.ms,
        logs: out.logs,
    })
}

fn actions_log(project: &Project) -> std::path::PathBuf {
    project.local_dir().join("ops/actions.jsonl")
}

/// Applies a previewed action and logs it, whether it worked or not. Only the UI calls this,
/// after the user confirmed a preview; agents have no way to. Blocking.
pub fn apply(project: &Project, registry: &Registry, previewed: &ActionPreview) -> ActionLog {
    let adapter = adapter_for(registry, &previewed.section);
    let result = adapter::run(
        project,
        &adapter,
        &previewed.func,
        &previewed.args,
        Mode::Apply,
        adapter::TIMEOUT,
    );
    #[allow(clippy::cast_precision_loss)]
    let at = now_ms() as f64;
    let entry = match result {
        Ok(out) => ActionLog {
            at,
            section: previewed.section.clone(),
            func: previewed.func.clone(),
            args: previewed.args.clone(),
            preview: previewed.preview.clone(),
            result: out.value,
            ok: true,
            error: None,
            ms: out.ms,
        },
        Err(err) => ActionLog {
            at,
            section: previewed.section.clone(),
            func: previewed.func.clone(),
            args: previewed.args.clone(),
            preview: previewed.preview.clone(),
            result: Value::Null,
            ok: false,
            error: Some(err.to_string()),
            ms: 0,
        },
    };
    let path = actions_log(project);
    let written = std::fs::create_dir_all(path.parent().unwrap_or(&path))
        .and_then(|()| {
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)
        })
        .and_then(|mut f| writeln!(f, "{}", serde_json::to_string(&entry).unwrap_or_default()));
    if let Err(err) = written {
        tracing::warn!(%err, "could not log an applied action");
    }
    entry
}

/// The last `limit` applied actions, newest first.
#[must_use]
pub fn recent_actions(project: &Project, limit: usize) -> Vec<ActionLog> {
    let text = std::fs::read_to_string(actions_log(project)).unwrap_or_default();
    text.lines()
        .rev()
        .filter_map(|l| serde_json::from_str(l).ok())
        .take(limit)
        .collect()
}

// ---------------------------------------------------------------------------------------------
// `mosim ops check`: every view's functions run and return what their widget shows.

/// One function's check.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FnCheck {
    pub view: String,
    pub widget: String,
    #[serde(rename = "fn")]
    pub func: String,
    /// Actions run as a dry run only.
    pub action: bool,
    pub ok: bool,
    pub ms: u32,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// `mosim ops check` for one section.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct OpsCheck {
    pub section: String,
    pub adapter: String,
    /// Problems found without running anything (view files, refs, exports).
    pub problems: Vec<String>,
    pub functions: Vec<FnCheck>,
}

impl OpsCheck {
    #[must_use]
    pub fn ok(&self) -> bool {
        self.problems.is_empty() && self.functions.iter().all(|f| f.ok)
    }
}

/// Checks one section's views and runs every function they call (actions as dry runs, row
/// actions with the table's first row). Blocking.
pub fn check(project: &Project, registry: &Registry, section_id: &str) -> Result<OpsCheck> {
    let section = registry
        .get(section_id)
        .ok_or_else(|| Error::NotFound(format!("section {section_id}")))?;
    let adapter = section.manifest.adapter_path();
    let entries = views(project, section);
    let mut report = OpsCheck {
        section: section_id.to_owned(),
        adapter: adapter.clone(),
        problems: Vec::new(),
        functions: Vec::new(),
    };
    for entry in &entries {
        for p in &entry.problems {
            report.problems.push(format!("{}: {p}", entry.path));
        }
    }
    let adapter_exists = project.resolve(&adapter).is_ok_and(|p| p.is_file());
    let mut first_rows: BTreeMap<String, Value> = BTreeMap::new();
    for entry in &entries {
        let Some(spec) = &entry.spec else { continue };
        // Reads first, so row actions can use a real row.
        let mut fns = view::functions(spec);
        fns.sort_by_key(|f| f.3);
        for (widget_name, func, widget, is_action) in fns {
            if !adapter_exists {
                continue;
            }
            let is_row_action = widget.row_actions.iter().any(|a| a == func);
            let mut args = widget
                .args
                .clone()
                .unwrap_or(Value::Object(serde_json::Map::new()));
            if is_row_action {
                let row = first_rows
                    .get(&format!("{}/{widget_name}", entry.id))
                    .cloned()
                    .unwrap_or(Value::Null);
                args = serde_json::json!({ "row": row });
            }
            // An action that takes its form's values can't be tried without example `args`.
            if is_action && !is_row_action && widget.schema.is_some() && widget.args.is_none() {
                report.functions.push(FnCheck {
                    view: entry.id.clone(),
                    widget: widget_name,
                    func: func.to_owned(),
                    action: true,
                    ok: true,
                    ms: 0,
                    message: Some("takes its form's values; add example `args` to try it".into()),
                });
                continue;
            }
            let mode = if is_action { Mode::Preview } else { Mode::Read };
            let result = adapter::run(project, &adapter, func, &args, mode, adapter::TIMEOUT);
            let (ok, ms, message) = match result {
                Ok(out) => {
                    if let Some(first) = out.value.as_array().and_then(|a| a.first()) {
                        first_rows.insert(format!("{}/{widget_name}", entry.id), first.clone());
                    }
                    let problem = if is_action {
                        None
                    } else {
                        view::shape_problem(widget, &out.value)
                    };
                    let empty = out.value.as_array().is_some_and(Vec::is_empty);
                    let note = problem.clone().or_else(|| {
                        empty.then(|| "returned no rows (fine if there is no data yet)".to_owned())
                    });
                    (problem.is_none(), out.ms, note)
                }
                Err(err) => (false, 0, Some(err.to_string())),
            };
            report.functions.push(FnCheck {
                view: entry.id.clone(),
                widget: widget_name,
                func: func.to_owned(),
                action: is_action,
                ok,
                ms,
                message,
            });
        }
    }
    Ok(report)
}

/// Sections `mosim ops check` covers with no argument: those with views or an adapter.
#[must_use]
pub fn checkable(project: &Project, registry: &Registry) -> Vec<String> {
    registry
        .all()
        .iter()
        .filter(|s| {
            let dir = project.sections_dir().join(&s.manifest.id);
            dir.join("views").is_dir()
                || project
                    .resolve(&s.manifest.adapter_path())
                    .is_ok_and(|p| p.is_file())
        })
        .map(|s| s.manifest.id.clone())
        .collect()
}

// ---------------------------------------------------------------------------------------------
// `mosim section new <id>`.

fn title_case(id: &str) -> String {
    id.split(['-', '_'])
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut c = w.chars();
            c.next()
                .map(|f| f.to_uppercase().collect::<String>() + c.as_str())
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Creates a game-defined section: `section.json`, an empty view, a skill stub, a schema
/// folder and an adapter stub. Returns the files written (project-relative).
pub fn new_section(project: &Project, id: &str, name: Option<&str>) -> Result<Vec<String>> {
    let valid = !id.is_empty()
        && id.split('-').all(|w| {
            !w.is_empty()
                && w.chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        });
    if !valid {
        return Err(Error::Invalid(format!(
            "section id {id:?} must be lowercase words joined by '-', e.g. seasons or guild-admin"
        )));
    }
    if Registry::builtin().get(id).is_some() {
        return Err(Error::Invalid(format!(
            "{id} is a built-in section; add views under .mosim/sections/{id}/views/ instead"
        )));
    }
    let dir = project.sections_dir().join(id);
    if dir.join("section.json").exists() {
        return Err(Error::Invalid(format!("section {id} already exists")));
    }
    let name = name.map_or_else(|| title_case(id), str::to_owned);
    let adapter = format!(".mosim/adapters/{id}.ts");
    let manifest = serde_json::json!({
        "$schema": "https://mosim.dev/schema/section.json",
        "id": id,
        "name": name,
        "description": format!("{name}: the game's own panels."),
        "icon": "layout-dashboard",
        "group": "run",
        "owns": [format!(".mosim/sections/{id}/**"), adapter],
        "direction": ["code"],
        "adapter": adapter,
        "views": ["main"],
        "refresh": DEFAULT_REFRESH,
        "jobs": {
            "tweak": {
                "name": "Tweak",
                "description": "Change a view, a widget or the adapter function behind it.",
                "brief": ["target", "usages"]
            },
            "create": {
                "name": "Add a view",
                "description": "Add a view spec and the adapter functions it calls, tested with mosim ops check.",
                "brief": ["target", "usages", "docs"]
            },
            "edit": {
                "name": "Data edit",
                "description": "A schema-checked change to a view spec.",
                "brief": ["target"]
            }
        }
    });
    let view = serde_json::json!({
        "id": "main",
        "title": name,
        "layout": [],
        "widgets": {}
    });
    let skill = format!(
        "---\nname: mosim-{id}\ndescription: Load when working on the {name} section: its views in \
         .mosim/sections/{id}/views and the functions in {adapter}.\n---\n\n# {name}\n\n## Files\n\n\
         - `.mosim/sections/{id}/section.json`: the views list, adapter path and refresh.\n\
         - `.mosim/sections/{id}/views/<view>.json`: view specs Mosim renders (the `mosim-liveops` skill has the format).\n\
         - `.mosim/sections/{id}/schema/`: JSON Schemas for this section's data and forms.\n\
         - `{adapter}`: the functions the views call.\n\n## Rules\n\n\
         Never fake data: when it isn't there yet, add a line to `ideas.md`. Actions take `{{ dryRun }}` \
         and change nothing on a dry run. Test with `mosim ops check {id}`.\n"
    );
    let adapter_stub = format!(
        "// Functions the {name} views call (doc 09). Mosim runs them in a child process with \
         Node or Bun.\n// Each takes one argument object and returns plain JSON. Actions get \
         `dryRun`: on a dry run,\n// return what would change and change nothing.\n"
    );
    let mut written = Vec::new();
    let mut put = |path: std::path::PathBuf, text: String| -> Result<()> {
        fsutil::write_atomic(&path, text.as_bytes())?;
        written.push(rel(project, &path));
        Ok(())
    };
    put(
        dir.join("section.json"),
        fsutil::format_json(&manifest) + "\n",
    )?;
    put(
        dir.join("views/main.json"),
        fsutil::format_json(&view) + "\n",
    )?;
    put(dir.join("skill.md"), skill)?;
    put(dir.join("schema/.gitkeep"), String::new())?;
    let adapter_path = project.resolve(&adapter)?;
    if !adapter_path.exists() {
        put(adapter_path, adapter_stub)?;
    }
    Ok(written)
}

// ---------------------------------------------------------------------------------------------
// Stats: the Roadmap's "By the numbers".

/// How a figure was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum FigureHow {
    Counted,
    Simulated,
    Measured,
}

/// One figure from `.mosim/adapters/stats.ts` `figures()`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Figure {
    pub label: String,
    #[ts(type = "number | string")]
    pub value: Value,
    pub how: FigureHow,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<view::ValueFormat>,
}

/// Parses `figures()`'s result, explaining what is wrong with it.
pub fn figures(value: &Value) -> Result<Vec<Figure>> {
    serde_json::from_value(value.clone()).map_err(|e| {
        Error::Invalid(format!(
            "stats figures() must return [{{ label, value, how: counted | simulated | measured, hint? }}]: {e}"
        ))
    })
}

/// A short text report of a check, as `mosim ops check` prints it.
#[must_use]
pub fn format_check(report: &OpsCheck) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "{} ({})", report.section, report.adapter);
    for p in &report.problems {
        let _ = writeln!(out, "  ✗ {p}");
    }
    for f in &report.functions {
        let mark = if f.ok { "✓" } else { "✗" };
        let kind = if f.action { " (dry run)" } else { "" };
        let note = f
            .message
            .as_ref()
            .map(|m| format!(": {m}"))
            .unwrap_or_default();
        let _ = writeln!(
            out,
            "  {mark} {:<28} {}/{}{kind} {}ms{note}",
            f.func, f.view, f.widget, f.ms
        );
    }
    if report.problems.is_empty() && report.functions.is_empty() {
        let _ = writeln!(out, "  no views call any function yet");
    }
    out
}
