//! The game player in the game (doc 04, doc 19 "Use in game"): `@mosim/runtime` copied into
//! `.mosim/runtime/`, so baked rigs and the rest of `.mosim/content/` have code that plays them.
//! Mosim writes the copy (and keeps it current when it bakes); the game depends on it with
//! `"@mosim/runtime": "file:.mosim/runtime"`, which the agent adds. The copy is committed with the
//! game, so builds on other machines need nothing from Mosim.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use mosim_project::{Project, fsutil};
use serde::Serialize;
use serde_json::Value;

use crate::checks::{Issue, Severity};
use crate::error::Result;

include!(concat!(env!("OUT_DIR"), "/runtime.rs"));

/// The package name games import.
pub const PACKAGE: &str = "@mosim/runtime";
/// The dependency line's value in the game's `package.json`.
pub const SPEC: &str = "file:.mosim/runtime";
/// Written beside the copy: the [`RUNTIME_HASH`] it was made from.
const STAMP: &str = ".mosim-stamp";
/// The Vite plugin bundled to JS (`npm run build:lint -w @mosim/runtime`): `vite.config.ts` runs
/// under Node, which can't load the plugin's TS sources from a dependency.
const VITE_JS: &str = include_str!("runtime-vite.js");
/// The bundle's types: the plugin's own source, which the copy carries.
const VITE_DTS: &str =
    "export * from \"./src/vite/index\";\nexport { default } from \"./src/vite/index\";\n";

const README: &str = "# @mosim/runtime\n\nMosim's game player: it loads `.mosim/content/` (UI, \
actors, scenes, feel, sound, baked characters) into the game. Mosim writes this folder and \
replaces it when it updates; don't edit it. The game depends on it with \
`\"@mosim/runtime\": \"file:.mosim/runtime\"`.\n";

/// Where the copy lives, and whether it is there, current, and used by the game.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RuntimeState {
    /// Project-relative folder (`.mosim/runtime`).
    pub path: String,
    pub copied: bool,
    /// The copy matches this Mosim's player.
    pub current: bool,
    /// The game's `package.json` depends on [`PACKAGE`].
    pub wired: bool,
}

/// A file of the player's sources by its path in the package (`src/core/layout.ts`).
#[must_use]
pub fn source(rel: &str) -> Option<&'static str> {
    RUNTIME_FILES
        .iter()
        .find(|(r, _)| *r == rel)
        .map(|(_, t)| *t)
}

/// The package path of a source file, when the player has it.
#[must_use]
pub fn source_path(rel: &str) -> Option<&'static str> {
    RUNTIME_FILES
        .iter()
        .find(|(r, _)| *r == rel)
        .map(|(r, _)| *r)
}

fn dir(project: &Project) -> PathBuf {
    project.meta_dir().join("runtime")
}

/// The copy's state.
#[must_use]
pub fn state(project: &Project) -> RuntimeState {
    let dir = dir(project);
    let stamp = std::fs::read_to_string(dir.join(STAMP)).ok();
    // A package manager that copies `file:` packages (bun) leaves a second copy the game loads.
    let installed_current = installed(project.root()).is_none_or(|i| {
        std::fs::read_to_string(i.join(STAMP)).is_ok_and(|s| s.trim() == self::stamp())
    });
    RuntimeState {
        path: project.relative(&dir).unwrap_or_default(),
        copied: stamp.is_some(),
        current: stamp.is_some_and(|s| s.trim() == self::stamp()) && installed_current,
        wired: wired(project.root()),
    }
}

/// The installed package when the package manager copied it into `node_modules` instead of
/// linking to `.mosim/runtime`: the game loads this one, so it is kept current too.
fn installed(root: &Path) -> Option<PathBuf> {
    let path = root.join("node_modules").join(PACKAGE);
    let meta = std::fs::symlink_metadata(&path).ok()?;
    meta.is_dir().then_some(path)
}

/// Whether the game's `package.json` lists the package in any dependency group.
fn wired(root: &Path) -> bool {
    let Ok(pkg) = fsutil::read_json::<Value>(&root.join("package.json")) else {
        return false;
    };
    ["dependencies", "devDependencies", "optionalDependencies"]
        .iter()
        .any(|group| pkg.get(group).and_then(|g| g.get(PACKAGE)).is_some())
}

/// Writes (or replaces) the copy when it is missing or stale. Returns the state after.
pub fn ensure(project: &Project) -> Result<RuntimeState> {
    if !state(project).current {
        write(project)?;
    }
    Ok(state(project))
}

