//! `mosim scenario list|check|approve` (doc 29): the game's Scenario files with the link check
//! (instant, reading only) and the play check (the real game in headless Chrome).

use anyhow::Result;
use clap::Subcommand;
use mosim_engine::scenarios::{self, LinkStatus, PlayStatus, Scenario};

use crate::agent::{ProjectArgs, open_index, open_project, print_json};

#[derive(Debug, Subcommand)]
pub enum ScenarioCommand {
    /// Every Scenario with its link check and last play check.
    List,
    /// Play Scenarios in the real game (headless; the game's dev server must be running from
    /// Mosim). All of them when none are named.
    Check { ids: Vec<String> },
    /// Make a Scenario's last play check shot its approved look.
    Approve { id: String },
}

fn play_word(s: PlayStatus) -> &'static str {
    match s {
        PlayStatus::Works => "works",
        PlayStatus::Broken => "broken",
        PlayStatus::LooksDifferent => "looks different",
        PlayStatus::NotChecked => "not checked",
    }
}

fn print(s: &Scenario) {
    let link = if s.link == LinkStatus::Ok {
        "ok"
    } else {
        "broken"
    };
    let noise = s
        .noise
        .map(|n| format!("; unchanged code varies up to {n}%"))
        .unwrap_or_default();
    let diff = s
        .diff
        .map(|d| format!(" ({d}% of pixels{noise})"))
        .unwrap_or_default();
    println!(
        "{}  {}  link {link} · play {}{diff}",
        s.id,
        s.name.as_deref().unwrap_or(&s.path),
        play_word(s.play)
    );
    for p in &s.problems {
        let at = p.line.map(|l| format!(":{l}")).unwrap_or_default();
        println!("  {}{at}: {}", p.path, p.message);
    }
    for p in &s.play_problems {
        println!("  play: {p}");
    }
    if let Some(t) = &s.trace {
        if !t.steps.is_empty() {
            let steps: Vec<&str> = t.steps.iter().map(|x| x.label.as_str()).collect();
            println!("  steps: {}", steps.join(" → "));
        }
        if !t.moments.is_empty() {
            println!("  moments: {}", t.moments.join(", "));
        }
    }
}

pub fn cmd_scenario(args: &ProjectArgs, command: ScenarioCommand) -> Result<bool> {
    let project = open_project(args)?;
    let index = open_index(&project)?;
    match command {
        ScenarioCommand::List => {
            let state = scenarios::state(&project, &index, &[])?;
            if args.json {
                print_json(&state)?;
                return Ok(true);
            }
            if state.scenarios.is_empty() {
                println!(
                    "no Scenarios yet (`.mosim/scenarios/<group>/<id>.scenario.ts` files exporting `run(game)`)"
                );
            }
            state.scenarios.iter().for_each(print);
            for t in state.takes.iter().filter(|t| t.broken.is_some()) {
                println!("take {}: {}", t.id, t.broken.as_deref().unwrap_or_default());
            }
            Ok(state.scenarios.iter().all(|s| s.link == LinkStatus::Ok))
        }
        ScenarioCommand::Check { ids } => {
            let done = scenarios::play_check(&project, &index, &ids)?;
            let state = scenarios::state(&project, &index, &[])?;
            let checked: Vec<&Scenario> = state
                .scenarios
                .iter()
                .filter(|s| done.contains(&s.id))
                .collect();
            if args.json {
                print_json(&checked)?;
            } else {
                checked.iter().copied().for_each(print);
            }
            Ok(checked.iter().all(|s| s.play != PlayStatus::Broken))
        }
        ScenarioCommand::Approve { id } => {
            scenarios::approve(&project, &index, &id)?;
            println!("approved the look of {id}");
            Ok(true)
        }
    }
}
