//! Harnesses: the agent CLIs Mosim drives (Claude Code, Codex, OMP, Pi, `OpenCode`, and any added later).
//!
//! Every session runs the CLI's own interactive screen in a terminal (a PTY the UI shows), so
//! Mosim never reads its screen. It learns what happens from two side channels instead: the
//! CLI's hooks (`mosim session hook <kind>`, appended to the session's `hooks.jsonl`) and the
//! CLI's own session log (a transcript file it writes anyway), which the runner tails.
//!
//! Everything CLI-specific lives behind [`Harness`]: how to launch or resume the screen, how to
//! type a follow-up into it, what its hooks and log lines mean, and which roles it can fill. The
//! runner, the session record, the transcript and the UI only ever see the normalized
//! [`AgentEvent`]s. Adding a CLI is one file implementing the trait plus one line in [`all`].
//!
//! Mosim never picks a model: a job runs as a [`Role`] and Settings says which harness fills
//! each role. The user sets models, thinking level and accounts inside each CLI.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::settings::{MediaWay, Settings};

/// What a job needs an agent for. Settings says which harness fills each role.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Role {
    /// Plans, code, designs, docs: every job but drawing.
    #[default]
    Coding,
    /// Drawing pictures (`mosim art start`): Settings' Image agent, or the coding agent when
    /// Image is direct.
    Art,
}

impl Role {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Coding => "coding",
            Self::Art => "art",
        }
    }

    /// How the user reads it (`coding agent`).
    #[must_use]
    pub fn noun(self) -> &'static str {
        match self {
            Self::Coding => "coding agent",
            Self::Art => "art agent",
        }
    }
}

/// One normalized event read from a harness's output.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AgentEvent {
    /// The CLI started or resumed a conversation with this id.
    Init {
        cli_session: String,
        model: Option<String>,
    },
    /// The CLI's own session log is (now) this file: the runner tails it.
    Log { path: PathBuf },
    /// The user typed a prompt into the terminal themselves.
    Prompt,
    /// Tokens so far under `key` (a message id, or `total` for a running count): a later
    /// event with the same key replaces the earlier one, so repeats never double count. Counted
    /// for the context size (handoff), never priced by Mosim. `cost` is what the CLI itself says
    /// this request cost (OMP's log), when it says.
    Usage {
        key: String,
        usage: Usage,
        cost: Option<f64>,
    },
    /// What the CLI itself says its conversation has cost so far (Claude Code's status line,
    /// OMP's log). The only model cost Mosim shows: the runner adds what it grew by since the
    /// last one.
    CliCost { total_usd: f64 },
    /// Money spent outside the model's tokens (a paid API Mosim called for the session, see
    /// [`Spend`]). Not from a harness: anything metered appends a `spend` hook line.
    Spend(Spend),
    /// Assistant text.
    Text { text: String },
    /// A tool call.
    Tool {
        id: String,
        name: String,
        input: Value,
    },
    /// A tool's result.
    ToolResult {
        id: String,
        ok: bool,
        output: String,
    },
    /// A turn finished.
    TurnEnd(TurnEnd),
    /// The user stopped the turn in the terminal (Esc): no turn end follows, the CLI stays open.
    Interrupted,
    /// A failure the harness reported outside a turn.
    Error { message: String },
}

/// One charge that isn't a model's tokens: an ElevenLabs sound, a Seedance video. Every paid
/// call made for a session reports one (`{"kind":"spend","payload":<Spend>}` in its
/// `hooks.jsonl`), and the runner adds it to the session the moment it lands.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Spend {
    /// Unique per charge, so a re-read line never counts twice.
    pub key: String,
    /// Who charged (`elevenlabs`, `seedance`).
    pub source: String,
    pub usd: f64,
    /// True when the price is Mosim's estimate (a credit or token rate), not a bill.
    pub estimated: bool,
    /// What it was, for the transcript (`sfx 2s · 40 credits`).
    pub detail: String,
    /// The project-relative file it made, when it made one (`mosim gen`): the session wrote it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
}

/// The end of one turn.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnEnd {
    /// The turn's final text.
    pub text: Option<String>,
    /// Cost the CLI reported for the turn (none when it doesn't say).
    pub cost_usd: Option<f64>,
    pub usage: Usage,
    pub error: Option<String>,
}

/// Token counts. `TokenUsage` in TypeScript: the index's `Usage` (a use of a ref) has the name.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, rename = "TokenUsage")]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

