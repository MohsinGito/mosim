//! `mosim skin show|check|before` (doc 28): what's in the game's skin, a new skin's steps, and the
//! skin check every reskin task runs before it finishes.

use std::fmt::Write as _;

use anyhow::Result;
use clap::Subcommand;
use mosim_engine::skins::{self, CardState};
use mosim_project::Project;

use crate::agent::{ProjectArgs, open_index, open_project, print_json};

#[derive(Debug, Subcommand)]
pub enum SkinCommand {
    /// What's in the game (art, characters, kit, words, sounds, story, pace, screens), what the
    /// player sees by section (sorted by `.mosim/skins/game.json`), what a reskin won't reach,
    /// and with an id, that skin's steps (style, then each part) and what it does to each thing.
    Show { id: Option<String> },
    /// The skin check: Before images not redrawn or resized, images larger than their request,
    /// old palette colours, unchanged words. Reports, never fails.
    Check { id: String },
    /// Take the Before again: the image, word and palette lists, and a shot of every screen and
    /// Scenario (needs the game's dev server).
    Before { id: String },
}

pub fn cmd_skin(args: &ProjectArgs, command: SkinCommand) -> Result<bool> {
    let project = open_project(args)?;
    match command {
        SkinCommand::Show { id } => show(args, &project, id.as_deref()),
        SkinCommand::Check { id } => {
            let index = open_index(&project)?;
            let issues = skins::check(&project, &index, &id)?;
            if args.json {
                print_json(&issues)?;
            } else if issues.is_empty() {
                println!("ok");
            } else {
                for issue in &issues {
                    println!("{}", issue.line());
                }
            }
            Ok(true)
        }
        SkinCommand::Before { id } => {
            let index = open_index(&project)?;
            let skin = skins::take_before(&project, &index, &id)?;
            let before = skin.before.unwrap_or_default();
            if args.json {
                print_json(&before)?;
                return Ok(true);
            }
            println!(
                "{} images, {} lines of words, {} kit colours",
                before.images.len(),
                before.words.len(),
                before.palette.len()
            );
            for shot in &before.shots {
                match (&shot.file, &shot.error) {
                    (Some(file), _) => println!("{}: {file}", shot.r#ref),
                    (None, Some(err)) => println!("{}: not taken ({err})", shot.r#ref),
                    (None, None) => println!("{}: not taken", shot.r#ref),
                }
            }
            Ok(true)
        }
    }
}

fn show(args: &ProjectArgs, project: &Project, id: Option<&str>) -> Result<bool> {
    let index = open_index(project)?;
    let inventory = skins::inventory(project, &index)?;
    let seen = skins::seen::seen(project, &index)?;
    let skin = id.map(|id| skins::get(project, id)).transpose()?;
    if args.json {
        print_json(&serde_json::json!({ "inventory": inventory, "seen": seen, "skin": skin }))?;
        return Ok(true);
    }
    for group in &inventory.groups {
        let summary = if group.summary.is_empty() {
            "none"
        } else {
            &group.summary
        };
        let parts: Vec<String> = group
            .parts
            .iter()
            .take(8)
            .map(|p| format!("{} {}", p.name, p.count))
            .collect();
        if parts.is_empty() {
            println!("{}: {summary}", group.label);
        } else {
            println!("{}: {summary} ({})", group.label, parts.join(" · "));
        }
    }
    print_seen(&seen, skin.as_ref());
    if !inventory.hardcoded.is_empty() {
        println!("Won't change with a reskin (written in code):");
        for h in &inventory.hardcoded {
            println!("  {}:{}: {}", h.path, h.line, h.text);
        }
    }
    if let Some(skin) = skin {
        println!(
            "\nSkin {} \"{}\" ({}, on {}): {}",
            skin.id,
            skin.title,
            skin.status.as_str(),
            skin.target.as_str(),
            skin.sentence
        );
        for card in &skin.cards {
            let state = match card.state {
                CardState::Open => "open",
                CardState::Keep => "keep as is",
                CardState::Approved => "decided",
            };
            let mut line = format!("- {} ({}): {state}", card.title, card.id);
            if !card.picks.is_empty() {
                let _ = write!(line, " · {}", card.picks.join(", "));
            }
            println!("{line}");
        }
        if let Some(before) = &skin.before {
            let shots = before.shots.iter().filter(|s| s.file.is_some()).count();
            println!(
                "Before ({}): {} images, {} words, {} shots in .mosim/skins/{}/before/",
                before.taken,
                before.images.len(),
                before.words.len(),
                shots,
                skin.id
            );
        }
    }
    Ok(true)
}

/// What the player sees, by section, and (with a skin) what it does to each.
fn print_seen(seen: &skins::seen::GameSeen, skin: Option<&skins::Skin>) {
    println!(
        "\nWhat the player sees{}:",
        if seen.sorted {
            ""
        } else {
            " (not sorted yet: .mosim/skins/game.json is missing; see Unsorted)"
        }
    );
    for section in &seen.sections {
        println!("{}:", section.label);
        for item in &section.items {
            let group = if item.group.is_empty() {
                String::new()
            } else {
                format!("{} · ", item.group)
            };
            let change = skin
                .map(|s| {
                    let c = s.changes.get(&item.id).copied().unwrap_or_default();
                    format!(" → {}", c.as_str())
                })
                .unwrap_or_default();
            println!(
                "  - {group}{} ({}, {}){change}",
                item.name, item.id, item.count
            );
        }
    }
}
