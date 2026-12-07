//! User settings that steer the engine (`~/.mosim/settings.json`).

use std::collections::BTreeMap;
use std::path::Path;

use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::sessions::harness::Role;

/// How long a gate command (the game's typecheck, tests, build) may run, in seconds.
pub const GATE_TIMEOUT_SECS: u64 = 600;

/// Budgets in US dollars; `None` means no limit.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Budgets {
    pub per_day: Option<f64>,
    #[serde(alias = "perCard")]
    pub per_task: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
#[allow(clippy::struct_excessive_bools)]
pub struct Settings {
    /// Which agent CLI fills each role. Mosim starts it with the job and nothing else: models,
    /// thinking level and accounts are set inside each CLI.
    pub agents: Agents,
    /// Who makes pictures, video and sound (Settings · Agent): an agent, or Mosim calling a
    /// service directly with the user's key.
    pub media: Media,
    /// Accept learned lines straight away when the user's own words asked for a general change.
    pub auto_accept_learned: bool,
    pub budgets: Budgets,
    /// Commit the work when a Review task is accepted (never pushes).
    pub commit_on_accept: bool,
    /// Build right after a release's plan, without waiting for the user's Build.
    pub auto_build: bool,
    /// Run keeps starting a release's next tasks until it's built; off, Run starts what's next
    /// and nothing else starts when it finishes.
    pub auto_run: bool,
    /// Tasks the Board builds side by side (1-4); above 1 only when their `touches` don't overlap.
    pub queue_parallel: u8,
    /// A custom executable per harness id (`claude-code` → `/opt/claude/bin/claude`).
    pub harness_paths: BTreeMap<String, String>,
    /// A custom executable per intake tool id (`goopdl` → `/opt/goopdl`); tests point these at
    /// fakes.
    pub tool_paths: BTreeMap<String, String>,
    /// At the daily limit: `pause` (finish running sessions, start none) or `stop` (stop them too).
    pub budget_action: BudgetAction,
    /// Context size (tokens) after which a session writes a handoff note and a fresh one goes on.
    pub handoff_tokens: u32,
    /// USD rates for paid generation Mosim prices itself (`mosim gen`), overriding each
    /// provider's default: `elevenlabs.credit` (per credit, from the user's plan),
    /// `seedance.<model>` (per million tokens).
    pub gen_rates: BTreeMap<String, f64>,
    /// How content briefs ask agents to write game code (plan doc 25): `plain` Phaser (the
    /// default) or `plugin-first`, kept only for the A9 measurement that compares the two.
    pub authoring: AuthoringStyle,
}

/// The harness id picked for each role (Settings · Agent).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct Agents {
    pub coding: String,
    pub art: String,
}

impl Default for Agents {
    fn default() -> Self {
        Self {
            coding: "claude-code".into(),
            art: "codex".into(),
        }
    }
}

impl Agents {
    /// The harness id picked for `role`.
    #[must_use]
    pub fn get(&self, role: Role) -> &str {
        match role {
            Role::Coding => &self.coding,
            Role::Art => &self.art,
        }
    }
}

/// How a media job gets made.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum MediaWay {
    /// An agent makes it with its own tools and saves it where Mosim says.
    #[default]
    Agent,
    /// Mosim calls the service itself with the user's key and prices the call.
    Direct,
}

/// Who makes one kind of media.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct MediaPick {
    pub way: MediaWay,
    /// The harness id when `way` is `agent`.
    pub agent: String,
    /// The provider id when `way` is `direct`.
    pub provider: String,
    /// The provider's model; empty means its default.
    pub model: String,
}

impl MediaPick {
    fn new(way: MediaWay, agent: &str, provider: &str) -> Self {
        Self {
            way,
            agent: agent.into(),
            provider: provider.into(),
            model: String::new(),
        }
    }
}