impl Usage {
    pub fn add(&mut self, other: Usage) {
        self.input += other.input;
        self.output += other.output;
        self.cache_read += other.cache_read;
        self.cache_write += other.cache_write;
    }

    /// Everything the model read this turn (its context size).
    #[must_use]
    pub fn context(&self) -> u64 {
        self.input + self.cache_read + self.cache_write
    }
}

/// What one launch of a harness needs.
#[derive(Debug, Clone, Default)]
pub struct Launch {
    pub cwd: PathBuf,
    /// Stable brief blocks (system prompt).
    pub system: String,
    /// The first (or next) user message. Empty opens the conversation without one (a resume
    /// the user types into).
    pub message: String,
    /// Images attached to the first message (absolute paths): an art request's references.
    /// Harnesses that can attach images pass them; the rest read the paths named in the brief.
    pub images: Vec<PathBuf>,
    /// Continue this CLI conversation instead of starting one.
    pub resume: Option<String>,
    /// The id to give a new CLI conversation, when the harness lets Mosim choose it.
    pub new_session: Option<String>,
    /// Files Mosim writes for the harness (permission settings), inside the session folder.
    pub session_dir: PathBuf,
    /// Mosim's agent folder in the project (`.mosim/local/agents/`): section skills as
    /// `skills/<name>/SKILL.md`. Harnesses that can load skills from a folder point the CLI at
    /// it; the brief names each skill's path for the rest. Nothing goes in the game's own
    /// `.claude/` or `.agents/`.
    pub agent_dir: Option<PathBuf>,
    /// Commands the agent may run without asking (Mosim's own CLI, the game's scripts).
    pub allow: Vec<String>,
    /// Commands it must never run.
    pub deny: Vec<String>,
    /// A command that snapshots a file before a write tool runs (it reads the tool call as
    /// JSON on stdin). Harnesses with pre-tool hooks install it; the runner also snapshots
    /// from the event stream for those without.
    pub snapshot_hook: Option<String>,
    /// A command that checks a shell call against the release guard before it runs (tool call
    /// as JSON on stdin, exit 2 blocks it). Harnesses with pre-tool hooks install it; the
    /// runner also stops a session whose stream shows a blocked command.
    pub guard_hook: Option<String>,
    /// `mosim session hook` as argv: harnesses append the hook kind and register it for their
    /// session start, prompt and turn end events. `None` in tests (the fake CLI writes
    /// `hooks.jsonl` itself).
    pub hook: Option<Vec<String>>,
    /// Folders outside the project the agent reads in place (the user's dropped sources).
    /// Harnesses whose CLI only reads its workspace add them; the rest read them already.
    pub read_dirs: Vec<PathBuf>,
}

/// A process to spawn in the session's terminal.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CommandSpec {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    /// Files to write before spawning (`(path, contents)`).
    pub files: Vec<(PathBuf, String)>,
}

