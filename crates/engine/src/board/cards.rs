//! Cards (plan `board-cards.md`): things on a board that Mosim draws from a file it already has,
//! so a card and the thing it shows can't disagree. A card's item file says only which kind it is
//! and what it shows (`{ "type": "card", "card": "steps", "of": "moment:fight.hit" }`); the
//! content is read from `of` each time it is drawn or read.
//!
//! A kind is one entry in [`all`] here and one drawing in the web board's `cards/`.

use std::fmt::Write as _;

use mosim_index::Index;
use mosim_project::Project;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::recipes::{self, RecipeMade};

/// One kind of card.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CardKind {
    /// Its `card` value.
    pub name: &'static str,
    /// What the user sees in the board's + menu.
    pub label: &'static str,
    /// What `of` can be, in a few words.
    pub of: &'static str,
    /// Its size on the board.
    pub size: [f64; 2],
}

/// Every kind of card.
#[must_use]
pub fn all() -> &'static [CardKind] {
    &[
        CardKind {
            name: "show",
            label: "Show",
            of: "a Scenario, moment, screen or move (`scenario:<id>`, `moment:<id>`, `ui:<id>`, `move:<char>/<move>`)",
            size: [520.0, 300.0],
        },
        CardKind {
            name: "steps",
            label: "Steps",
            of: "a moment (`moment:<id>`) or a recipe (`recipe:<direction>/<id>`)",
            size: [520.0, 260.0],
        },
        CardKind {
            name: "made",
            label: "How it's made",
            of: "a recipe (`recipe:<direction>/<id>`)",
            size: [360.0, 260.0],
        },
    ]
}

/// A card kind by name.
#[must_use]
pub fn kind(name: &str) -> Option<&'static CardKind> {
    all().iter().find(|k| k.name == name)
}

/// One step as a Steps card draws it: a feel layer, or a recipe's step.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CardStep {
    pub id: String,
    pub label: String,
    pub target: String,
    /// Start, in ms.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub t: Option<f64>,
    /// How long, in ms.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration: Option<f64>,
    /// What happens, in plain words.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub what: Option<String>,
    /// A recipe step's source: `reference`, `user` or `guess`.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    /// A recipe step no built thing names yet.
    pub not_built: bool,
}

/// What a card shows, read from its `of` just now.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CardView {
    pub card: String,
    pub of: String,
    pub title: String,
    pub steps: Vec<CardStep>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub made: Option<RecipeMade>,
    /// Show cards: the reference beside it, as the item says.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beside: Option<String>,
    /// Why the card can't show its `of` ("can't find `moment:fight.hit`").
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

/// Reads what a card shows. `index` tells which recipe steps are built; without it none is
/// marked. Never fails: what it can't read goes in `problem`, and the card says so.
#[must_use]
pub fn view(
    project: &Project,
    index: Option<&Index>,
    card: &str,
    of: &str,
    beside: Option<&str>,
) -> CardView {
    let mut out = CardView {
        card: card.to_owned(),
        of: of.to_owned(),
        title: of.to_owned(),
        beside: beside.map(str::to_owned),
        ..CardView::default()
    };
    let cant = |why: String| Some(format!("can't find `{of}`: {why}"));
    if kind(card).is_none() {
        out.problem = Some(format!("there's no `{card}` card"));
        return out;
    }
    if card == "show" {
        return out;
    }
    if let Some(key) = of.strip_prefix(recipes::PREFIX) {
        match recipes::load(project, key) {
            Ok(info) => {
                out.title.clone_from(&info.recipe.name);
                out.made.clone_from(&info.recipe.made);
                let not_built = index
                    .and_then(|i| {
                        recipes::state_of(project, i, info.clone(), &recipes::load_made(project))
                            .ok()
                    })
                    .map(|s| s.not_built)
                    .unwrap_or_default();
                out.steps = info
                    .recipe
                    .steps
                    .iter()
                    .map(|s| CardStep {
                        id: s.id.clone(),
                        label: s.label.clone(),
                        target: s.target.clone(),
                        t: s.t,
                        duration: s.duration,
                        what: Some(s.what.clone()).filter(|w| !w.is_empty()),
                        source: Some(s.source.clone()).filter(|w| !w.is_empty()),
                        not_built: not_built.contains(&s.id),
                    })
                    .collect();
            }
            Err(e) => out.problem = cant(e.to_string()),
        }
        return out;
    }
    if card == "made" {
        out.problem = Some(format!("`{of}` isn't a recipe (`recipe:<direction>/<id>`)"));
        return out;
    }
    let Some(id) = of.strip_prefix("moment:") else {
        out.problem = Some(format!(
            "a Steps card shows a moment or a recipe, not `{of}`"
        ));
        return out;
    };
    match crate::show::feel_file(project, id) {
        Ok(path) => {
            let feel = crate::content_files::read(project, &path);
            let text = |l: &Value, k: &str| {
                l.get(k)
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned()
            };
            out.steps = feel
                .get("layers")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .enumerate()
                .map(|(i, l)| {
                    let label = [text(l, "label"), text(l, "type")]
                        .into_iter()
                        .find(|s| !s.is_empty())
                        .unwrap_or_else(|| format!("Layer {}", i + 1));
                    CardStep {
                        id: Some(text(l, "step"))
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| format!("layer-{}", i + 1)),
                        label,
                        target: text(l, "target"),
                        t: l.get("t").and_then(Value::as_f64),
                        duration: l.get("duration").and_then(Value::as_f64),
                        ..CardStep::default()
                    }
                })
                .collect();
        }
        Err(e) => out.problem = cant(e.to_string()),
    }
    out
}

