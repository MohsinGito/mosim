//! Settings · Tools and Account & keys (doc 10): which tools Mosim can use, with versions and
//! how to get them, newer versions of the agent CLIs and updating them; which API keys are set.

use std::sync::Arc;

use super::handlers::blocking;
use super::{Daemon, RpcResult, rpc_error};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use mosim_engine::sessions::harness::{self, Harness, Role, VersionSource};
use mosim_engine::settings::Settings;

use super::pty::PtySpawn;
use crate::api::{Empty, KeySetParams, RpcErrorCode, ToolInfo, ToolParams, ToolUpdate};
use crate::keys::KeysState;

/// `(binary, label, purpose, version args, install hint)`.
const TOOLS: [(&str, &str, &str, &str, &str); 20] = [
    (
        "claude",
        "Claude Code",
        "Coding agent",
        "--version",
        "npm install -g @anthropic-ai/claude-code",
    ),
    (
        "codex",
        "Codex",
        "Coding or art agent",
        "--version",
        "npm install -g @openai/codex",
    ),
    (
        "omp",
        "OMP",
        "Coding agent",
        "--version",
        "bun install -g @oh-my-pi/pi-coding-agent",
    ),
    (
        "pi",
        "Pi",
        "Coding agent",
        "--version",
        "npm install -g @earendil-works/pi-coding-agent",
    ),
    (
        "opencode",
        "OpenCode",
        "Coding agent",
        "--version",
        "npm install -g @opencode/cli",
    ),
    (
        "node",
        "Node.js",
        "The game's dev server, lint, replays, adapters",
        "--version",
        "https://nodejs.org (22.15 or newer)",
    ),
    (
        "bun",
        "Bun",
        "Adapters when Node is older than 22.15",
        "--version",
        "https://bun.sh",
    ),
    (
        "git",
        "Git",
        "Commits on accept, diffs",
        "--version",
        "https://git-scm.com",
    ),
    (
        "ffmpeg",
        "ffmpeg",
        "Audio loudness and trims, Studio video",
        "-version",
        "https://ffmpeg.org",
    ),
    (
        "pdftotext",
        "pdftotext",
        "Intake: reading PDF docs",
        "-v",
        "brew install poppler (or apt install poppler-utils)",
    ),
    (
        "google-chrome",
        "Chrome",
        "Replays, shots, thumbnails (headless)",
        "--version",
        "https://google.com/chrome",
    ),
    (
        "python3",
        "Python",
        "Image and audio scripts agents write",
        "--version",
        "https://python.org",
    ),
    (
        "npx",
        "npx",
        "Running the game's scripts",
        "--version",
        "Comes with Node.js",
    ),
    (
        "research-python",
        "Research Python (UnityPy)",
        "Intake: reading Unity apps",
        "--version",
        "mosim doctor --install (makes ~/.mosim/research-venv)",
    ),
    (
        "yt-dlp",
        "yt-dlp",
        "Intake: YouTube/Twitch videos as sources",
        "--version",
        "brew install yt-dlp (or pipx install yt-dlp)",
    ),
    (
        "apkeep",
        "apkeep",
        "Intake: downloading an app from its store link",
        "--version",
        "brew install apkeep (or cargo install apkeep)",
    ),
    (
        "adb",
        "adb",
        "Intake: pulling a game off an Android phone",
        "version",
        "brew install android-platform-tools",
    ),
    (
        "ilspycmd",
        "ilspycmd",
        "Intake: reading a Unity game's code (Luban tables need it)",
        "--version",
        "dotnet tool install -g ilspycmd",
    ),
    (
        "Cpp2IL",
        "Cpp2IL",
        "Intake: IL2CPP builds' types (with ilspycmd)",
        "--help",
        "Install from Game › Start when a Unity app needs it (pinned release, SHA-256 checked)",
    ),
    (
        "repak",
        "repak",
        "Intake: Unreal .pak files",
        "--version",
        "cargo install --locked --git https://github.com/trumank/repak --tag v0.2.3 repak_cli",
    ),
];