/// An agent CLI.
pub trait Harness: Send + Sync {
    /// Stable id stored in session records (`claude-code`, `codex`).
    fn id(&self) -> &'static str;
    /// Shown in Settings and the Agents tab.
    fn label(&self) -> &'static str;
    /// Whether its prompt hook adds Mosim's hidden note to a typed message (doc 31). Without it
    /// the note is typed in with the message.
    fn hidden_context(&self) -> bool {
        false
    }
    /// The executable name looked up on `PATH`.
    fn binary(&self) -> &'static str;
    /// The roles it can fill (Settings · Agent lists it under each).
    fn roles(&self) -> &'static [Role];
    /// The interactive command for one launch (a new conversation or a resumed one).
    fn command(&self, launch: &Launch) -> CommandSpec;
    /// Parses one line of the CLI's session log into normalized events (none for lines it
    /// ignores).
    fn parse_line(&self, line: &str) -> Vec<AgentEvent>;
    /// Parses one hook call (`kind` as registered in [`Harness::command`], the CLI's JSON).
    fn parse_hook(&self, kind: &str, payload: &Value) -> Vec<AgentEvent>;
    /// Logs beside the main one that hold more usage (Claude Code's subagents write their own
    /// transcripts). The runner tails them for [`AgentEvent::Usage`] only: their words and
    /// tools belong to the subagent, not the session's transcript.
    fn side_logs(&self, _log: &std::path::Path) -> Vec<PathBuf> {
        Vec::new()
    }
    /// The CLI's own files for one conversation (`cli_session`, logged at `log`): they go when
    /// its session is removed. Only files named for that conversation, so nothing else is hit.
    fn conversation_files(&self, log: &Path, cli_session: &str) -> Vec<PathBuf> {
        if named_for(log, cli_session) {
            vec![log.to_path_buf()]
        } else {
            Vec::new()
        }
    }
    /// The session log a CLI started in `cwd` since `since` writes, for CLIs whose hooks name
    /// it only at the turn end (Codex): found early, the turn streams. Skips `taken` (other
    /// sessions' logs).
    fn find_log(
        &self,
        _cwd: &Path,
        _since: std::time::SystemTime,
        _taken: &[PathBuf],
    ) -> Option<PathBuf> {
        None
    }
    /// Whether a write tool's event arrives before the write happens (so a snapshot taken from
    /// the stream still sees the old file). False for harnesses that report changes after.
    fn reports_writes_before(&self) -> bool {
        true
    }
    /// The tool names that write files, with the input key holding the path.
    fn write_tools(&self) -> &'static [(&'static str, &'static str)] {
        &[]
    }

    /// Places this CLI installs itself outside the usual bin folders (Claude Code's local
    /// install, the Codex inside the ChatGPT app).
    fn known_installs(&self) -> Vec<PathBuf> {
        Vec::new()
    }
    /// The account the CLI is already signed in with (a Claude or ChatGPT plan), so it needs
    /// no API key. `None` when it isn't, or Mosim can't tell.
    fn login(&self) -> Option<String> {
        None
    }

    /// Every copy of the CLI on this machine: `PATH` first, then the usual bin folders (the
    /// app opened from the Finder gets a short `PATH`), then [`Harness::known_installs`].
    fn installs(&self) -> Vec<PathBuf> {
        let names = exe_names(self.binary());
        let mut found: Vec<PathBuf> = Vec::new();
        let mut seen = Vec::new();
        let candidates = which::which_all(self.binary())
            .into_iter()
            .flatten()
            .chain(
                bin_dirs()
                    .into_iter()
                    .flat_map(|d| names.iter().map(move |n| d.join(n))),
            )
            .chain(self.known_installs());
        for path in candidates {
            if !path.is_file() {
                continue;
            }
            let key = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
            if !seen.contains(&key) {
                seen.push(key);
                found.push(path);
            }
        }
        found
    }

    /// The executable to run: `MOSIM_<ID>_BIN` (tests use a fake CLI), else the first of
    /// [`Harness::installs`], else the bare name.
    fn program(&self) -> String {
        let var = format!(
            "MOSIM_{}_BIN",
            self.id().to_ascii_uppercase().replace('-', "_")
        );
        std::env::var(var).unwrap_or_else(|_| {
            self.installs()
                .first()
                .map_or_else(|| self.binary().to_owned(), |p| p.display().to_string())
        })
    }

    /// The npm package the CLI ships as (Settings · Tools looks up its newest version there).
    fn npm_package(&self) -> Option<&'static str> {
        None
    }
    /// How the copy at `program` updates and where its newest version is listed. `None` when
    /// something else updates it (the app it came inside).
    fn update_plan(&self, program: &Path) -> Option<UpdatePlan> {
        default_update(program, self.npm_package()?)
    }

    /// Whether the CLI is installed (at `custom` when the user set a path).
    fn available(&self, custom: Option<&str>) -> bool {
        which::which(custom.unwrap_or(&self.program())).is_ok()
    }
}

/// The home folder, from `HOME` (`USERPROFILE` on Windows).
#[must_use]
pub fn home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .filter(|h| !h.is_empty())
        .map(PathBuf::from)
}

