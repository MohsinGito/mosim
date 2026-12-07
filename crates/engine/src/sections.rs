//! Sections (plan doc 02, part 3): every area of Mosim, built-in or defined by the game, has
//! the same shape: a manifest, an agent skill, schemas and views.

use std::collections::BTreeMap;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::sessions::harness::Role;

/// Per-job blocks the brief compiler adds to the target block. A job gets only the parts it
/// lists: without `target`, the targets stay on the session record but out of the brief.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum BriefPart {
    Target,
    Goldens,
    Usages,
    Lint,
    Docs,
    Checklist,
}

/// A kind of work a section offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct JobSpec {
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// The role that runs it; Settings says which agent CLI fills the role.
    #[serde(default)]
    pub agent: Role,
    #[serde(default)]
    pub brief: Vec<BriefPart>,
    /// The task the agent gets when the user started the job without typing one (a button).
    #[serde(default)]
    pub task: String,
    /// Whether the job makes game content, and so gets the content rules (`make-brief.md`,
    /// where things go, the game's folders). Off for jobs that only read and write reference,
    /// docs or images (intake, design, the art agent drawing).
    #[serde(default = "yes")]
    pub content: bool,
    /// Direction cards this job gets, when they differ from the section's (`[]`: none).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub direction: Option<Vec<String>>,
    /// A job that only follows a request another agent wrote (the art agent drawing): its brief is
    /// the short drawing note, the game's name and the task, nothing more.
    #[serde(default)]
    pub lean: bool,
}

fn yes() -> bool {
    true
}

/// Where a section sits in the activity bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum SectionGroup {
    Play,
    Game,
    #[serde(alias = "board")]
    Releases,
    Make,
    Run,
    /// Build and publish (doc 16).
    Ship,
}

/// `section.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SectionManifest {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// What an agent makes here, in plain words ("screens, popups, HUD pieces"). Feeds the
    /// "Where things go" map every agent gets; empty leaves the section off the map.
    #[serde(default)]
    pub makes: String,
    /// Where the user sees what was made (`Animation tab`).
    #[serde(default)]
    pub shows: String,
    /// A lucide icon name.
    #[serde(default)]
    pub icon: String,
    pub group: SectionGroup,
    #[serde(default)]
    pub owns: Vec<String>,
    /// Direction cards this section's jobs get.
    #[serde(default)]
    pub direction: Vec<String>,
    #[serde(default)]
    pub jobs: BTreeMap<String, JobSpec>,
    /// View spec ids under `views/` (doc 09), in tab order. Empty: every view file, by name.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub views: Vec<String>,
    /// The adapter the views call (`.mosim/adapters/liveops.ts`). Default:
    /// `.mosim/adapters/<id>.ts`.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adapter: Option<String>,
    /// Default refresh of the views' data, in seconds.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh: Option<u32>,
}

impl SectionManifest {
    /// The adapter file the section's views call, project-relative.
    #[must_use]
    pub fn adapter_path(&self) -> String {
        self.adapter
            .clone()
            .unwrap_or_else(|| format!(".mosim/adapters/{}.ts", self.id))
    }
}

/// A loaded section.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Section {
    #[serde(flatten)]
    pub manifest: SectionManifest,
    /// The agent skill (`skill.md`), frontmatter included.
    pub skill: String,
    pub builtin: bool,
    /// More guide files installed beside the skill (`craft.md`), as `(file, text)`.
    #[serde(skip)]
    #[ts(skip)]
    pub extras: Vec<(String, String)>,
}

impl Section {
    /// The installed skill's name (`mosim-ui`).
    #[must_use]
    pub fn skill_name(&self) -> String {
        format!("mosim-{}", self.manifest.id)
    }
}