fn version(path: &std::path::Path, arg: &str) -> Option<String> {
    let out = std::process::Command::new(path)
        .arg(arg)
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(if out.stdout.is_empty() {
        &out.stderr
    } else {
        &out.stdout
    })
    .into_owned();
    text.lines()
        .find(|l| !l.trim().is_empty())
        .map(|l| l.trim().chars().take(80).collect())
}

/// Every tool, found or not (blocking: runs `--version`).
#[must_use]
pub fn detect() -> Vec<ToolInfo> {
    std::thread::scope(|scope| {
        let handles: Vec<_> = TOOLS
            .iter()
            .map(|(bin, label, purpose, arg, install)| {
                scope.spawn(move || {
                    let path = if *bin == "google-chrome" {
                        mosim_engine::show::capture::find_chrome()
                    } else if *bin == "research-python" {
                        mosim_intake::app::python::python()
                            .filter(|_| mosim_intake::app::python::has_module("UnityPy"))
                    } else {
                        // Also where installers put things, as intake looks (a short PATH
                        // when opened from the Finder).
                        mosim_intake::tools::find_bin(bin)
                    };
                    ToolInfo {
                        name: (*bin).to_owned(),
                        label: (*label).to_owned(),
                        purpose: (*purpose).to_owned(),
                        found: path.is_some(),
                        version: path.as_deref().and_then(|p| version(p, arg)),
                        path: path.map(|p| p.display().to_string()),
                        install: (*install).to_owned(),
                    }
                })
            })
            .collect();
        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    })
}

/// GETs a JSON document (`None` offline or on an error status).
fn get_json(url: &str) -> Option<serde_json::Value> {
    let out = Command::new("curl")
        .args(["-fsSL", "--max-time", "10", url])
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    serde_json::from_slice(&out.stdout).ok()
}

/// The newest version where the update installs from: npm's `latest`, or what Homebrew lists
/// (which can lag npm, and is all `brew upgrade` will install).
fn latest(source: &VersionSource) -> Option<String> {
    let (url, pointer) = match source {
        VersionSource::Npm(package) => (
            format!("https://registry.npmjs.org/{package}/latest"),
            "/version",
        ),
        VersionSource::BrewCask(name) => (
            format!("https://formulae.brew.sh/api/cask/{name}.json"),
            "/version",
        ),
        VersionSource::BrewFormula(name) => (
            format!("https://formulae.brew.sh/api/formula/{name}.json"),
            "/versions/stable",
        ),
    };
    let version = get_json(&url)?.pointer(pointer)?.as_str()?.to_owned();
    // Casks write `1.2.3,build`.
    harness::version_number(&version)
}

/// The copy of a harness's CLI Mosim runs: the path from Settings, else the first found.
fn harness_path(h: &dyn Harness, custom: &BTreeMap<String, String>) -> Option<PathBuf> {
    let program = custom.get(h.id()).cloned().unwrap_or_else(|| h.program());
    which::which(program).ok()
}

/// The agent CLIs Settings picks (for coding and for art) with a newer version out (blocking:
/// runs `--version` and asks npm or Homebrew).
#[must_use]
pub fn updates(settings: &Settings) -> Vec<ToolUpdate> {
    let custom = &settings.harness_paths;
    let mut picked: Vec<&'static dyn Harness> = Vec::new();
    for role in [Role::Coding, Role::Art] {
        let h = harness::for_role(role, settings);
        if !picked.iter().any(|p| p.id() == h.id()) {
            picked.push(h);
        }
    }
    std::thread::scope(|scope| {
        let handles: Vec<_> = picked
            .into_iter()
            .map(|h| {
                scope.spawn(move || {
                    let path = harness_path(h, custom)?;
                    let plan = h.update_plan(&path)?;
                    let current = harness::version_number(&version(&path, "--version")?)?;
                    let latest = latest(&plan.source)?;
                    harness::is_newer(&latest, &current).then(|| ToolUpdate {
                        name: h.binary().to_owned(),
                        label: h.label().to_owned(),
                        current,
                        latest,
                        command: harness::shell_line(&plan.command),
                    })
                })
            })
            .collect();
        handles
            .into_iter()
            .filter_map(|h| h.join().ok().flatten())
            .collect()
    })
}