/// Held while a copy is checked and written: a game's run commands start together, and two
/// writers swapping the same folder in at once make one of them fail (and its game start
/// without the dev link).
static WRITING: Mutex<()> = Mutex::new(());

fn writing() -> std::sync::MutexGuard<'static, ()> {
    WRITING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Writes the copy fresh (and the installed copy, when there is one).
pub fn write(project: &Project) -> Result<RuntimeState> {
    let _writing = writing();
    write_to(&dir(project))?;
    if let Some(installed) = installed(project.root()) {
        write_to(&installed)?;
    }
    Ok(state(project))
}

/// Writes the package into `target`: beside it first, then swapped in, so the game never sees
/// half of it.
fn write_to(target: &Path) -> Result<()> {
    let target = target.to_path_buf();
    // Its own name per process, so another Mosim (the CLI) writing at once can't remove it.
    let tmp = target.with_extension(format!("mosim-tmp-{}", std::process::id()));
    let io = |p: &Path, e| mosim_project::Error::io(p, e);
    if tmp.exists() {
        std::fs::remove_dir_all(&tmp).map_err(|e| io(&tmp, e))?;
    }
    for (rel, text) in RUNTIME_FILES {
        let path = tmp.join(rel);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| io(parent, e))?;
        }
        let text = if *rel == "package.json" {
            package_json(text)
        } else {
            (*text).to_owned()
        };
        std::fs::write(&path, text).map_err(|e| io(&path, e))?;
    }
    std::fs::write(tmp.join("vite.js"), VITE_JS).map_err(|e| io(&tmp, e))?;
    std::fs::write(tmp.join("vite.d.ts"), VITE_DTS).map_err(|e| io(&tmp, e))?;
    std::fs::write(tmp.join("README.md"), README).map_err(|e| io(&tmp, e))?;
    std::fs::write(tmp.join(STAMP), stamp()).map_err(|e| io(&tmp, e))?;
    if target.exists() {
        std::fs::remove_dir_all(&target).map_err(|e| io(&target, e))?;
    }
    std::fs::rename(&tmp, &target).map_err(|e| io(&target, e))?;
    Ok(())
}

/// The package's manifest without what only Mosim's repo uses (scripts, dev dependencies), its
/// Vite plugin pointed at the JS bundle and its types.
fn package_json(text: &str) -> String {
    let Ok(mut pkg) = serde_json::from_str::<Value>(text) else {
        return text.to_owned();
    };
    if let Some(map) = pkg.as_object_mut() {
        map.remove("scripts");
        map.remove("devDependencies");
    }
    if let Some(vite) = pkg.pointer_mut("/exports/.~1vite") {
        *vite = serde_json::json!({ "types": "./vite.d.ts", "default": "./vite.js" });
    }
    fsutil::format_json(&pkg)
}

/// What the copy is made from: the embedded sources and the Vite bundle.
fn stamp() -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in RUNTIME_HASH
        .bytes()
        .chain(VITE_JS.bytes())
        .chain(VITE_DTS.bytes())
    {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{h:016x}")
}

// --- The dev link (doc 29) ----------------------------------------------------------------------

/// Mosim's own Vite config for a game's dev server: the game's config plus the dev link. Only
/// Mosim uses it; the game never imports it, so removing `.mosim/` changes nothing for the game.
const LINK_CONFIG: &str = r#"// Written by Mosim (doc 29). Mosim starts the game's dev server with this file: the game's own
// Vite config plus Mosim's dev link. The game never imports it; without .mosim/ the game runs the same.
import { loadConfigFromFile, mergeConfig } from "vite";
import { mosimLink } from "./runtime/vite.js";

export default async (env) => {
  const root = process.cwd();
  const game = await loadConfigFromFile(env, process.env.MOSIM_GAME_VITE_CONFIG || undefined, root);
  return mergeConfig(game?.config ?? {}, { plugins: [mosimLink({ root })] });
};
"#;

/// The env var naming the game's own Vite config when its dev script passes `--config`.
pub const GAME_CONFIG_ENV: &str = "MOSIM_GAME_VITE_CONFIG";

/// `.mosim/local/link/`: the link's runtime copy and Vite config (per machine, never shipped).
#[must_use]
pub fn link_dir(project: &Project) -> PathBuf {
    project.local_dir().join("link")
}

