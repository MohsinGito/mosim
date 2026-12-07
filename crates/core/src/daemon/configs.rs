//! The Configs tab (doc 18): topic `project/<id>/configs` (every config file as knobs, the
//! "elsewhere" groups, scenarios and config issues) and the RPCs that change values.
//! Every change is a content patch, so it reaches the running game at once, is written 150 ms
//! later and can be undone like any edit.

use std::sync::Arc;

use mosim_engine::checks::{CheckKind, Issue};
use mosim_engine::configs::{self, ConfigFile};
use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;

use super::handlers::blocking;
use super::{Daemon, ProjectHandle, RpcResult, rpc_error};
use crate::api::{Ack, RpcErrorCode};

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    rpc_error(RpcErrorCode::Invalid, msg)
}

/// A value another tab owns (an economy knob, the feel profile, a bus volume), shown in Configs
/// with its headline value and opened in its own tab.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ElsewhereItem {
    pub name: String,
    #[ts(type = "unknown")]
    pub value: Value,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub says: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    /// Words to search by.
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ElsewhereGroup {
    /// `economy`, `feel`, `audio`.
    pub id: String,
    pub name: String,
    /// Where it opens: `#/<route>`.
    pub route: String,
    pub items: Vec<ElsewhereItem>,
}

/// A scenario the code registers (from the index), so "Show me" has names before the game runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScenarioDef {
    pub id: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub path: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
}

/// Topic `project/<id>/configs`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ConfigsState {
    pub files: Vec<ConfigFile>,
    pub elsewhere: Vec<ElsewhereGroup>,
    pub scenarios: Vec<ScenarioDef>,
    /// Config findings from the last Refs check (errors, words, scenarios, unread files), and
    /// missing `config:` / `scenario:` refs.
    pub issues: Vec<Issue>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ConfigPresetParams {
    pub project: String,
    /// The config id.
    pub config: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ConfigKnobsForParams {
    pub project: String,
    /// A content file (`actors/hero.actor.json`) a clicked node comes from.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// A code site (`src/player.ts` or `src/player.ts:42`) a clicked object was made in.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

/// "Knobs for this": what the clicked thing's code reads.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct KnobsFor {
    /// Config ids and paths the code reads (`player`, `player.jump.height`).
    pub reads: Vec<String>,
    /// The code files followed.
    pub code: Vec<String>,
}

fn config_file(project: &mosim_project::Project, id: &str) -> Result<String, crate::api::RpcError> {
    if !mosim_project::content::is_valid_id(id) || id.contains('.') {
        return Err(invalid(format!("{id:?} is not a config id")));
    }
    Ok(configs::file_of(project, id))
}

/// Economy tuning, the feel profile and bus volumes: headline values of other tabs.
fn elsewhere(project: &Project) -> Vec<ElsewhereGroup> {
    let content = project.content_dir();
    let read = |rel: &str| fsutil::read_json::<Value>(&content.join(rel)).ok();
    let mut out = Vec::new();
    if let Some(rows) =
        read("economy/tuning.json").and_then(|j| j.get("tuning").and_then(Value::as_array).cloned())
    {
        let items: Vec<ElsewhereItem> = rows
            .iter()
            .filter_map(|row| {
                let id = row.get("id").and_then(Value::as_str)?;
                Some(ElsewhereItem {
                    name: row
                        .get("name")
                        .and_then(Value::as_str)
                        .map_or_else(|| configs::humanize(id), str::to_owned),
                    value: row.get("value").cloned().unwrap_or(Value::Null),
                    says: row
                        .get("note")
                        .or_else(|| row.get("description"))
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    unit: row.get("unit").and_then(Value::as_str).map(str::to_owned),
                    tags: [Some(id), row.get("group").and_then(Value::as_str)]
                        .into_iter()
                        .flatten()
                        .map(str::to_owned)
                        .collect(),
                })
            })
            .collect();
        if !items.is_empty() {
            out.push(ElsewhereGroup {
                id: "economy".into(),
                name: "Economy".into(),
                route: "game/economy".into(),
                items,
            });
        }
    }
    if let Some(Value::Object(profile)) = read("feel/profile.json") {
        let words: [(&str, &str, &str); 4] = [
            (
                "juice",
                "Juice",
                "Overall intensity of every moment's feedback",
            ),
            ("shake", "Screen shake", "Extra scale for shake"),
            ("hitstop", "Hit-stop", "Scale for hit-stop and slow-mo"),
            (
                "number",
                "Damage numbers",
                "How damage and reward numbers appear",
            ),
        ];
        let items: Vec<ElsewhereItem> = words
            .iter()
            .filter_map(|(key, name, says)| {
                profile.get(*key).map(|v| ElsewhereItem {
                    name: (*name).to_owned(),
                    value: v.clone(),
                    says: Some((*says).to_owned()),
                    unit: None,
                    tags: vec![(*key).to_owned(), "feel".into(), "juice".into()],
                })
            })
            .collect();
        if !items.is_empty() {
            out.push(ElsewhereGroup {
                id: "feel".into(),
                name: "Feel".into(),
                route: "feel".into(),
                items,
            });
        }
    }
    if let Some(Value::Object(buses)) = read("audio/buses.json") {
        let items: Vec<ElsewhereItem> = buses
            .iter()
            .filter(|(k, _)| !k.starts_with('$'))
            .filter_map(|(bus, v)| {
                Some(ElsewhereItem {
                    name: format!("{} volume", configs::humanize(bus)),
                    value: v.get("volume")?.clone(),
                    says: None,
                    unit: None,
                    tags: vec![bus.clone(), "volume".into(), "audio".into(), "loud".into()],
                })
            })
            .collect();
        if !items.is_empty() {
            out.push(ElsewhereGroup {
                id: "audio".into(),
                name: "Audio".into(),
                route: "audio/buses".into(),
                items,
            });
        }
    }
    out
}

impl ProjectHandle {
    /// Topic `project/<id>/configs` (blocking).
    pub fn configs_state(&self) -> ConfigsState {
        let project = self.project();
        let content_dir = project.content_paths();
        // The tab shows values as they are in memory: a slider's change before it's saved.
        let files = configs::load_all(&project)
            .into_iter()
            .map(|f| match self.edits.current(&content_dir, &f.file) {
                Ok(json) if f.problem.is_none() => configs::parse(&f.id, &json),
                _ => f,
            })
            .collect();
        let scenarios = self
            .index
            .lock()
            .expect("index lock poisoned")
            .items(&["scenario"])
            .unwrap_or_default()
            .into_iter()
            .map(|i| ScenarioDef {
                id: i.item.id,
                name: i.item.title,
                path: i.item.path,
                line: i.item.line,
            })
            .collect();
        let issues = self
            .checks
            .lock()
            .expect("checks lock poisoned")
            .reports
            .iter()
            .filter(|r| r.kind == CheckKind::Refs)
            .flat_map(|r| r.issues.iter())
            .filter(|i| {
                i.code.starts_with("config.")
                    || (i.code == "ref.missing"
                        && i.r#ref.as_deref().is_some_and(|r| {
                            r.starts_with("config:") || r.starts_with("scenario:")
                        }))
            })
            .cloned()
            .collect();
        ConfigsState {
            files,
            elsewhere: elsewhere(&project),
            scenarios,
            issues,
        }
    }
}

