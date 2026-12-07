//! Every skill Mosim gives a game's agents, built in one place. [`crate::install`] writes them at
//! the start of each session, so what an agent loads is never older than the files behind it.
//!
//! Three kinds:
//!
//! - **Mosim's guides** (`mosim`, `mosim-content`…): how Mosim works, the same in every game.
//! - **Tab skills** (`mosim-<section>`): each tab's formats and tools.
//! - **Direction skills** (`direction-<card>`): this game's own decisions, one per direction
//!   (Look, UI, Feel, VFX, Animation, and any the game adds). Built from the card, its recipes and
//!   their dated decisions. Agents keep them current by changing those files (the card's
//!   `skill:` line, its body, a recipe and its `log`), never the skill itself, so every later
//!   session, a release task or a chat, starts with the user's latest decisions.

use std::fmt::Write as _;

use mosim_project::Project;

use crate::direction::{self, DirectionCard};
use crate::recipes::{self, RecipeInfo};
use crate::sections::Registry;

/// One skill: `<name>/SKILL.md` and the guides beside it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Skill {
    pub name: String,
    pub text: String,
    /// More files beside `SKILL.md` (`craft.md`), as `(file, text)`.
    pub extras: Vec<(String, String)>,
}

/// A direction skill's name prefix (`direction-feel`).
pub const DIRECTION_PREFIX: &str = "direction-";

/// How many of the latest decisions a direction skill lists; the recipes have the rest.
const LATEST: usize = 6;

/// Skills for any work, not one tab's: `(name, SKILL.md)`.
const GUIDES: &[(&str, &str)] = &[
    (
        "mosim",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/mosim-skill.md"
        )),
    ),
    (
        "mosim-content",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/content-skill.md"
        )),
    ),
    (
        "mosim-board",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/board-skill.md"
        )),
    ),
    (
        "mosim-mockups",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/mockup-skill.md"
        )),
    ),
    (
        "mosim-test",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../sections/test-skill.md"
        )),
    ),
];

/// Every skill for this game: the tabs', Mosim's guides, then one per direction.
#[must_use]
pub fn all(project: &Project, registry: &Registry) -> Vec<Skill> {
    let mut out: Vec<Skill> = registry
        .all()
        .iter()
        .filter(|s| !s.skill.trim().is_empty())
        .map(|s| Skill {
            name: s.skill_name(),
            text: s.skill.clone(),
            extras: s.extras.clone(),
        })
        .collect();
    out.extend(GUIDES.iter().map(|(name, text)| Skill {
        name: (*name).to_owned(),
        text: (*text).to_owned(),
        extras: Vec::new(),
    }));
    out.extend(directions(project));
    out
}

/// One skill per direction card (rules get none), with its recipes.
#[must_use]
pub fn directions(project: &Project) -> Vec<Skill> {
    let cards = match direction::load_cards(project) {
        Ok(cards) => cards,
        Err(err) => {
            tracing::warn!(%err, "could not read the Direction cards");
            return Vec::new();
        }
    };
    let book = recipes::load_all(project, None);
    cards
        .iter()
        .filter(|c| !c.rule)
        .map(|card| {
            let own: Vec<&RecipeInfo> = book
                .recipes
                .iter()
                .filter(|r| r.recipe.direction == card.id)
                .collect();
            Skill {
                name: skill_name(&card.id),
                text: direction_skill(card, &own),
                extras: Vec::new(),
            }
        })
        .collect()
}

/// `feel` → `direction-feel`.
#[must_use]
pub fn skill_name(card: &str) -> String {
    format!("{DIRECTION_PREFIX}{card}")
}

/// The line that makes an agent load it: the card's own `skill:` line, or a plain one until the
/// direction's agent writes it.
#[must_use]
pub fn description(card: &DirectionCard) -> String {
    card.skill.clone().unwrap_or_else(|| {
        format!(
            "{} direction for this game. Load before making or changing its {}.",
            card.title,
            card.title.to_lowercase()
        )
    })
}

/// A direction's skill: its description, the direction in a few lines, its recipes one line
/// each, the latest decisions, and where the rest is. It points and never pastes a recipe.
#[must_use]
pub fn direction_skill(card: &DirectionCard, recipes: &[&RecipeInfo]) -> String {
    let id = &card.id;
    // A JSON string is a valid YAML scalar, whatever the line holds (colons, quotes).
    let description = serde_json::to_string(&description(card)).unwrap_or_default();
    let mut out = format!(
        "---\nname: {}\ndescription: {description}\n---\n\n# {}: this game's direction\n\n\
         What the user decided about this game's {}. Mosim writes this file at the start of every session from \
         `{}` and the recipes in `.mosim/direction/recipes/{id}/`; change those, never this file.\n",
        skill_name(id),
        card.title,
        card.title.to_lowercase(),
        card.path,
    );
    let body = card
        .body
        .lines()
        .skip_while(|l| l.trim().is_empty() || l.starts_with("# "))
        .collect::<Vec<_>>()
        .join("\n");
    let body = body.trim();
    out.push_str("\n## The direction\n\n");
    out.push_str(if body.is_empty() {
        "Not written yet."
    } else {
        body
    });
    out.push('\n');

    out.push_str("\n## Recipes\n\n");
    if recipes.is_empty() {
        out.push_str("None yet.\n");
    }
    for info in recipes {
        out.push_str(&recipe_line(info));
        out.push('\n');
    }

    let latest = latest_decisions(card, recipes);
    if !latest.is_empty() {
        out.push_str("\n## Latest decisions\n\n");
        for line in latest {
            let _ = writeln!(out, "- {line}");
        }
    }

    let _ = write!(
        out,
        "\n## Using it\n\n\
         - `mosim recipe list {id}` shows each recipe with where the game uses it and what is older or not built yet; \
         `mosim recipe show {id}/<recipe>` prints one step by step.\n\
         - A recipe's board, `mosim board status recipe:{id}/<recipe>`, holds what the user brought and said for it: \
         the place to start.\n\
         - `mosim show <what> --beside clip:<file>@<s>` lays the reference beside the game at the same times.\n\
         - A file built from a recipe names it (`\"recipe\": \"{id}/<recipe>\"`, a layer made for a step \
         `\"step\": \"<step id>\"`, steps done in plain code in `\"steps\"`), so Mosim can tell what was made from what.\n\
         - When the user decides something new about the {lower}, write it where it lives (the recipe and a line in \
         its `log`, or this card), so the next agent starts from it. `recipes.md` in the `mosim-game` skill says how.\n\
         - The long background: `{full}`.\n",
        lower = card.title.to_lowercase(),
        full = card.full_path,
    );
    out
}