/// A folder from an environment variable (`CODEX_HOME`), when it is set.
#[must_use]
pub fn env_dir(var: &str) -> Option<PathBuf> {
    std::env::var_os(var)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// The file names a CLI called `name` can have in a bin folder (`codex.exe`, npm's `codex.cmd`).
#[must_use]
pub fn exe_names(name: &str) -> Vec<String> {
    if cfg!(windows) {
        vec![format!("{name}.exe"), format!("{name}.cmd")]
    } else {
        vec![name.to_owned()]
    }
}

/// Where installers put agent CLIs (npm, pnpm, bun, Volta, nvm, Homebrew, Nix, Snap, `WinGet`,
/// Scoop, the user's local bin), for when `PATH` is short. Agent processes get these on their
/// `PATH` too, so a Node-based CLI finds `node`.
#[must_use]
pub fn bin_dirs() -> Vec<PathBuf> {
    let npm_bin = if cfg!(windows) { "" } else { "bin" };
    let mut dirs: Vec<PathBuf> = [
        env_dir("NPM_CONFIG_PREFIX").map(|d| d.join(npm_bin)),
        env_dir("PNPM_HOME"),
        env_dir("BUN_INSTALL").map(|d| d.join("bin")),
        env_dir("VOLTA_HOME").map(|d| d.join("bin")),
    ]
    .into_iter()
    .flatten()
    .collect();
    if let Some(home) = home() {
        for d in [
            ".local/bin",
            ".npm-global/bin",
            ".bun/bin",
            ".volta/bin",
            ".yarn/bin",
            "bin",
            ".local/share/pnpm",
            "Library/pnpm",
            ".nix-profile/bin",
            ".linuxbrew/bin",
            "scoop/shims",
        ] {
            dirs.push(home.join(d));
        }
        // nvm's newest Node, where `npm i -g` put CLIs when nvm is in use.
        let nvm = env_dir("NVM_DIR").unwrap_or_else(|| home.join(".nvm"));
        if let Some(newest) = std::fs::read_dir(nvm.join("versions/node"))
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .max_by_key(|p| node_version(p))
        {
            dirs.push(newest.join("bin"));
        }
    }
    if let Some(app_data) = env_dir("APPDATA") {
        dirs.push(app_data.join("npm"));
    }
    if let Some(local) = env_dir("LOCALAPPDATA") {
        dirs.push(local.join("pnpm"));
        dirs.push(local.join("Microsoft/WinGet/Links"));
    }
    for d in [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/home/linuxbrew/.linuxbrew/bin",
        "/usr/bin",
        "/snap/bin",
        "/nix/var/nix/profiles/default/bin",
    ] {
        dirs.push(PathBuf::from(d));
    }
    dirs
}

/// `v22.11.0` → `(22, 11, 0)`, to pick nvm's newest Node.
fn node_version(dir: &Path) -> (u32, u32, u32) {
    let name = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let mut parts = name
        .trim_start_matches('v')
        .split('.')
        .map(|p| p.parse().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

/// Where a CLI's newest version is listed: the channel its update command installs from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VersionSource {
    /// The npm registry's `latest` tag.
    Npm(String),
    /// A Homebrew cask (`brew upgrade --cask` installs what Homebrew lists, which can lag npm).
    BrewCask(String),
    /// A Homebrew formula.
    BrewFormula(String),
}

/// How a CLI updates (Settings · Tools).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdatePlan {
    pub command: Vec<String>,
    pub source: VersionSource,
}

/// The Homebrew cask or formula a path is installed from (`…/Caskroom/<name>/<version>/…`).
#[must_use]
pub fn brew_package(program: &Path) -> Option<VersionSource> {
    let real = std::fs::canonicalize(program).unwrap_or_else(|_| program.to_path_buf());
    let parts: Vec<String> = real
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    let at = |dir: &str| {
        parts
            .iter()
            .position(|p| p == dir)
            .and_then(|i| parts.get(i + 1).cloned())
    };
    at("Caskroom")
        .map(VersionSource::BrewCask)
        .or_else(|| at("Cellar").map(VersionSource::BrewFormula))
}

/// How most CLIs update: Homebrew for a Homebrew copy, none inside an app bundle, else npm.
#[must_use]
pub fn default_update(program: &Path, package: &str) -> Option<UpdatePlan> {
    let real = std::fs::canonicalize(program).unwrap_or_else(|_| program.to_path_buf());
    // Inside a desktop app (macOS `.app`, an Electron app's `resources`): the app updates it.
    let real = real.to_string_lossy().replace('\\', "/");
    if real.contains(".app/") || real.contains("/resources/") {
        return None;
    }
    Some(match brew_package(program) {
        Some(VersionSource::BrewCask(name)) => UpdatePlan {
            command: vec![
                "brew".into(),
                "upgrade".into(),
                "--cask".into(),
                name.clone(),
            ],
            source: VersionSource::BrewCask(name),
        },
        Some(VersionSource::BrewFormula(name)) => UpdatePlan {
            command: vec!["brew".into(), "upgrade".into(), name.clone()],
            source: VersionSource::BrewFormula(name),
        },
        _ => UpdatePlan {
            command: vec![
                "npm".into(),
                "install".into(),
                "-g".into(),
                format!("{package}@latest"),
            ],
            source: VersionSource::Npm(package.to_owned()),
        },
    })
}

/// The first `x.y.z` in a `--version` line (`codex-cli 0.46.0` → `0.46.0`).
#[must_use]
pub fn version_number(text: &str) -> Option<String> {
    text.split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .map(|t| t.trim_matches('.'))
        .find(|t| t.split('.').count() >= 3 && t.split('.').all(|p| !p.is_empty()))
        .map(str::to_owned)
}

/// Whether version `latest` is newer than `current` (dotted numbers; pre-release tags ignored).
#[must_use]
pub fn is_newer(latest: &str, current: &str) -> bool {
    let parts = |v: &str| -> Vec<u64> {
        v.split(['-', '+'])
            .next()
            .unwrap_or_default()
            .split('.')
            .map(|p| p.parse().unwrap_or(0))
            .collect()
    };
    parts(latest) > parts(current)
}

static CLAUDE: super::claude::ClaudeCode = super::claude::ClaudeCode;
static CODEX: super::codex::Codex = super::codex::Codex;
static OMP: super::omp::Omp = super::omp::Omp;
static PI: super::pi::Pi = super::pi::Pi;
static OPENCODE: super::opencode::OpenCode = super::opencode::OpenCode;

/// Whether a CLI's file is named for this conversation (its id in the file name).
#[must_use]
pub fn named_for(path: &Path, cli_session: &str) -> bool {
    !cli_session.is_empty()
        && path
            .file_stem()
            .is_some_and(|s| s.to_string_lossy().contains(cli_session))
}

/// Every known harness. Add new CLIs here.
#[must_use]
pub fn all() -> Vec<&'static dyn Harness> {
    vec![&CLAUDE, &CODEX, &OMP, &PI, &OPENCODE]
}

