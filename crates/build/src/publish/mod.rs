//! Publish (doc 16, Publish): what "Publish…" does for one target is a pipeline file the agent
//! writes for this game (`.mosim/build/publish/<target>.publish.json`), made of typed steps Mosim
//! knows ([`steps`]) plus the game's own functions (`game.fn`). Every run is planned (plain
//! lines), previewed (every step's dry run: store calls validate without committing) and then
//! applied step by step with a resume point ([`run`]).
//!
//! Store and host credentials are accounts ([`accounts`]): secrets in the keychain (or
//! `MOSIM_SECRET_*` in CI), never in files, never shown again.

pub mod accounts;
pub mod auth;
pub mod expr;
pub mod http;
pub mod run;
pub mod steps;

use std::path::PathBuf;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use crate::checks::{BuildCheck, CheckLevel};
use crate::target::{Target, build_dir};
use crate::{Error, Result};

/// What an `ask` field is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum AskType {
    Select,
    Percent,
    Text,
    Number,
    Bool,
}

/// A value the user fills when pressing Publish (`track`, `rollout`, `notes`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Ask {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: AskType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
    /// A value, or a template like `{release.notes}`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown")]
    pub default: Option<Value>,
    /// Shown only when this holds (`track == 'production'`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub when: Option<String>,
}

/// One step of a pipeline: a built-in step (`use`) with its arguments.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StepSpec {
    #[serde(rename = "use")]
    pub uses: String,
    /// What the plan calls it (default: the step's own words).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub label: Option<String>,
    /// Skipped unless this holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub when: Option<String>,
    /// Ask the user again right before this step runs.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub confirm: bool,
    /// The step's own arguments (`track`, `fn`, `to`…), beside `use` in the file; strings may
    /// hold `{templates}`. (The UI reads them off the object itself.)
    #[serde(flatten)]
    #[ts(skip)]
    pub args: Map<String, Value>,
}

/// `.mosim/build/publish/<target>.publish.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Pipeline {
    pub target: String,
    #[serde(default)]
    pub ask: Vec<Ask>,
    pub steps: Vec<StepSpec>,
    /// What the confirm screen shows: input ids and `version`, `size`, `checks`, `what's new`.
    #[serde(default)]
    pub show: Vec<String>,
}

/// `.mosim/build/publish/`.
#[must_use]
pub fn dir(project: &Project) -> PathBuf {
    build_dir(project).join("publish")
}

#[must_use]
pub fn path(project: &Project, target: &str) -> PathBuf {
    dir(project).join(format!("{target}.publish.json"))
}

/// A target's pipeline, when it has one.
pub fn load(project: &Project, target: &str) -> Result<Option<Pipeline>> {
    let p = path(project, target);
    if !p.is_file() {
        return Ok(None);
    }
    Ok(Some(fsutil::read_json(&p)?))
}

/// Validates and writes a pipeline.
pub fn save(project: &Project, pipeline: &Pipeline) -> Result<()> {
    if !crate::target::is_valid_id(&pipeline.target) {
        return Err(Error::Invalid(format!(
            "bad target id {:?}",
            pipeline.target
        )));
    }
    crate::target::load(project, &pipeline.target)?;
    let mut value = serde_json::to_value(pipeline).map_err(|e| Error::Invalid(e.to_string()))?;
    if let Value::Object(map) = &mut value {
        let mut ordered = Map::new();
        ordered.insert(
            "$schema".into(),
            Value::String(mosim_project::schema::schema_url("build-publish")),
        );
        ordered.extend(std::mem::take(map));
        *map = ordered;
    }
    fsutil::write_json(&path(project, &pipeline.target), &value)?;
    Ok(())
}

