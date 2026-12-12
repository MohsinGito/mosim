//! Play › Actions: buttons the agents add for each game, one file each in
//! `.mosim/actions/<group>/<id>.action.ts` ("Give coins", "Clear save"). Mosim lists them from the
//! files, so they show whether the game runs or not. One that needs the running game
//! (`needsGame`, the default) runs inside it over the link; one that says `needsGame = false` runs
//! here, in Node, in the game's folder. A picture beside it (`<id>.svg`) shows on its card.

use std::path::{Path, PathBuf};
use std::process::Command;

use mosim_index::{ACTIONS_DIR, Lang, action_id, action_meta};
use mosim_project::Project;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::error::{Error, Result};

/// One action as Play › Actions shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Action {
    pub id: String,
    /// What the button says: its `name`, else the file name.
    pub name: String,
    /// The folder it's in (`player`, `save`), empty at the top.
    pub group: String,
    pub description: Option<String>,
    /// Runs inside the running game (the default); false runs without it.
    pub needs_game: bool,
    /// What the user fills in first: key → `{ type, label?, default?, options? }`.
    #[ts(
        type = "Record<string, { type: string; label?: string; default?: number | string | boolean; options?: string[] }> | null"
    )]
    pub inputs: Option<Value>,
    /// Project-relative.
    pub path: String,
    /// Its picture, `<id>.svg` beside the file (project-relative), when there is one.
    pub icon: Option<String>,
    /// When the picture last changed (Unix ms), so a redrawn one shows.
    pub icon_at: Option<f64>,
    /// When its file last changed (Unix ms): What's new marks it updated.
    pub modified: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ActionsState {
    pub actions: Vec<Action>,
}

/// Every action file, by group then name.
#[must_use]
pub fn list(project: &Project) -> ActionsState {
    let mut files = Vec::new();
    walk(&project.root().join(ACTIONS_DIR), &mut files);
    let mut actions: Vec<Action> = files
        .into_iter()
        .filter_map(|file| {
            let path = project.relative(&file)?;
            let (id, group) = action_id(&path)?;
            let text = std::fs::read_to_string(&file).ok()?;
            let meta = action_meta(Lang::from_path(&path)?, &text);
            let svg = file.with_file_name(format!("{id}.svg"));
            let modified_ms = |p: &Path| {
                let at = std::fs::metadata(p).and_then(|m| m.modified()).ok()?;
                let since = at.duration_since(std::time::UNIX_EPOCH).ok()?;
                Some(since.as_secs_f64() * 1000.0)
            };
            let icon_at = modified_ms(&svg);
            let icon = icon_at.and_then(|_| project.relative(&svg));
            Some(Action {
                name: meta.name.unwrap_or_else(|| id.clone()),
                id,
                group,
                description: meta.description,
                needs_game: meta.needs_game,
                inputs: meta.inputs,
                path,
                icon,
                icon_at,
                modified: modified_ms(&file),
            })
        })
        .collect();
    actions.sort_by(|a, b| (&a.group, &a.name).cmp(&(&b.group, &b.name)));
    ActionsState { actions }
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk(&path, out);
        } else {
            out.push(path);
        }
    }
}

/// Loads the action file and calls its `run(inputs, { root })`, printing what it returned.
const RUNNER: &str = r#"
import { pathToFileURL } from "node:url";
const [file, raw] = process.argv.slice(1);
const m = await import(pathToFileURL(file).href);
if (typeof m.run !== "function") throw new Error("the file doesn't export run");
const out = await m.run(JSON.parse(raw), { root: process.cwd() });
process.stdout.write("\n@@mosim-action " + JSON.stringify(out ?? null));
"#;

/// Runs an action that doesn't need the game, in Node in the game's folder: what it returned,
/// as text (empty when it returned nothing).
pub fn run(project: &Project, id: &str, inputs: &Value) -> Result<String> {
    let action = list(project)
        .actions
        .into_iter()
        .find(|a| a.id == id)
        .ok_or_else(|| Error::NotFound(format!("action {id:?}")))?;
    let node = which::which("node").map_err(|_| Error::Invalid("node isn't installed".into()))?;
    let out = Command::new(node)
        .args(["--input-type=module", "-e", RUNNER])
        .arg(project.root().join(&action.path))
        .arg(inputs.to_string())
        .current_dir(project.root())
        .output()
        .map_err(|e| Error::Invalid(format!("couldn't run node: {e}")))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        // Node's last `Error: …` line says why.
        let why = err
            .lines()
            .rev()
            .find(|l| l.contains("Error"))
            .or_else(|| err.lines().rev().find(|l| !l.trim().is_empty()))
            .unwrap_or("it failed");
        return Err(Error::Invalid(why.trim().to_owned()));
    }
    let result = stdout
        .rsplit_once("@@mosim-action ")
        .and_then(|(_, json)| serde_json::from_str::<Value>(json.trim()).ok())
        .unwrap_or(Value::Null);
    Ok(match result {
        Value::Null => String::new(),
        Value::String(s) => s,
        other => other.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_action_files_and_runs_one_without_the_game() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let write = |rel: &str, text: &str| {
            let p = dir.path().join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        };
        write(
            ".mosim/actions/save/clear.action.ts",
            "export const name = \"Clear save\";\nexport const needsGame = false;\n\
             export const inputs = { slot: { type: \"number\", default: 1 }, kind: { type: \"choice\", options: [\"a\", \"b\"] } };\n\
             export function run(inputs: { slot: number }) { return `cleared ${inputs.slot}`; }\n",
        );
        write(
            ".mosim/actions/player/give-coins.action.ts",
            "export function run(game: unknown) {}\n",
        );
        let list = list(&project).actions;
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "give-coins");
        assert!(list[0].needs_game);
        assert_eq!(list[0].icon, None);
        assert_eq!(list[1].name, "Clear save");
        assert_eq!(list[1].group, "save");
        assert!(!list[1].needs_game);
        assert_eq!(
            list[1].inputs.as_ref().unwrap()["kind"]["options"],
            serde_json::json!(["a", "b"])
        );
        if which::which("node").is_ok() {
            let out = run(&project, "clear", &serde_json::json!({ "slot": 3 })).unwrap();
            assert_eq!(out, "cleared 3");
        }
    }
}
