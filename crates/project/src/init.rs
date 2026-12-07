//! Creating `.mosim/` in a game folder. The game keeps its own files (doc 29); only a game that
//! already uses `@mosim/runtime` gets the content folder it reads.

use std::path::Path;

use serde_json::json;

use crate::config::{Engine, ProjectConfig, RunCommand};
use crate::error::{Error, Result};
use crate::fsutil;
use crate::project::{CONFIG_FILE, META_DIR, Project};

/// Options for [`init`]. Anything left `None` is detected from the folder.
#[derive(Debug, Clone, Default)]
pub struct InitOptions {
    pub name: Option<String>,
    pub engine: Option<Engine>,
}

/// Detects the engine from the game's `package.json` dependencies.
#[must_use]
pub fn detect_engine(root: &Path) -> Engine {
    let Ok(pkg) = fsutil::read_json::<serde_json::Value>(&root.join("package.json")) else {
        return Engine::Other;
    };
    let has = |name: &str| {
        ["dependencies", "devDependencies"]
            .iter()
            .any(|key| pkg.get(key).and_then(|deps| deps.get(name)).is_some())
    };
    if has("phaser") {
        Engine::Phaser
    } else if has("three") {
        Engine::Three
    } else {
        Engine::Other
    }
}

/// A readable project name from the folder name (`wren-hollow` → `Wren Hollow`).
#[must_use]
pub fn name_from_folder(root: &Path) -> String {
    let raw = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Untitled game");
    raw.split(['-', '_', ' '])
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut chars = w.chars();
            chars.next().map_or_else(String::new, |first| {
                first.to_uppercase().chain(chars).collect::<String>()
            })
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Turns `root` into a Mosim project: writes `project.json` and `.mosim/.gitignore`. A game that
/// already depends on `@mosim/runtime` also gets the content folder it reads (a starter kit and
/// its folders). Never overwrites existing files.
pub fn init(root: &Path, options: InitOptions) -> Result<Project> {
    let meta = root.join(META_DIR);
    let config_path = meta.join(CONFIG_FILE);
    if config_path.exists() {
        return Err(Error::AlreadyInitialized(root.to_owned()));
    }
    let engine = options.engine.unwrap_or_else(|| detect_engine(root));
    let name = options.name.unwrap_or_else(|| name_from_folder(root));
    let mut config = ProjectConfig::new(name, engine);
    if let Some(dev) = detect_dev_command(root) {
        config.run.insert("client".to_owned(), dev);
    }
    config.gate = detect_gate(root);

    fsutil::write_json(&config_path, &config)?;
    write_if_missing(&meta.join(".gitignore"), "local/\n")?;
    if !uses_runtime(root) {
        return Project::open(root);
    }
    let content = root.join(&config.content);
    write_if_missing(
        &content.join("kit").join("tokens.json"),
        &format!("{:#}\n", starter_tokens()),
    )?;
    write_if_missing(
        &content.join("kit").join("slices.json"),
        "{\n  \"$schema\": \"https://mosim.dev/schema/slices.json\"\n}\n",
    )?;
    for dir in ["ui", "actors", "scenes", "feel", "audio"] {
        let path = content.join(dir);
        std::fs::create_dir_all(&path).map_err(|e| Error::io(&path, e))?;
    }
    Project::open(root)
}

/// Whether the game's `package.json` depends on `@mosim/runtime` (a game made before doc 29).
#[must_use]
pub fn uses_runtime(root: &Path) -> bool {
    std::fs::read_to_string(root.join("package.json"))
        .is_ok_and(|t| t.contains("\"@mosim/runtime\""))
}

fn write_if_missing(path: &Path, text: &str) -> Result<()> {
    if path.exists() {
        return Ok(());
    }
    fsutil::write_atomic(path, text.as_bytes())
}

fn package_scripts(root: &Path) -> Option<serde_json::Map<String, serde_json::Value>> {
    let pkg: serde_json::Value = fsutil::read_json(&root.join("package.json")).ok()?;
    pkg.get("scripts")?.as_object().cloned()
}

fn package_runner(root: &Path) -> &'static str {
    if root.join("bun.lock").exists() || root.join("bun.lockb").exists() {
        "bun run"
    } else if root.join("pnpm-lock.yaml").exists() {
        "pnpm run"
    } else if root.join("yarn.lock").exists() {
        "yarn"
    } else {
        "npm run"
    }
}