/// The smallest pipeline that ships a target: checks, a release build, the store's upload when
/// Mosim knows the store, a git tag. The pipeline job replaces it with the game's own.
#[must_use]
pub fn starter(target: &Target) -> Pipeline {
    let spec = |uses: &str, args: Value| StepSpec {
        uses: uses.to_owned(),
        label: None,
        when: None,
        confirm: false,
        args: args.as_object().cloned().unwrap_or_default(),
    };
    let mut ask = Vec::new();
    let mut steps = vec![
        spec("checks", serde_json::json!({ "level": "release" })),
        spec("build", serde_json::json!({ "profile": "release" })),
    ];
    let mut show = vec!["version".to_owned(), "size".to_owned(), "checks".to_owned()];
    match target.store.as_deref() {
        Some("google-play") => {
            ask.push(Ask {
                id: "track".into(),
                kind: AskType::Select,
                label: Some("Track".into()),
                options: vec!["internal".into(), "closed".into(), "production".into()],
                default: Some(Value::String("internal".into())),
                when: None,
            });
            ask.push(Ask {
                id: "notes".into(),
                kind: AskType::Text,
                label: Some("What's new".into()),
                options: Vec::new(),
                default: Some(Value::String("{release.notes}".into())),
                when: None,
            });
            steps.push(spec(
                "play.upload",
                serde_json::json!({ "track": "{track}", "notes": "{notes}" }),
            ));
            show.insert(0, "track".into());
            show.push("what's new".into());
        }
        Some("app-store") => {
            steps.push(spec("appstore.upload", serde_json::json!({})));
        }
        Some("itch") => {
            ask.push(Ask {
                id: "channel".into(),
                kind: AskType::Text,
                label: Some("Channel".into()),
                options: Vec::new(),
                default: Some(Value::String("html5".into())),
                when: None,
            });
            steps.push(spec(
                "itch.push",
                serde_json::json!({ "game": "you/your-game", "channel": "{channel}" }),
            ));
        }
        _ => {}
    }
    steps.push(spec(
        "git.tag",
        serde_json::json!({ "name": format!("{}-v{{version}}+{{build}}", target.id) }),
    ));
    Pipeline {
        target: target.id.clone(),
        ask,
        steps,
        show,
    }
}

/// The pipeline's free checks (0 tokens, like a missing ref): unknown steps, a `game.fn` with no
/// function, a step's own argument problems, conditions that don't parse, templates that name
/// nothing. Errors block Publish.
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn check(project: &Project, pipeline: &Pipeline) -> Vec<BuildCheck> {
    let rel = project
        .relative(&path(project, &pipeline.target))
        .unwrap_or_default();
    let mut out = Vec::new();
    let target = match crate::target::load(project, &pipeline.target) {
        Ok(t) => t,
        Err(err) => {
            out.push(BuildCheck::new(CheckLevel::Error, "publish.target", err.to_string()).at(rel));
            return out;
        }
    };
    let mut known: Vec<String> = expr::BUILT_IN.iter().map(|s| (*s).to_owned()).collect();
    known.extend(pipeline.ask.iter().map(|a| a.id.clone()));
    for a in &pipeline.ask {
        if let Some(w) = &a.when
            && let Err(e) = expr::parse(w)
        {
            out.push(
                BuildCheck::new(
                    CheckLevel::Error,
                    "publish.when",
                    format!("ask {}: when {w:?}: {e}", a.id),
                )
                .at(rel.clone()),
            );
        }
    }
    for (i, s) in pipeline.steps.iter().enumerate() {
        let at = format!("{rel} step {} ({})", i + 1, s.uses);
        let Some(step) = steps::get(&s.uses) else {
            out.push(
                BuildCheck::new(
                    CheckLevel::Error,
                    "publish.unknown-step",
                    format!("{at}: Mosim has no step {:?}", s.uses),
                )
                .at(rel.clone()),
            );
            continue;
        };
        if let Some(w) = &s.when {
            match expr::parse(w) {
                Ok(e) => {
                    for name in e.names() {
                        if !known.contains(&name) {
                            out.push(
                                BuildCheck::new(
                                    CheckLevel::Error,
                                    "publish.when",
                                    format!("{at}: when names {name:?}, which no ask or step sets"),
                                )
                                .at(rel.clone()),
                            );
                        }
                    }
                }
                Err(e) => out.push(
                    BuildCheck::new(
                        CheckLevel::Error,
                        "publish.when",
                        format!("{at}: when {w:?}: {e}"),
                    )
                    .at(rel.clone()),
                ),
            }
        }
        for name in expr::template_names(&Value::Object(s.args.clone())) {
            if !known.contains(&name) {
                out.push(
                    BuildCheck::new(
                        CheckLevel::Error,
                        "publish.template",
                        format!(
                            "{at}: {{{name}}} names nothing (asks: {})",
                            pipeline
                                .ask
                                .iter()
                                .map(|a| a.id.as_str())
                                .collect::<Vec<_>>()
                                .join(", ")
                        ),
                    )
                    .at(rel.clone()),
                );
            }
        }
        for problem in step.check(project, &target, &s.args) {
            out.push(
                BuildCheck::new(
                    CheckLevel::Error,
                    "publish.step",
                    format!("{at}: {problem}"),
                )
                .at(rel.clone()),
            );
        }
        known.extend(step.sets().iter().map(|s| (*s).to_owned()));
    }
    out.extend(
        stale(project, &target, pipeline)
            .into_iter()
            .map(|m| BuildCheck::new(CheckLevel::Warning, "publish.stale", m).at(rel.clone())),
    );
    out
}