/// One recipe as a line: its name, effort, steps, the recipes it uses, its first sentence and its
/// ref.
fn recipe_line(info: &RecipeInfo) -> String {
    let r = &info.recipe;
    let mut facts = Vec::new();
    if !r.effort.trim().is_empty() {
        facts.push(r.effort.trim().to_owned());
    }
    match r.steps.len() {
        0 => {}
        1 => facts.push("1 step".to_owned()),
        n => facts.push(format!("{n} steps")),
    }
    let mut about = facts.join(", ");
    if !r.uses.is_empty() {
        if !about.is_empty() {
            about.push_str("; ");
        }
        let _ = write!(about, "uses {}", r.uses.join(", "));
    }
    let about = if about.is_empty() {
        String::new()
    } else {
        format!(" ({about})")
    };
    let words = first_sentence(&r.words);
    let words = if words.is_empty() {
        String::new()
    } else {
        format!(": {words}")
    };
    format!(
        "- **{}**{about}{words} `recipe:{}`",
        r.name.trim(),
        info.key
    )
}

fn first_sentence(text: &str) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match text.find(". ") {
        Some(i) => text[..=i].to_owned(),
        None => text,
    }
}

/// The user's newest decisions, dated, newest first: their lines in the recipes' logs and the
/// learned lines they accepted on the card.
fn latest_decisions(card: &DirectionCard, recipes: &[&RecipeInfo]) -> Vec<String> {
    let mut dated: Vec<(String, String)> = Vec::new();
    for info in recipes {
        for entry in &info.recipe.log {
            if entry.by.trim() == "user" && !entry.text.trim().is_empty() {
                dated.push((
                    entry.at.clone(),
                    format!(
                        "{} · {}: {}",
                        entry.at,
                        info.recipe.name.trim(),
                        entry.text.trim()
                    ),
                ));
            }
        }
    }
    for line in &card.learned {
        // Learned lines end `(from <source>, <date>)`.
        let date = line
            .trim_end_matches(')')
            .rsplit(", ")
            .next()
            .filter(|d| d.len() == 10 && d.as_bytes()[4] == b'-')
            .unwrap_or("")
            .to_owned();
        dated.push((date, line.clone()));
    }
    // Newest first; a line with no date keeps its place after the dated ones.
    dated.sort_by(|a, b| b.0.cmp(&a.0));
    dated.into_iter().take(LATEST).map(|(_, l)| l).collect()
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
    fn one_skill_per_direction_with_its_recipes_and_decisions() {
        let (_dir, project) = project();
        direction::ensure_default_cards(&project).unwrap();
        let card = project.direction_dir().join("feel.md");
        let text = std::fs::read_to_string(&card).unwrap();
        std::fs::write(
            &card,
            text.replace(
                "card: feel\n",
                "card: feel\nskill: \"Claw x Crown's feel: hits, crits. Load before making any of them.\"\n",
            ),
        )
        .unwrap();
        let dir = project.direction_dir().join("recipes/feel");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("run-attack.recipe.json"),
            r#"{ "name": "Run attack", "words": "The hero dashes in and hits. Then more.", "effort": "showpiece",
                 "steps": [{ "id": "punch" }], "uses": ["vfx/burst"],
                 "log": [{ "at": "2026-12-06", "by": "user", "text": "No shake." },
                         { "at": "2026-12-07", "by": "agent", "text": "Measured the ring." }] }"#,
        )
        .unwrap();
        direction::learn(&project, "feel", "Hits always freeze", "user", true).unwrap();

        let skills = directions(&project);
        let names: Vec<&str> = skills.iter().map(|s| s.name.as_str()).collect();
        // Rules (pitch, code, responsive, done) get none.
        assert_eq!(
            names,
            [
                "direction-look",
                "direction-ui",
                "direction-feel",
                "direction-vfx",
                "direction-animation",
                "direction-audio",
                "direction-writing"
            ]
        );
        let feel = &skills[2].text;
        assert!(feel.contains(
            "description: \"Claw x Crown's feel: hits, crits. Load before making any of them.\""
        ));
        assert!(feel.contains(
            "- **Run attack** (showpiece, 1 step; uses vfx/burst): The hero dashes in and hits. `recipe:feel/run-attack`"
        ));
        assert!(feel.contains("2026-12-06 · Run attack: No shake."));
        assert!(feel.contains("Hits always freeze"));
        assert!(!feel.contains("Measured the ring"));
        assert!(skills[0].text.contains(
            "description: \"Look direction for this game. Load before making or changing its look.\""
        ));
        assert!(skills[0].text.contains("None yet."));
    }
}