/// Writes the link's runtime copy (when stale) and its Vite config. Returns the config's
/// project-relative path.
pub fn ensure_link(project: &Project) -> Result<String> {
    let _writing = writing();
    let dir = link_dir(project);
    let runtime = dir.join("runtime");
    let current = std::fs::read_to_string(runtime.join(STAMP)).is_ok_and(|s| s.trim() == stamp());
    if !current {
        std::fs::create_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
        write_to(&runtime)?;
    }
    let config = dir.join("vite.config.mjs");
    if std::fs::read_to_string(&config).ok().as_deref() != Some(LINK_CONFIG) {
        std::fs::write(&config, LINK_CONFIG).map_err(|e| mosim_project::Error::io(&config, e))?;
    }
    Ok(project
        .relative(&config)
        .unwrap_or_else(|| config.display().to_string()))
}

/// How Mosim starts a plain game's dev server with the link: Vite run directly with Mosim's
/// config, the game's own script arguments kept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevCommand {
    pub cmd: String,
    /// `node_modules/.bin`, put first on `PATH` the way package managers do.
    pub bin: PathBuf,
    /// The game's own Vite config when its script names one (`--config vite.dev.ts`).
    pub game_config: Option<String>,
}

/// The linked form of a run command, when it starts Vite (`npm run dev` whose script is
/// `vite --port 5173`, `pnpm dev`, `bun run dev`, `npx vite`, `vite`). Anything else (several
/// commands, another dev server) runs as written, unlinked.
#[must_use]
pub fn dev_command(project: &Project, cmd: &str, config: &str) -> Option<DevCommand> {
    let root = project.root();
    // Workspaces install Vite in a parent folder's `node_modules`.
    let bin = root
        .ancestors()
        .map(|d| d.join("node_modules").join(".bin"))
        .find(|b| b.join("vite").exists() || b.join("vite.cmd").exists())?;
    let words: Vec<&str> = cmd.split_whitespace().collect();
    let (body, extra): (String, Vec<&str>) = match words.as_slice() {
        ["npm" | "pnpm" | "yarn" | "bun", "run", script, rest @ ..]
        | ["pnpm" | "yarn" | "bun", script, rest @ ..]
        | ["npm", script @ ("start" | "dev"), rest @ ..] => {
            let pkg: Value = fsutil::read_json(&root.join("package.json")).ok()?;
            let body = pkg.get("scripts")?.get(*script)?.as_str()?.to_owned();
            let rest = rest.strip_prefix(&["--"]).unwrap_or(rest);
            (body, rest.to_vec())
        }
        ["npx" | "bunx" | "pnpx", "vite", ..] => (words[1..].join(" "), Vec::new()),
        ["vite", ..] => (cmd.to_owned(), Vec::new()),
        _ => return None,
    };
    if body.contains(['&', ';', '|', '>', '<', '`', '$']) {
        return None;
    }
    let mut args = body.split_whitespace();
    if args.next() != Some("vite") {
        return None;
    }
    let mut kept = Vec::new();
    let mut game_config = None;
    let mut all = args.chain(extra).peekable();
    if matches!(all.peek(), Some(&("dev" | "serve"))) {
        all.next();
    }
    while let Some(a) = all.next() {
        if let Some(v) = a.strip_prefix("--config=") {
            game_config = Some(v.to_owned());
        } else if a == "--config" || a == "-c" {
            game_config = all.next().map(str::to_owned);
        } else if matches!(a, "build" | "preview" | "optimize") {
            return None;
        } else {
            kept.push(a);
        }
    }
    kept.extend(["--config", config]);
    Some(DevCommand {
        cmd: format!("vite {}", kept.join(" ")),
        bin,
        game_config,
    })
}

/// A linked Vite command pinned to `port`: the script's own port flags give way, and
/// `--strictPort` makes Vite fail rather than quietly take another port Mosim doesn't know.
#[must_use]
pub fn on_port(cmd: &str, port: u16) -> String {
    let mut out = Vec::new();
    let mut words = cmd.split_whitespace();
    while let Some(w) = words.next() {
        if w == "--port" {
            words.next();
        } else if !(w.starts_with("--port=") || w == "--strictPort") {
            out.push(w.to_owned());
        }
    }
    out.extend(["--port".into(), port.to_string(), "--strictPort".into()]);
    out.join(" ")
}