macro_rules! builtin_sections {
    ($($id:literal),* $(,)?) => {
        const BUILTIN: &[(&str, &str, &str)] = &[
            $(($id,
               include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../sections/", $id, "/section.json")),
               include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../sections/", $id, "/skill.md")))),*
        ];
    };
}

builtin_sections!(
    "game",
    "release",
    "play",
    "ui",
    "feel",
    "audio",
    "art",
    "characters",
    "studio",
    "liveops",
    "monetization",
    "economy",
    "config",
    "intake",
    "design",
    "build",
    "animation",
    "retention",
);

/// Guide files a built-in section ships beside its skill: `(section, file, text)`.
const BUILTIN_EXTRAS: &[(&str, &str, &str)] = &[
    (
        "animation",
        "craft.md",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/animation/craft.md"
        )),
    ),
    (
        "animation",
        "rigging.md",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/animation/rigging.md"
        )),
    ),
    (
        "release",
        "plan.md",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/release/plan.md"
        )),
    ),
    (
        "release",
        "preproduction.md",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/release/preproduction.md"
        )),
    ),
    (
        "release",
        "reskin.md",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/release/reskin.md"
        )),
    ),
    (
        "release",
        "build.md",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/release/build.md"
        )),
    ),
    (
        "game",
        "recipes.md",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/game/recipes.md"
        )),
    ),
    (
        "design",
        "data.md",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/design/data.md"
        )),
    ),
    (
        "design",
        "board.md",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/design/board.md"
        )),
    ),
    (
        "design",
        "docs.md",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/design/docs.md"
        )),
    ),
    (
        "design",
        "questions.md",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/design/questions.md"
        )),
    ),
];

fn builtin_extras(id: &str) -> Vec<(String, String)> {
    BUILTIN_EXTRAS
        .iter()
        .filter(|(s, _, _)| *s == id)
        .map(|(_, f, t)| ((*f).to_owned(), (*t).to_owned()))
        .collect()
}

/// Block 1 of every brief: how Mosim works.
pub const CORE_BRIEF: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../sections/core-brief.md"
));

/// Block 1 of a lean job's brief (the art agent drawing a request): where it is and how to finish.
pub const DRAW_BRIEF: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../sections/draw-brief.md"
));

/// What Mosim shows and what it needs from the agent (scenes, actors, screens, feel, theme,
/// Scenarios): part of every content job's brief.
pub const MAKE_BRIEF: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../sections/make-brief.md"
));

/// The plugin-first authoring note, the A9 measurement's other arm (plan doc 25): agents create
/// everything through the plugin.
pub const AUTHORING_PLUGIN_FIRST_BRIEF: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../sections/authoring-plugin-first.md"
));

fn section(manifest: SectionManifest, skill: String, builtin: bool) -> Section {
    let extras = if builtin {
        builtin_extras(&manifest.id)
    } else {
        Vec::new()
    };
    Section {
        manifest,
        skill,
        builtin,
        extras,
    }
}

/// A game's `section.json` laid over a built-in manifest (jobs merge one level deep).
fn overlay(base: &SectionManifest, game: serde_json::Value) -> serde_json::Value {
    let mut merged = serde_json::to_value(base).unwrap_or_default();
    let (Some(out), serde_json::Value::Object(game)) = (merged.as_object_mut(), game) else {
        return merged;
    };
    for (key, value) in game {
        match (key.as_str(), out.get_mut(&key), value) {
            ("jobs", Some(serde_json::Value::Object(jobs)), serde_json::Value::Object(more)) => {
                jobs.extend(more);
            }
            (_, _, value) => {
                out.insert(key, value);
            }
        }
    }
    merged
}

/// The sections a project sees: built-ins plus `.mosim/sections/<id>/` (a game section with a
/// built-in's id replaces it).
#[derive(Debug, Clone)]
pub struct Registry {
    sections: Vec<Section>,
}

impl Registry {
    /// Built-in sections only.
    #[must_use]
    pub fn builtin() -> Self {
        let sections = BUILTIN
            .iter()
            .map(|(id, manifest, skill)| {
                let manifest: SectionManifest = serde_json::from_str(manifest)
                    .unwrap_or_else(|e| panic!("built-in section {id} is invalid: {e}"));
                section(manifest, (*skill).to_owned(), true)
            })
            .collect();
        Self::from_sections(sections)
    }