/// The picks per media job (Settings · Agent).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct Media {
    /// AI changes in the picture editor.
    pub image: MediaPick,
    pub video: MediaPick,
    /// Sound effects, music and voice.
    pub sound: MediaPick,
}

impl Default for Media {
    fn default() -> Self {
        Self {
            image: MediaPick::new(MediaWay::Agent, "codex", "openai-image"),
            video: MediaPick::new(MediaWay::Direct, "claude-code", "seedance"),
            sound: MediaPick::new(MediaWay::Direct, "claude-code", "elevenlabs"),
        }
    }
}

impl Media {
    /// The pick for a job (`image`, `video`, `sound`) or a generation kind (`sfx`, `music`,
    /// `voice` are sound).
    #[must_use]
    pub fn for_kind(&self, kind: &str) -> Option<&MediaPick> {
        match kind {
            "image" => Some(&self.image),
            "video" => Some(&self.video),
            "sound" | "sfx" | "music" | "voice" => Some(&self.sound),
            _ => None,
        }
    }
}

/// How content briefs ask agents to write game code.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum AuthoringStyle {
    #[default]
    Plain,
    PluginFirst,
}

/// What happens when the daily budget is spent.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum BudgetAction {
    #[default]
    Pause,
    Stop,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            agents: Agents::default(),
            media: Media::default(),
            auto_accept_learned: false,
            budgets: Budgets::default(),
            commit_on_accept: false,
            auto_build: false,
            auto_run: true,
            queue_parallel: 1,
            harness_paths: BTreeMap::new(),
            tool_paths: BTreeMap::new(),
            budget_action: BudgetAction::Pause,
            handoff_tokens: 150_000,
            gen_rates: BTreeMap::new(),
            authoring: AuthoringStyle::Plain,
        }
    }
}

impl Settings {
    /// Loads settings, falling back to defaults when the file is missing or unreadable.
    #[must_use]
    pub fn load(path: &Path) -> Self {
        if !path.is_file() {
            return Self::default();
        }
        fsutil::read_json(path).unwrap_or_else(|err| {
            tracing::warn!(%err, "settings unreadable; using defaults");
            Self::default()
        })
    }

    pub fn save(&self, path: &Path) -> mosim_project::Result<()> {
        fsutil::write_json(path, self)
    }

    /// Clamps values into their allowed ranges.
    #[must_use]
    pub fn normalized(mut self) -> Self {
        self.queue_parallel = self.queue_parallel.clamp(1, 4);
        self.handoff_tokens = self.handoff_tokens.clamp(20_000, 900_000);
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_settings_still_load_and_agents_default() {
        let old = r#"{"majorModel":"opus","perJob":true,"models":{"ui.tweak":"haiku"},"escalate":true,"nudges":1,"gateTimeoutSecs":60}"#;
        let s: Settings = serde_json::from_str(old).unwrap();
        assert_eq!(s.agents.get(Role::Coding), "claude-code");
        assert_eq!(s.agents.get(Role::Art), "codex");
        let s: Settings = serde_json::from_str(r#"{"agents":{"coding":"omp"}}"#).unwrap();
        assert_eq!(
            (s.agents.coding.as_str(), s.agents.art.as_str()),
            ("omp", "codex")
        );
        assert_eq!(s.media, Media::default());
    }

    #[test]
    fn media_picks_by_kind() {
        let m = Media::default();
        assert_eq!(m.for_kind("sfx").unwrap().provider, "elevenlabs");
        assert_eq!(m.for_kind("video").unwrap().way, MediaWay::Direct);
        assert_eq!(m.for_kind("image").unwrap().way, MediaWay::Agent);
        assert!(m.for_kind("mesh").is_none());
        let s: Settings =
            serde_json::from_str(r#"{"media":{"sound":{"way":"agent","agent":"codex"}}}"#).unwrap();
        assert_eq!(s.media.sound.way, MediaWay::Agent);
        assert_eq!(s.media.image, Media::default().image);
    }
}