/// A card's content in words, for an agent (`mosim board status`).
#[must_use]
pub fn words(view: &CardView) -> String {
    let mut out = String::new();
    if let Some(p) = &view.problem {
        let _ = write!(out, "{p}");
        return out;
    }
    match view.card.as_str() {
        "show" => {
            let _ = write!(out, "{} for the user to play", view.of);
            if let Some(b) = &view.beside {
                let _ = write!(out, ", beside {b}");
            }
        }
        "made" => match &view.made {
            None => out.push_str("not written yet (the recipe's `made`)"),
            Some(m) => {
                let art: Vec<String> = m
                    .art
                    .iter()
                    .map(|a| match &a.src {
                        Some(src) => format!("{} ({src})", a.name),
                        None => format!("{} (still to be made)", a.name),
                    })
                    .collect();
                let _ = write!(
                    out,
                    "pattern: {} · art: {} · code: {}",
                    or_none(&m.pattern),
                    if art.is_empty() {
                        "none".to_owned()
                    } else {
                        art.join(", ")
                    },
                    or_none(&m.code)
                );
            }
        },
        _ => {
            if view.steps.is_empty() {
                out.push_str("no steps yet");
            }
            let steps: Vec<String> = view
                .steps
                .iter()
                .map(|s| {
                    let mut line = format!("`{}` {}", s.id, s.label);
                    if !s.target.is_empty() {
                        let _ = write!(line, " on {}", s.target);
                    }
                    if let Some(t) = s.t {
                        let _ = write!(line, " at {t} ms");
                    }
                    if let Some(d) = s.duration {
                        let _ = write!(line, " for {d} ms");
                    }
                    if s.source.as_deref() == Some("guess") {
                        line.push_str(" (a guess)");
                    }
                    if s.not_built {
                        line.push_str(" (not built yet)");
                    }
                    line
                })
                .collect();
            out.push_str(&steps.join("; "));
        }
    }
    out
}

fn or_none(s: &str) -> &str {
    if s.trim().is_empty() { "not said" } else { s }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_card_reads_its_recipe_and_says_what_it_cant_find() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let path = project
            .root()
            .join(".mosim/direction/recipes/feel/hit.recipe.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            r#"{ "name": "Hit", "steps": [{ "id": "flash", "label": "Flash", "target": "enemy", "t": 0, "duration": 60, "source": "guess" }],
                 "made": { "pattern": "one beat", "art": [{ "name": "Spark" }] } }"#,
        )
        .unwrap();
        let steps = view(&project, None, "steps", "recipe:feel/hit", None);
        assert_eq!(steps.title, "Hit");
        assert_eq!(steps.steps[0].label, "Flash");
        assert!(words(&steps).contains("`flash` Flash on enemy at 0 ms for 60 ms (a guess)"));
        let made = view(&project, None, "made", "recipe:feel/hit", None);
        assert!(words(&made).contains("Spark (still to be made)"));
        let gone = view(&project, None, "steps", "moment:nope", None);
        assert!(
            gone.problem
                .unwrap()
                .starts_with("can't find `moment:nope`")
        );
        assert!(view(&project, None, "odd", "x", None).problem.is_some());
    }
}
