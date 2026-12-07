//! Blueprint (plan `directions-recipes.md`): what the game is, as the Design tab shows
//! it. It reads the game's `docs/` as they are (nothing moves on disk): an overview (the brief's
//! opening, its v0.1 mark, the latest decisions, the open questions, the design board), then each
//! docs folder with its docs. A doc's state comes only from the tasks whose `touches` say
//! `doc:<id>`, and the recipes it names only from `recipe:<direction>/<id>` written in it.

use std::collections::BTreeMap;

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::docs::{self, Decision, DocEntry};
use crate::error::Result;
use crate::releases::{self, TaskStatus};
use crate::util::split_frontmatter;

/// Docs the overview shows, so they get no tile of their own.
const OVERVIEW_DOCS: [&str; 3] = ["brief", "decisions", "questions"];
/// Folders in the order a reader wants them; others follow by name, `notes` last.
const ORDER: [&str; 5] = ["gdd", "world", "features", "content", "economy"];
/// How many of the latest decisions the overview lists.
const LATEST: usize = 4;

/// One line of the brief's `## v0.1 mark`: the metric, its target and where it comes from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BlueprintFact {
    pub label: String,
    pub value: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
}

/// The game in one card.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BlueprintOverview {
    pub name: String,
    /// The brief's first paragraph, as written.
    pub opening: String,
    pub facts: Vec<BlueprintFact>,
    /// The latest decisions, newest first.
    pub decisions: Vec<Decision>,
    pub decision_count: u32,
    /// The open questions (`docs/questions.md`, one per bullet).
    pub questions: Vec<String>,
    /// Things on the design board (arrows and groups aside).
    pub board_items: u32,
}

/// One doc as its tile shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BlueprintDoc {
    pub doc: DocEntry,
    /// The first picture on its board, from the game folder.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    /// Recipes it names (`feel/run-attack`) that exist.
    pub recipes: Vec<String>,
    /// From the tasks that name it: `todo`, `building`, `review` or `done`; none when no task
    /// names it.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<TaskStatus>,
    /// The first release (roadmap order) whose tasks build it.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release: Option<String>,
}

/// One docs folder (its key is the folder's name; `""` holds loose docs).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BlueprintFolder {
    pub key: String,
    pub label: String,
    pub docs: Vec<BlueprintDoc>,
}

/// Everything the Blueprint tab shows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BlueprintState {
    pub overview: BlueprintOverview,
    pub folders: Vec<BlueprintFolder>,
}

/// Builds the Blueprint tab's state.
pub fn state(project: &Project) -> Result<BlueprintState> {
    let all = docs::with_skins(project)?;
    let read = |rel: &str| std::fs::read_to_string(project.root().join(rel)).unwrap_or_default();
    let releases = releases::load(project)?;
    let covers: BTreeMap<String, String> = crate::design::parts(project)
        .into_iter()
        .filter_map(|p| Some((p.doc, p.cover?)))
        .collect();

    // Each doc's tasks, in roadmap order.
    let mut tasks: BTreeMap<String, Vec<(&str, TaskStatus)>> = BTreeMap::new();
    for release in &releases.releases {
        for task in &release.tasks {
            for doc in task.touches.iter().filter_map(|t| t.strip_prefix("doc:")) {
                tasks
                    .entry(doc.to_owned())
                    .or_default()
                    .push((release.id.as_str(), task.status));
            }
        }
    }

    let tile = |doc: &DocEntry| {
        let named = tasks.get(&doc.id);
        BlueprintDoc {
            cover: covers.get(&doc.id).cloned(),
            recipes: named_recipes(project, &read(&doc.path)),
            state: named.map(|t| state_of(&t.iter().map(|(_, s)| *s).collect::<Vec<_>>())),
            release: named.and_then(|t| t.first()).map(|(r, _)| (*r).to_owned()),
            doc: doc.clone(),
        }
    };

    let folders_named: Vec<String> = {
        let mut keys: Vec<String> = all
            .iter()
            .filter_map(|d| d.id.split_once('/').map(|(f, _)| f.to_owned()))
            .collect();
        keys.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| a.cmp(b)));
        keys.dedup();
        keys
    };
    let mut folders: Vec<BlueprintFolder> = Vec::new();
    let loose: Vec<BlueprintDoc> = all
        .iter()
        .filter(|d| {
            !d.id.contains('/')
                && !OVERVIEW_DOCS.contains(&d.id.as_str())
                && !folders_named.contains(&d.id)
        })
        .map(tile)
        .collect();
    if !loose.is_empty() {
        folders.push(BlueprintFolder {
            key: String::new(),
            label: "The game".to_owned(),
            docs: loose,
        });
    }
    for key in &folders_named {
        let mut docs: Vec<BlueprintDoc> = all
            .iter()
            .filter(|d| d.id == *key || d.id.starts_with(&format!("{key}/")))
            .map(tile)
            .collect();
        // The folder's overview leads (`world.md`, `00-…`, `…/overview`), then titles A to Z.
        let leads = |d: &BlueprintDoc| {
            let id = &d.doc.id;
            !(id == key || id.ends_with("/overview") || id.contains("/00-") || id.contains("/0-"))
        };
        docs.sort_by(|a, b| {
            leads(a)
                .cmp(&leads(b))
                .then_with(|| a.doc.title.cmp(&b.doc.title))
        });
        folders.push(BlueprintFolder {
            key: key.clone(),
            label: label_of(key),
            docs,
        });
    }

    Ok(BlueprintState {
        overview: overview(project)?,
        folders,
    })
}