fn detect_dev_command(root: &Path) -> Option<RunCommand> {
    let scripts = package_scripts(root)?;
    let dev = scripts.get("dev")?.as_str().unwrap_or_default();
    Some(RunCommand {
        cmd: format!("{} dev", package_runner(root)),
        port: Some(dev_port(root, dev)),
        url: None,
    })
}

/// The dev server's port: `--port N` / `-p N` in the dev script, else `port: N` in the Vite
/// config, else Vite's default.
fn dev_port(root: &Path, script: &str) -> u16 {
    let mut words = script.split_whitespace();
    while let Some(w) = words.next() {
        let value = match w.split_once('=') {
            Some(("--port", v)) => Some(v),
            _ if w == "--port" || w == "-p" => words.next(),
            _ => None,
        };
        if let Some(port) = value.and_then(|v| v.parse().ok()) {
            return port;
        }
    }
    [
        "vite.config.ts",
        "vite.config.mts",
        "vite.config.js",
        "vite.config.mjs",
    ]
    .iter()
    .filter_map(|f| std::fs::read_to_string(root.join(f)).ok())
    .find_map(|text| config_port(&text))
    .unwrap_or(5173)
}

/// The first `port: N` in a config file's text.
fn config_port(text: &str) -> Option<u16> {
    text.match_indices("port").find_map(|(i, _)| {
        let rest = text[i + 4..].trim_start().strip_prefix(':')?.trim_start();
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        digits.parse().ok()
    })
}

fn detect_gate(root: &Path) -> Vec<String> {
    let Some(scripts) = package_scripts(root) else {
        return Vec::new();
    };
    let runner = package_runner(root);
    ["typecheck", "test", "build"]
        .into_iter()
        .filter(|s| scripts.contains_key(*s))
        .map(|s| format!("{runner} {s}"))
        .collect()
}

/// A neutral starter kit: readable sizes at a 720×1280 portrait design, with minimums.
fn starter_tokens() -> serde_json::Value {
    json!({
        "$schema": "https://mosim.dev/schema/tokens.json",
        "color": { "text": "#1F1B16", "textOnDark": "#FFF8EE", "primary": "#FF7A59", "surface": "#FFF8EE", "outline": "#1F1B16" },
        "font": { "display": "system-ui", "body": "system-ui" },
        "text": {
            "title":  { "font": "display", "size": 44, "min": 32, "color": "text" },
            "button": { "font": "display", "size": 34, "min": 26, "color": "textOnDark" },
            "body":   { "font": "body", "size": 28, "min": 22, "color": "text" },
            "number": { "font": "display", "size": 36, "min": 26, "color": "text" }
        },
        "space": [0, 4, 8, 12, 16, 24, 32, 48, 64],
        "radius": { "s": 8, "m": 16, "l": 28 },
        "touch": { "min": 88 },
        "safeArea": true
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn init_creates_project_and_refuses_twice() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("frost-tale");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{ "scripts": { "dev": "vite", "test": "vitest" }, "dependencies": { "three": "1" } }"#,
        )
        .unwrap();

        let project = init(&root, InitOptions::default()).unwrap();
        assert_eq!(project.config.name, "Frost Tale");
        assert_eq!(project.config.engine, Engine::Three);
        assert_eq!(project.config.gate, vec!["npm run test".to_owned()]);
        assert_eq!(project.config.run["client"].cmd, "npm run dev");
        assert_eq!(project.config.run["client"].port, Some(5173));
        assert!(root.join(".mosim/.gitignore").is_file());
        // A plain game keeps its own files: no content folder.
        assert!(!root.join(".mosim/content").exists());
        assert!(matches!(
            init(&root, InitOptions::default()),
            Err(Error::AlreadyInitialized(_))
        ));
        // Ancestors of the path given, not canonicalized (macOS temp dirs sit under a symlink).
        std::fs::create_dir_all(root.join(".mosim/local/x")).unwrap();
        assert_eq!(
            Project::find_root(&root.join(".mosim/local/x")).unwrap(),
            root
        );
    }
}