/// The terminal an update runs in (`update-<binary>`); the Agents tab leaves these out.
fn update_pty(tool: &str) -> String {
    format!("update-{tool}")
}

impl Daemon {
    pub(crate) async fn tools_updates(self: &Arc<Self>, _: Empty) -> RpcResult<Vec<ToolUpdate>> {
        let settings = self.settings();
        blocking(move || Ok(updates(&settings))).await
    }

    /// Updates an agent CLI (by its binary name) with its own update command, in a terminal the
    /// UI shows live; Settings checks the version again when it exits.
    pub(crate) async fn tools_update(
        self: &Arc<Self>,
        params: ToolParams,
    ) -> RpcResult<crate::daemon::pty::PtyInfo> {
        let custom = self.settings().harness_paths;
        let daemon = Arc::clone(self);
        blocking(move || {
            let invalid = |e: String| rpc_error(RpcErrorCode::Invalid, e);
            let h = harness::all()
                .into_iter()
                .find(|h| h.binary() == params.tool || h.id() == params.tool)
                .ok_or_else(|| invalid(format!("no agent CLI called {}", params.tool)))?;
            let path = harness_path(h, &custom)
                .ok_or_else(|| invalid(format!("{} isn't installed", h.label())))?;
            let mut command = h
                .update_plan(&path)
                .ok_or_else(|| invalid(format!("{} updates with the app it came in", h.label())))?
                .command;
            // A short PATH (opened from the Finder) still finds npm, brew and node.
            let mut dirs = harness::bin_dirs();
            dirs.extend(
                std::env::var_os("PATH")
                    .map_or_else(Vec::new, |p| std::env::split_paths(&p).collect()),
            );
            if let Some(first) = command.first_mut()
                && !Path::new(first.as_str()).is_absolute()
            {
                let found = mosim_intake::tools::find_bin(first)
                    .ok_or_else(|| invalid(format!("{first} isn't installed")))?;
                *first = found.display().to_string();
            }
            let path_var = std::env::join_paths(dirs).map_err(|e| invalid(e.to_string()))?;
            tracing::info!(tool = h.id(), command = %harness::shell_line(&command), "updating");
            daemon.spawn_pty(PtySpawn {
                id: Some(update_pty(h.binary())),
                project: None,
                title: format!("Update {}", h.label()),
                command,
                cols: 100,
                rows: 12,
                env: vec![
                    ("PATH".to_owned(), path_var.to_string_lossy().into_owned()),
                    // No prompts: nobody types into this terminal.
                    ("HOMEBREW_NO_ENV_HINTS".to_owned(), "1".to_owned()),
                    ("NONINTERACTIVE".to_owned(), "1".to_owned()),
                ],
                session: None,
                on_exit: None,
            })
        })
        .await
    }

    pub(crate) async fn tools_detect(self: &Arc<Self>, _: Empty) -> RpcResult<Vec<ToolInfo>> {
        blocking(|| Ok(detect())).await
    }

    pub(crate) async fn devices_presets(
        self: &Arc<Self>,
        _: Empty,
    ) -> RpcResult<Vec<mosim_project::devices::Device>> {
        blocking(|| Ok(mosim_project::devices::builtin_devices())).await
    }

    pub(crate) async fn keys_state(self: &Arc<Self>, _: Empty) -> RpcResult<KeysState> {
        let daemon = Arc::clone(self);
        blocking(move || Ok(daemon.keys.state())).await
    }

    pub(crate) async fn keys_set(self: &Arc<Self>, params: KeySetParams) -> RpcResult<KeysState> {
        let daemon = Arc::clone(self);
        blocking(move || {
            daemon
                .keys
                .set(&params.name, &params.value)
                .map_err(|e| rpc_error(RpcErrorCode::Invalid, e))?;
            Ok(daemon.keys.state())
        })
        .await
    }
}