impl Daemon {
    /// Applies a preset: its values patched in, one undo step.
    pub(crate) async fn config_preset(
        self: &Arc<Self>,
        params: ConfigPresetParams,
    ) -> RpcResult<Ack> {
        let handle = self.project(&params.project)?;
        let file = config_file(&handle.project(), &params.config)?;
        let h = Arc::clone(&handle);
        let (f, id, name) = (file.clone(), params.config.clone(), params.name.clone());
        let ops = blocking(move || {
            let json = h
                .edits
                .current(&h.project().content_paths(), &f)
                .map_err(invalid)?;
            let parsed = configs::parse(&id, &json);
            Ok(configs::preset_changes(&parsed, &json, &name)?
                .into_iter()
                .map(|(pointer, value)| json!({ "op": "replace", "path": pointer, "value": value }))
                .collect::<Vec<_>>())
        })
        .await?;
        self.apply_edit(
            &handle,
            &file,
            ops,
            None,
            &format!("Preset {}", params.name),
            None,
            false,
        )
        .await?;
        self.publish_parts(&handle, &["configs"]).await;
        Ok(Ack { ok: true })
    }

    /// "Knobs for this": the clicked node's actor or scene, the code that builds it, and the
    /// config files and paths that code reads.
    pub(crate) async fn config_knobs_for(
        self: &Arc<Self>,
        params: ConfigKnobsForParams,
    ) -> RpcResult<KnobsFor> {
        let handle = self.project(&params.project)?;
        blocking(move || {
            let project = handle.project();
            let index = handle.index.lock().expect("index lock poisoned");
            let mut code: Vec<String> = Vec::new();
            if let Some(site) = &params.code {
                let path = site.split(':').next().unwrap_or(site);
                code.push(path.to_owned());
            }
            if let Some(file) = &params.file
                && let Some(c) = mosim_project::content::classify_file(file)
            {
                let kind = match c.kind {
                    mosim_project::ContentKind::Actor => "actor",
                    mosim_project::ContentKind::Scene => "scene",
                    mosim_project::ContentKind::Layout => "ui",
                    mosim_project::ContentKind::Component => "component",
                    _ => "",
                };
                if let (false, Some(id)) = (kind.is_empty(), c.id) {
                    for usage in index.uses(&format!("{kind}:{id}"))? {
                        if usage.source == mosim_index::RefSource::Code {
                            code.push(usage.path);
                        }
                    }
                }
            }
            code.sort();
            code.dedup();
            let mut reads = Vec::new();
            for path in &code {
                let Ok(rel) = project.resolve(path).map(|_| path.clone()) else {
                    continue;
                };
                for usage in index.refs_in(&rel, Some("config"))? {
                    if let Some(id) = usage.to_ref.strip_prefix("config:")
                        && !id.contains('*')
                        && !reads.iter().any(|r: &String| r == id)
                    {
                        reads.push(id.to_owned());
                    }
                }
            }
            Ok(KnobsFor { reads, code })
        })
        .await
    }
}