/// Baked characters the game can't play yet: no player copy, or the game doesn't use it.
#[must_use]
pub fn findings(project: &Project) -> Vec<Issue> {
    let rigs: Vec<String> = std::fs::read_dir(project.content_dir().join("characters"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            e.file_name()
                .to_str()
                .and_then(|n| n.strip_suffix(".rig.json"))
                .map(str::to_owned)
        })
        .collect();
    let Some(first) = rigs.first() else {
        return Vec::new();
    };
    let state = state(project);
    let issue = |code: &str, message: String| Issue {
        severity: Severity::Error,
        code: code.into(),
        message,
        path: Some("package.json".into()),
        r#ref: Some(format!("character:{first}")),
        ..Issue::default()
    };
    if !state.copied {
        return vec![issue(
            "runtime.missing",
            format!(
                "the game has baked characters but no player for them: run `mosim runtime add`, \
                 then depend on `\"{PACKAGE}\": \"{SPEC}\"`"
            ),
        )];
    }
    if !state.wired {
        return vec![issue(
            "runtime.unused",
            format!(
                "the game has baked characters but doesn't use their player: add \
                 `\"{PACKAGE}\": \"{SPEC}\"` to package.json dependencies, install, and play them \
                 through `{PACKAGE}/phaser` or `{PACKAGE}/three`"
            ),
        )];
    }
    Vec::new()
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
    fn writes_a_current_copy_and_keeps_it() {
        let (_dir, project) = project();
        assert!(!state(&project).copied);
        let s = ensure(&project).unwrap();
        assert!(s.copied && s.current && !s.wired);
        let root = project.meta_dir().join("runtime");
        assert!(root.join("src/phaser/rig.ts").is_file());
        let pkg: Value = fsutil::read_json(&root.join("package.json")).unwrap();
        assert_eq!(pkg["name"], PACKAGE);
        assert!(pkg.get("devDependencies").is_none() && pkg.get("scripts").is_none());
        assert_eq!(pkg["exports"]["./vite"]["default"], "./vite.js");
        assert_eq!(pkg["exports"]["./vite"]["types"], "./vite.d.ts");
        assert!(root.join("vite.js").is_file() && root.join("vite.d.ts").is_file());
        assert!(root.join("src/vite/index.ts").is_file());

        // A stale copy is replaced whole; files Mosim no longer ships go.
        std::fs::write(root.join(STAMP), "old").unwrap();
        std::fs::write(root.join("src/gone.ts"), "").unwrap();
        assert!(!state(&project).current);
        assert!(ensure(&project).unwrap().current);
        assert!(!root.join("src/gone.ts").exists());
    }

    #[test]
    fn links_a_plain_vite_game() {
        let (_dir, project) = project();
        let root = project.root();
        let config = ensure_link(&project).unwrap();
        assert_eq!(config, ".mosim/local/link/vite.config.mjs");
        let link = link_dir(&project);
        assert!(link.join("runtime/vite.js").is_file());
        assert!(link.join("runtime/src/link/client.ts").is_file());
        assert!(
            std::fs::read_to_string(link.join("vite.config.mjs"))
                .unwrap()
                .contains("mosimLink")
        );

        // Without Vite installed (here or above) the command runs as written.
        if !root
            .ancestors()
            .any(|d| d.join("node_modules/.bin/vite").exists())
        {
            assert_eq!(dev_command(&project, "npm run dev", &config), None);
        }
        std::fs::create_dir_all(root.join("node_modules/.bin")).unwrap();
        std::fs::write(root.join("node_modules/.bin/vite"), "").unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{ "scripts": { "dev": "vite --port 5173 --host", "alt": "vite dev -c vite.dev.ts",
                 "both": "tsc && vite", "start": "webpack serve" } }"#,
        )
        .unwrap();
        let cmd = |c: &str| dev_command(&project, c, &config);
        let dev = cmd("npm run dev -- --strictPort").unwrap();
        assert_eq!(
            dev.cmd,
            "vite --port 5173 --host --strictPort --config .mosim/local/link/vite.config.mjs"
        );
        assert_eq!(dev.game_config, None);
        assert_eq!(dev.bin, root.join("node_modules/.bin"));
        let alt = cmd("bun run alt").unwrap();
        assert_eq!(alt.cmd, "vite --config .mosim/local/link/vite.config.mjs");
        assert_eq!(alt.game_config.as_deref(), Some("vite.dev.ts"));
        assert_eq!(
            cmd("pnpm dev").unwrap().cmd,
            dev.cmd.replace(" --strictPort", "")
        );
        assert_eq!(
            cmd("npx vite --port 3000").unwrap().cmd,
            "vite --port 3000 --config .mosim/local/link/vite.config.mjs"
        );
        assert_eq!(cmd("npm run both"), None);
        assert_eq!(cmd("npm start"), None);
        assert_eq!(cmd("python -m http.server"), None);
    }
}
