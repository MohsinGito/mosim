//! `mosim recipe list|show`: each direction's recipes, where the game uses them, and what is
//! older or not built yet. Agents write recipe files directly; these only show them.

use anyhow::Result;
use clap::Subcommand;
use mosim_engine::recipes::{self, RecipeState};

use crate::agent::{ProjectArgs, open_index, open_project, print_json};

#[derive(Debug, Subcommand)]
pub enum RecipeCommand {
    /// Each recipe: effort, steps, where it's used, what is older or not built.
    List {
        /// Only this direction's (feel, vfx…).
        direction: Option<String>,
    },
    /// One recipe step by step, with its file and its board.
    Show {
        /// `<direction>/<id>`, like feel/run-attack.
        recipe: String,
    },
}

pub fn cmd_recipe(args: &ProjectArgs, command: RecipeCommand) -> Result<bool> {
    let project = open_project(args)?;
    let index = open_index(&project)?;
    match command {
        RecipeCommand::List { direction } => {
            let (states, unreadable) = recipes::states(&project, &index, direction.as_deref())?;
            if args.json {
                print_json(&serde_json::json!({ "recipes": states, "unreadable": unreadable }))?;
                return Ok(true);
            }
            if states.is_empty() && unreadable.is_empty() {
                println!(
                    "No recipes yet. A recipe is `.mosim/direction/recipes/<direction>/<id>.recipe.json` (`recipes.md` in the mosim-game skill)."
                );
            }
            for state in &states {
                print_summary(state);
            }
            for u in &unreadable {
                println!("can't read {}: {}", u.path, u.error);
            }
        }
        RecipeCommand::Show { recipe } => {
            let info = recipes::load(&project, &recipe)?;
            let state = recipes::state_of(&project, &index, info, &recipes::load_made(&project))?;
            if args.json {
                print_json(&state)?;
                return Ok(true);
            }
            print_full(&state);
        }
    }
    Ok(true)
}

fn summary_facts(state: &RecipeState) -> String {
    let r = &state.info.recipe;
    let mut facts = Vec::new();
    if !r.effort.trim().is_empty() {
        facts.push(r.effort.trim().to_owned());
    }
    match r.steps.len() {
        0 => {}
        1 => facts.push("1 step".to_owned()),
        n => facts.push(format!("{n} steps")),
    }
    facts.push(match state.used.len() {
        0 => "not used yet".to_owned(),
        n => format!("used in {n}"),
    });
    let older = state.used.iter().filter(|u| u.older).count();
    if older > 0 {
        facts.push(format!("{older} made from an older version"));
    }
    match state.not_built.len() {
        _ if state.used.is_empty() => {}
        0 => {}
        1 => facts.push("1 step not built".to_owned()),
        n => facts.push(format!("{n} steps not built")),
    }
    facts.join(" · ")
}

fn print_summary(state: &RecipeState) {
    println!(
        "{}  {}  {}",
        state.info.key,
        state.info.recipe.name.trim(),
        summary_facts(state)
    );
}

fn print_full(state: &RecipeState) {
    let info = &state.info;
    let r = &info.recipe;
    println!("{} ({})  {}", r.name.trim(), info.key, summary_facts(state));
    println!("file: {} · version {}", info.path, info.version);
    println!("board: `mosim board status recipe:{}`", info.key);
    if !r.words.trim().is_empty() {
        println!("\n{}", r.words.trim());
    }
    if !r.steps.is_empty() {
        println!("\nSteps:");
        for (i, s) in r.steps.iter().enumerate() {
            let at = match (s.t, s.duration) {
                (Some(t), Some(d)) => format!(" {t} ms, {d} ms long"),
                (Some(t), None) => format!(" {t} ms"),
                (None, Some(d)) => format!(" {d} ms long"),
                (None, None) => String::new(),
            };
            let target = if s.target.is_empty() {
                String::new()
            } else {
                format!(" on {}", s.target)
            };
            let label = if s.label.is_empty() { &s.id } else { &s.label };
            let source = if s.source.is_empty() {
                String::new()
            } else {
                format!(" ({})", s.source)
            };
            let built = if state.not_built.contains(&s.id) && !s.id.is_empty() {
                " · not built yet"
            } else {
                ""
            };
            println!("{}. {label} [{}]{at}{target}{source}{built}", i + 1, s.id);
            if !s.what.trim().is_empty() {
                println!("   {}", s.what.trim());
            }
            for (size, what) in &s.sizes {
                println!("   {size}: {what}");
            }
        }
    }
    if !r.lines.is_empty() {
        println!("\nLines:");
        for l in &r.lines {
            println!("- {l}");
        }
    }
    if !r.uses.is_empty() {
        println!("\nUses: {}", r.uses.join(", "));
    }
    if !r.examples.is_empty() {
        println!("\nExamples:");
        for e in &r.examples {
            let note = e
                .note
                .as_deref()
                .map(|n| format!(": {n}"))
                .unwrap_or_default();
            println!("- {} ({}){note}", e.r#ref, e.mark);
        }
    }
    if let Some(made) = &r.made {
        println!("\nHow it's made:");
        if !made.pattern.trim().is_empty() {
            println!("- pattern: {}", made.pattern.trim());
        }
        for art in &made.art {
            match &art.src {
                Some(src) => println!("- art: {} `{src}`", art.name),
                None => println!("- art: {} (still to make)", art.name),
            }
        }
        if !made.code.trim().is_empty() {
            println!("- code: {}", made.code.trim());
        }
    }
    if !state.used.is_empty() {
        println!("\nUsed in:");
        for u in &state.used {
            let name = u.r#ref.as_deref().unwrap_or(&u.path);
            let older = if u.older {
                " · made from an older version"
            } else {
                ""
            };
            println!("- {name} `{}`{older}", u.path);
        }
    }
    if !r.log.is_empty() {
        println!("\nDecisions:");
        for l in &r.log {
            println!("- {} · {}: {}", l.at, l.by, l.text);
        }
    }
}
