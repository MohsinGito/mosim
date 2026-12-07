//! Config checks (doc 18), part of Refs: a knob or preset naming a path the values don't have.
//! Notes only. (Wrong `config.get` paths and stale `see` scenarios are missing refs, from the
//! index.)

use mosim_project::{Project, fsutil};
use serde_json::Value;

use super::{Issue, Severity};
use crate::configs::{self, ConfigFile};

fn issue(code: &str, message: String, path: &str, r#ref: String) -> Issue {
    Issue {
        severity: Severity::Warning,
        code: code.to_owned(),
        message,
        path: Some(path.to_owned()),
        r#ref: Some(r#ref),
        ..Issue::default()
    }
}

/// What the config checks find.
#[must_use]
pub fn findings(project: &Project) -> Vec<Issue> {
    let mut issues = Vec::new();
    for file in &configs::load_all(project) {
        let path = crate::content_files::path_of(project, &file.file);
        let Ok(json) = fsutil::read_json::<Value>(&project.root().join(&path)) else {
            // Bad JSON is the schema check's to report.
            continue;
        };
        issues.extend(file_notes(file, &json, &path));
    }
    issues
}

/// The notes one file has.
fn file_notes(file: &ConfigFile, json: &Value, path: &str) -> Vec<Issue> {
    let mut out = Vec::new();
    let r = |p: &str| format!("config:{}.{p}", file.id);
    let error = |code: &str, message: String, at: String| issue(code, message, path, at);
    let values = json.get("values").cloned().unwrap_or(Value::Null);
    for key in json
        .get("knobs")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|m| m.keys())
    {
        if !configs::key_exists(&values, key) {
            out.push(error(
                "config.knob-path",
                format!("knobs has {key}, but values has no such path"),
                r(&key.replace("[*]", "")),
            ));
        }
    }
    for preset in &file.presets {
        for p in preset.values.keys() {
            if configs::value_at(&values, p).is_none() {
                out.push(error(
                    "config.preset-path",
                    format!("preset {} sets {p}, which values doesn't have", preset.name),
                    r(p),
                ));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_knob_and_preset_paths() {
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
            r#"{ "id": "hero", "values": { "jump": { "height": 900 }, "hp": 5, "waves": [ { "n": 1 } ] },
                 "knobs": { "jump.height": { "says": "x", "min": 200, "max": 800, "key": true },
                            "jump.gone": {}, "waves[*].n": { "says": "y" } },
                 "presets": { "Easy": { "hp": 8, "lives": 3 }, "Big": { "jump.height": 10 } } }"#,
        )
        .unwrap();
        let project = Project::open(root).unwrap();
        let issues = findings(&project);
        let got: Vec<String> = issues
            .iter()
            .map(|i| format!("{} {}", i.code, i.r#ref.clone().unwrap_or_default()))
            .collect();
        assert_eq!(
            got,
            [
                "config.knob-path config:player.jump.gone",
                "config.preset-path config:player.lives",
            ]
        );
    }
}
