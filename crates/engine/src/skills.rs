//! Every skill Mosim gives a game's agents, built in one place. [`crate::install`] writes them at
//! the start of each session, so what an agent loads is never older than the files behind it.
//!
//! Three kinds:
//!
//! - **Mosim's guides** (`mosim`, `mosim-content`…): how Mosim works, the same in every game.
//! - **Tab skills** (`mosim-<section>`): each tab's formats and tools. A tab with a direction of
//!   its own id (Animation, UI, Feel, Sound) carries that direction inside, so an agent loads one
//!   skill for the area and gets both how it works and what this game decided.
//! - **Direction skills** (`direction-<card>`): the other directions (Look, VFX, Writing, and any
//!   the game adds), one each.
//!
//! A direction's part is built from the card, its recipes and their dated decisions. Agents keep
//! it current by changing those files (the card's `skill:` line, its body, a recipe and its
//! `log`), never the skill itself, so every later session, a release task or a chat, starts with
//! the user's latest decisions.

use std::fmt::Write as _;

use mosim_project::Project;

use crate::direction::{self, DirectionCard};
use crate::recipes::{self, RecipeInfo};
use crate::sections::{Registry, Section};

/// One skill: `<name>/SKILL.md` and the guides beside it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Skill {
    pub name: String,
    pub text: String,
    /// More files beside `SKILL.md` (`craft.md`), as `(file, text)`.
    pub extras: Vec<(String, String)>,
}

/// A direction skill's name prefix (`direction-look`).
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

/// Every skill for this game: the tabs', Mosim's guides, then one per direction no tab carries.
#[must_use]
pub fn all(project: &Project, registry: &Registry) -> Vec<Skill> {
    let cards = cards(project);
    let book = recipes::load_all(project, None);
    let mut out: Vec<Skill> = registry
        .all()
        .iter()
        .filter(|s| !s.skill.trim().is_empty())
        .map(|s| {
            let card = cards.iter().find(|c| c.id == s.manifest.id);
            Skill {
                name: s.skill_name(),
                text: card.map_or_else(
                    || s.skill.clone(),
                    |card| carry(&s.skill, card, &own(&book, card)),
                ),
                extras: s.extras.clone(),
            }
        })
        .collect();
    out.extend(GUIDES.iter().map(|(name, text)| Skill {
        name: (*name).to_owned(),
        text: (*text).to_owned(),
        extras: Vec::new(),
    }));
    out.extend(
        cards
            .iter()
            .filter(|c| home(registry, &c.id).is_none())
            .map(|card| Skill {
                name: skill_name(registry, &card.id),
                text: direction_skill(card, &own(&book, card)),
                extras: Vec::new(),
            }),
    );
    out
}

/// The direction cards that get a skill or a part of one (rules get none).
fn cards(project: &Project) -> Vec<DirectionCard> {
    match direction::load_cards(project) {
        Ok(cards) => cards.into_iter().filter(|c| !c.rule).collect(),
        Err(err) => {
            tracing::warn!(%err, "could not read the Direction cards");
            Vec::new()
        }
    }
}

fn own<'a>(book: &'a recipes::RecipeBook, card: &DirectionCard) -> Vec<&'a RecipeInfo> {
    book.recipes
        .iter()
        .filter(|r| r.recipe.direction == card.id)
        .collect()
}

/// The tab whose skill carries a direction: the one with the card's id.
#[must_use]
pub fn home<'a>(registry: &'a Registry, card: &str) -> Option<&'a Section> {
    registry.get(card).filter(|s| !s.skill.trim().is_empty())
}