    /// Built-ins plus the game's own sections. A broken game section is skipped with a warning.
    /// A game section with a built-in's id is an overlay: its fields replace the built-in's,
    /// its jobs join the built-in's, and its `skill.md` (if any) replaces the built-in skill.
    #[must_use]
    pub fn load(project: &Project) -> Self {
        let mut sections = Self::builtin().sections;
        let dir = project.sections_dir();
        let mut entries: Vec<_> = std::fs::read_dir(&dir)
            .map(|rd| rd.flatten().map(|e| e.path()).collect())
            .unwrap_or_default();
        entries.sort();
        for path in entries {
            let manifest_path = path.join("section.json");
            if !manifest_path.is_file() {
                continue;
            }
            let raw: serde_json::Value = match fsutil::read_json(&manifest_path) {
                Ok(m) => m,
                Err(err) => {
                    tracing::warn!(%err, "skipping game section");
                    continue;
                }
            };
            let id = raw.get("id").and_then(serde_json::Value::as_str);
            let base = sections
                .iter()
                .position(|s| s.builtin && Some(s.manifest.id.as_str()) == id);
            let merged = match base {
                Some(i) => overlay(&sections[i].manifest, raw),
                None => raw,
            };
            let manifest: SectionManifest = match serde_json::from_value(merged) {
                Ok(m) => m,
                Err(err) => {
                    tracing::warn!(%err, path = %manifest_path.display(), "skipping game section");
                    continue;
                }
            };
            let own_skill = std::fs::read_to_string(path.join("skill.md")).ok();
            if let Some(i) = base {
                let builtin = sections.remove(i);
                let skill = own_skill
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(builtin.skill);
                sections.insert(i, section(manifest, skill, true));
            } else {
                sections.retain(|s| s.manifest.id != manifest.id);
                sections.push(section(manifest, own_skill.unwrap_or_default(), false));
            }
        }
        Self::from_sections(sections)
    }

    fn from_sections(sections: Vec<Section>) -> Self {
        Self { sections }
    }

    #[must_use]
    pub fn all(&self) -> &[Section] {
        &self.sections
    }

    #[must_use]
    pub fn get(&self, id: &str) -> Option<&Section> {
        self.sections.iter().find(|s| s.manifest.id == id)
    }

    /// The job spec for `section.job`.
    pub fn job(&self, section: &str, job: &str) -> Result<(&Section, &JobSpec)> {
        let s = self
            .get(section)
            .ok_or_else(|| Error::NotFound(format!("section {section}")))?;
        let spec = s
            .manifest
            .jobs
            .get(job)
            .ok_or_else(|| Error::NotFound(format!("job {section}.{job}")))?;
        Ok((s, spec))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtins_load_with_jobs() {
        let registry = Registry::builtin();
        assert_eq!(registry.all().len(), 18);
        for s in registry.all() {
            assert!(!s.manifest.jobs.is_empty(), "{}", s.manifest.id);
            assert!(s.manifest.direction.len() <= 4, "{}", s.manifest.id);
        }
        // Only drawing runs on the art agent.
        let (_, tweak) = registry.job("ui", "tweak").unwrap();
        assert_eq!(tweak.agent, Role::Coding);
        for s in registry.all() {
            for (name, job) in &s.manifest.jobs {
                let art = s.manifest.id == "art"
                    && ["generate", "change", "picture"].contains(&name.as_str());
                assert_eq!(job.agent == Role::Art, art, "{}.{name}", s.manifest.id);
            }
        }
        assert!(registry.job("ui", "nope").is_err());
        assert!(CORE_BRIEF.contains("mosim done"));
        // The content guide names every part Mosim shows (doc 31).
        for part in [
            "Scene",
            "Actor",
            "Screen",
            "Moment",
            "Config",
            "Kit",
            "Scenario",
            "mosim-content",
        ] {
            assert!(MAKE_BRIEF.contains(part), "{part}");
        }
    }
}