/// The game in one card: the brief's opening and v0.1 mark, the latest decisions, the open
/// questions and how much is on the design board.
fn overview(project: &Project) -> Result<BlueprintOverview> {
    let read = |rel: &str| std::fs::read_to_string(project.root().join(rel)).unwrap_or_default();
    let mut decisions = docs::decisions(project)?;
    let decision_count = u32::try_from(decisions.len()).unwrap_or(u32::MAX);
    decisions.reverse();
    decisions.truncate(LATEST);
    let brief = read("docs/brief.md");
    let shown = crate::design::load_board(project)
        .items
        .iter()
        .filter(|i| {
            !matches!(
                i.kind,
                crate::board::ItemType::Arrow | crate::board::ItemType::Group
            )
        })
        .count();
    Ok(BlueprintOverview {
        name: project.config.name.clone(),
        opening: opening(&brief),
        facts: facts(&brief),
        decisions,
        decision_count,
        questions: bullets(&read("docs/questions.md")),
        board_items: u32::try_from(shown).unwrap_or(u32::MAX),
    })
}

/// Where a folder sits among the others.
fn rank(key: &str) -> usize {
    ORDER
        .iter()
        .position(|o| *o == key)
        .unwrap_or(if key == "notes" { 99 } else { 50 })
}

/// A folder's name as the tab shows it (`world-and-story` → `World and story`, `gdd` → `GDD`).
fn label_of(key: &str) -> String {
    if key == "gdd" {
        return "GDD".to_owned();
    }
    let words = key.replace(['-', '_'], " ");
    let mut chars = words.chars();
    chars
        .next()
        .map(|c| c.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

/// One state for a doc from its tasks: building while any is, waiting for review while any
/// waits, built when all are done, else not started.
fn state_of(statuses: &[TaskStatus]) -> TaskStatus {
    let any = |s: TaskStatus| statuses.contains(&s);
    if any(TaskStatus::Building) {
        TaskStatus::Building
    } else if any(TaskStatus::Review) {
        TaskStatus::Review
    } else if statuses.iter().all(|x| *x == TaskStatus::Done) {
        TaskStatus::Done
    } else {
        TaskStatus::Todo
    }
}

/// The recipes a doc names with `recipe:<direction>/<id>`, that exist, in the order written.
fn named_recipes(project: &Project, text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (at, _) in text.match_indices(crate::recipes::PREFIX) {
        let rest = &text[at + crate::recipes::PREFIX.len()..];
        let end = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '/'))
            .unwrap_or(rest.len());
        let key = rest[..end].trim_end_matches('/');
        if !out.iter().any(|k| k == key) && crate::recipes::load(project, key).is_ok() {
            out.push(key.to_owned());
        }
    }
    out
}

/// The first paragraph after the title.
fn opening(text: &str) -> String {
    let (_, body) = split_frontmatter(text);
    body.split("\n\n")
        .map(str::trim)
        .find(|p| !p.is_empty() && !p.starts_with('#') && !p.starts_with("**"))
        .map(|p| p.split_whitespace().collect::<Vec<_>>().join(" "))
        .unwrap_or_default()
}

/// The brief's `## v0.1 mark` lines: `- playtime: 5 · Poki developer guide`.
fn facts(text: &str) -> Vec<BlueprintFact> {
    let Some(start) = text.find("## v0.1 mark") else {
        return Vec::new();
    };
    text[start..]
        .lines()
        .skip(1)
        .take_while(|l| !l.starts_with("## "))
        .filter_map(|l| l.trim().strip_prefix("- "))
        .filter_map(|l| {
            let (label, rest) = l.split_once(':')?;
            let (value, from) = match rest.split_once(" · ") {
                Some((v, f)) => (v.trim(), Some(f.trim().to_owned())),
                None => (rest.trim(), None),
            };
            Some(BlueprintFact {
                label: label.trim().to_owned(),
                value: value.to_owned(),
                from,
            })
        })
        .collect()
}

/// A doc's bullet lines.
fn bullets(text: &str) -> Vec<String> {
    let (_, body) = split_frontmatter(text);
    body.lines()
        .filter_map(|l| l.trim_start().strip_prefix("- "))
        .map(|l| l.trim().to_owned())
        .filter(|l| !l.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_docs_as_they_are() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let write = |rel: &str, text: &str| {
            let path = project.root().join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        write(
            "docs/brief.md",
            "# Claws\n\nA cozy hotel RPG.\n\n## v0.1 mark\n- playtime: 5 min · Poki guide\n",
        );
        write("docs/questions.md", "# Open\n\n- A cap on the Hotel?\n");
        write(
            "docs/features/fights.md",
            "# Fights\n\nSee recipe:feel/hit.\n",
        );
        write("docs/world.md", "# World\n");
        write(
            ".mosim/direction/recipes/feel/hit.recipe.json",
            r#"{ "name": "Hit" }"#,
        );
        let state = state(&project).unwrap();
        assert_eq!(state.overview.opening, "A cozy hotel RPG.");
        assert_eq!(state.overview.facts[0].value, "5 min");
        assert_eq!(state.overview.questions, ["A cap on the Hotel?"]);
        let features = state.folders.iter().find(|f| f.key == "features").unwrap();
        assert_eq!(features.docs[0].recipes, ["feel/hit"]);
        assert_eq!(features.docs[0].state, None);
        assert_eq!(state.folders[0].label, "The game");
    }
}