/// The skill an agent loads for a direction: its tab's (`feel` → `mosim-feel`), or its own
/// (`look` → `direction-look`).
#[must_use]
pub fn skill_name(registry: &Registry, card: &str) -> String {
    home(registry, card).map_or_else(|| format!("{DIRECTION_PREFIX}{card}"), Section::skill_name)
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

/// A direction's own skill: its description, then [`notes`].
#[must_use]
pub fn direction_skill(card: &DirectionCard, recipes: &[&RecipeInfo]) -> String {
    // A JSON string is a valid YAML scalar, whatever the line holds (colons, quotes).
    let description = serde_json::to_string(&description(card)).unwrap_or_default();
    format!(
        "---\nname: {DIRECTION_PREFIX}{}\ndescription: {description}\n---\n\n# {}: this game's direction\n\n{}",
        card.id,
        card.title,
        notes(card, recipes, false),
    )
}

/// A tab's skill with its direction inside: the card's `skill:` line joins the description, and
/// the direction's part comes last.
#[must_use]
pub fn carry(skill: &str, card: &DirectionCard, recipes: &[&RecipeInfo]) -> String {
    let mut text = match card.skill.as_deref().map(str::trim) {
        Some(more) if !more.is_empty() => add_to_description(skill, more),
        _ => skill.to_owned(),
    };
    if !text.ends_with('\n') {
        text.push('\n');
    }
    text.push('\n');
    text.push_str(&tab_part(card, recipes));
    text
}

/// The direction's part of its tab's skill, as the Direction page shows it.
#[must_use]
pub fn tab_part(card: &DirectionCard, recipes: &[&RecipeInfo]) -> String {
    format!(
        "## This game's {} direction\n\n{}",
        card.title.to_lowercase(),
        notes(card, recipes, true)
    )
}

/// `description:` in a skill's frontmatter with `more` after it.
fn add_to_description(skill: &str, more: &str) -> String {
    let mut done = false;
    let mut out: Vec<String> = skill
        .lines()
        .map(|line| match line.strip_prefix("description:") {
            Some(value) if !done => {
                done = true;
                let value = value.trim();
                let value =
                    serde_json::from_str::<String>(value).unwrap_or_else(|_| value.to_owned());
                let joined = serde_json::to_string(&format!("{value} {more}")).unwrap_or_default();
                format!("description: {joined}")
            }
            _ => line.to_owned(),
        })
        .collect();
    if skill.ends_with('\n') {
        out.push(String::new());
    }
    out.join("\n")
}

/// What the user decided: the direction in a few lines, its recipes one line each, the latest
/// decisions, and where the rest is. It points and never pastes a recipe. `inside` a tab's skill
/// its headings sit one level lower.
fn notes(card: &DirectionCard, recipes: &[&RecipeInfo], inside: bool) -> String {
    let id = &card.id;
    let h = if inside { "###" } else { "##" };
    let lower = card.title.to_lowercase();
    let mut out = format!(
        "What the user decided about this game's {lower}. Mosim writes this {} at the start of every session from \
         `{}` and the recipes in `.mosim/direction/recipes/{id}/`; change those, never this file.\n",
        if inside { "part" } else { "file" },
        card.path,
    );
    let body = card
        .body
        .lines()
        .skip_while(|l| l.trim().is_empty() || l.starts_with("# "))
        .collect::<Vec<_>>()
        .join("\n");
    let body = body.trim();
    let _ = write!(out, "\n{h} The direction\n\n");
    out.push_str(if body.is_empty() {
        "Not written yet."
    } else {
        body
    });
    out.push('\n');

    let _ = write!(out, "\n{h} Recipes\n\n");
    if recipes.is_empty() {
        out.push_str("None yet.\n");
    }
    for info in recipes {
        out.push_str(&recipe_line(info));
        out.push('\n');
    }

    let latest = latest_decisions(card, recipes);
    if !latest.is_empty() {
        let _ = write!(out, "\n{h} Latest decisions\n\n");
        for line in latest {
            let _ = writeln!(out, "- {line}");
        }
    }

    let _ = write!(
        out,
        "\n{h} Using it\n\n\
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

        let registry = Registry::builtin();
        let skills = all(&project, &registry);
        let names: Vec<&str> = skills.iter().map(|s| s.name.as_str()).collect();
        // Directions a tab carries get no skill of their own; rules (pitch, code, responsive,
        // done) get none at all.
        let own: Vec<&str> = names
            .iter()
            .copied()
            .filter(|n| n.starts_with(DIRECTION_PREFIX))
            .collect();
        assert_eq!(
            own,
            ["direction-look", "direction-vfx", "direction-writing"]
        );
        assert!(!names.contains(&"mosim-characters"));
        assert_eq!(skill_name(&registry, "feel"), "mosim-feel");
        assert_eq!(skill_name(&registry, "look"), "direction-look");

        let feel = &skills.iter().find(|s| s.name == "mosim-feel").unwrap().text;
        let head = feel
            .lines()
            .find(|l| l.starts_with("description:"))
            .unwrap();
        assert!(head.contains("Claw x Crown's feel: hits, crits. Load before making any of them."));
        assert!(feel.contains("## This game's feel direction"));
        assert!(feel.contains(
            "- **Run attack** (showpiece, 1 step; uses vfx/burst): The hero dashes in and hits. `recipe:feel/run-attack`"
        ));
        assert!(feel.contains("2026-12-06 · Run attack: No shake."));
        assert!(feel.contains("Hits always freeze"));
        assert!(!feel.contains("Measured the ring"));
        let animation = &skills
            .iter()
            .find(|s| s.name == "mosim-animation")
            .unwrap()
            .text;
        assert!(animation.contains("## This game's animation direction"));
        let look = &skills
            .iter()
            .find(|s| s.name == "direction-look")
            .unwrap()
            .text;
        assert!(look.contains(
            "description: \"Look direction for this game. Load before making or changing its look.\""
        ));
        assert!(look.contains("None yet."));
    }
}