/// What the game has that the pipeline doesn't use ("Pipeline may be out of date: catalog has
/// products, no `catalog.sync`").
#[must_use]
pub fn stale(project: &Project, target: &Target, pipeline: &Pipeline) -> Vec<String> {
    let has = |uses: &str| pipeline.steps.iter().any(|s| s.uses == uses);
    let mut out = Vec::new();
    let sells = matches!(target.store.as_deref(), Some("google-play" | "app-store"));
    if sells && !has("catalog.sync") && steps::services::catalog_products(project) > 0 {
        out.push("Pipeline may be out of date: the catalog has products, no `catalog.sync`".into());
    }
    if !has("build") {
        out.push("The pipeline never builds: it ships whatever the last release build was".into());
    }
    out
}

/// The Ready row for Publish: no pipeline yet, its problems, or what it does.
#[must_use]
pub fn row(project: &Project, target: &Target) -> crate::doctor::ReadyRow {
    use crate::doctor::{FixAction, ReadyRow, ReadyStatus};
    match load(project, &target.id) {
        Ok(None) => ReadyRow::new(
            "publish",
            "Publish",
            ReadyStatus::Todo,
            "No publish pipeline yet: an agent writes one from what the game needs",
        )
        .fix("Write with agent", FixAction::Agent, "pipeline"),
        Err(err) => ReadyRow::new(
            "publish",
            "Publish",
            ReadyStatus::Warn,
            format!("The pipeline can't be read: {err}"),
        )
        .fix("Fix with agent", FixAction::Agent, "pipeline"),
        Ok(Some(p)) => {
            let problems = check(project, &p);
            let missing = accounts::missing(&p, &accounts::connected());
            if let Some(first) = problems.iter().find(|c| c.level == CheckLevel::Error) {
                ReadyRow::new(
                    "publish",
                    "Publish",
                    ReadyStatus::Warn,
                    first.message.clone(),
                )
                .fix("Fix with agent", FixAction::Agent, "pipeline")
            } else if let Some(kind) = missing.first() {
                ReadyRow::new(
                    "publish",
                    "Publish",
                    ReadyStatus::Todo,
                    format!(
                        "Connect {} to publish",
                        accounts::kind(kind).map_or_else(|| kind.clone(), |k| k.label)
                    ),
                )
                .fix("Connect", FixAction::Account, kind.clone())
            } else if let Some(w) = problems.first() {
                ReadyRow::new("publish", "Publish", ReadyStatus::Warn, w.message.clone()).fix(
                    "Update with agent",
                    FixAction::Agent,
                    "pipeline",
                )
            } else {
                ReadyRow::new(
                    "publish",
                    "Publish",
                    ReadyStatus::Ok,
                    format!(
                        "{} steps: {}",
                        p.steps.len(),
                        p.steps
                            .iter()
                            .map(|s| s.uses.as_str())
                            .collect::<Vec<_>>()
                            .join(" → ")
                    ),
                )
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        (dir, project)
    }

    #[test]
    fn checks_unknown_steps_and_missing_functions() {
        let (_dir, project) = project();
        let t = crate::target::create(&project, crate::PlatformId::Web, None, None).unwrap();
        let p: Pipeline = serde_json::from_value(serde_json::json!({
            "target": t.id,
            "steps": [
                { "use": "build" },
                { "use": "teleport" },
                { "use": "game.fn", "fn": "publish.bump" },
                { "use": "git.tag", "name": "v{versoin}" },
                { "use": "notify", "to": "discord", "text": "x", "when": "trak == 'a'" }
            ]
        }))
        .unwrap();
        let found: Vec<String> = check(&project, &p).into_iter().map(|c| c.message).collect();
        let has = |s: &str| found.iter().any(|m| m.contains(s));
        assert!(has("no step \"teleport\""), "{found:#?}");
        assert!(has(".mosim/adapters/publish.ts"), "{found:#?}");
        assert!(has("{versoin}"), "{found:#?}");
        assert!(has("\"trak\""), "{found:#?}");

        std::fs::create_dir_all(project.meta_dir().join("adapters")).unwrap();
        std::fs::write(
            project.meta_dir().join("adapters/publish.ts"),
            "export async function bump(args) { return { ok: true } }",
        )
        .unwrap();
        let found: Vec<String> = check(&project, &p).into_iter().map(|c| c.message).collect();
        assert!(
            !found.iter().any(|m| m.contains("adapters/publish.ts")),
            "{found:#?}"
        );
    }
}