/// The harness with this id.
#[must_use]
pub fn get(id: &str) -> Option<&'static dyn Harness> {
    all().into_iter().find(|h| h.id() == id)
}

/// The harness that fills `role`: the user's pick from Settings when it can, else the first
/// harness that does. With Image set to direct, the coding agent draws (with `mosim gen image`).
#[must_use]
pub fn for_role(role: Role, settings: &Settings) -> &'static dyn Harness {
    let image = &settings.media.image;
    let (role, id) = match role {
        Role::Art if image.way == MediaWay::Agent => (Role::Art, image.agent.as_str()),
        _ => (Role::Coding, settings.agents.coding.as_str()),
    };
    get(id)
        .filter(|h| h.roles().contains(&role))
        .or_else(|| all().into_iter().find(|h| h.roles().contains(&role)))
        .unwrap_or(&CLAUDE)
}

/// Art can be drawn: the harness that draws (see [`for_role`]) is installed (or at its path).
#[must_use]
pub fn art_ready(settings: &Settings) -> bool {
    let h = for_role(Role::Art, settings);
    h.available(settings.harness_paths.get(h.id()).map(String::as_str))
}

/// A harness as Settings shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct HarnessInfo {
    pub id: String,
    pub label: String,
    pub binary: String,
    pub available: bool,
    /// The copy Mosim runs: the saved choice, else the first found.
    pub path: Option<String>,
    /// Every copy found on this machine, to pick from.
    pub installs: Vec<String>,
    /// The plan the CLI is signed in with (no API key needed), when Mosim can tell.
    pub login: Option<String>,
    /// The roles it can fill.
    pub roles: Vec<Role>,
}

/// Every harness with whether it's installed (custom paths from Settings win).
#[must_use]
pub fn infos(custom: &BTreeMap<String, String>) -> Vec<HarnessInfo> {
    all()
        .into_iter()
        .map(|h| {
            let program = custom.get(h.id()).cloned().unwrap_or_else(|| h.program());
            let path = which::which(program).ok();
            HarnessInfo {
                id: h.id().to_owned(),
                label: h.label().to_owned(),
                binary: h.binary().to_owned(),
                available: path.is_some(),
                path: path.map(|p| p.display().to_string()),
                installs: h
                    .installs()
                    .iter()
                    .map(|p| p.display().to_string())
                    .collect(),
                login: h.login(),
                roles: h.roles().to_vec(),
            }
        })
        .collect()
}

/// A POSIX shell command line from argv (`'/path/to/mosim' session hook stop`).
#[must_use]
pub fn shell_line(argv: &[String]) -> String {
    argv.iter()
        .map(|a| {
            if !a.is_empty()
                && a.chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-_./=:@".contains(c))
            {
                a.clone()
            } else {
                format!("'{}'", a.replace('\'', "'\\''"))
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Shortens tool output for the transcript.
#[must_use]
pub fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let cut: String = text.chars().take(max).collect();
    format!("{cut}…")
}
