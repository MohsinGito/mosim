//! `mosim config list|find|set` (doc 18): the game's knobs in one line each, so an agent tuning
//! the game reads ~20 lines instead of the code, and changes a value with its range checked.
//! `list` also shows the Scenario each knob names (`see`), so the links read in one place.

use anyhow::Result;
use clap::Subcommand;
use mosim_engine::{configs, scenarios};

use crate::agent::{ProjectArgs, open_index, open_project, print_json};

#[derive(Debug, Subcommand)]
pub enum ConfigCommand {
    /// One line per knob: path, value, range, what it does, and the Scenario it shows in.
    List {
        /// Only the game's headline knobs.
        #[arg(long)]
        key: bool,
        /// Also list `advanced` knobs and table cells.
        #[arg(long)]
        all: bool,
    },
    /// Knobs whose words match, best first: `mosim config find "floaty jump"`.
    Find {
        #[arg(required = true, num_args = 1..)]
        words: Vec<String>,
    },
    /// Change one value (checked against its knob's range): `mosim config set player.jump.height 480`.
    Set {
        /// `<file>.<path>`, e.g. player.jump.height or waves.list.2.count.
        path: String,
        /// The value as JSON (`480`, `true`, `[1, 2]`) or text (`#ffd27a`).
        value: String,
    },
}

pub fn cmd_config(args: &ProjectArgs, command: ConfigCommand) -> Result<bool> {
    let project = open_project(args)?;
    match command {
        ConfigCommand::List { key, all } => {
            let files = configs::load_all(&project);
            if args.json {
                print_json(&files)?;
                return Ok(true);
            }
            if files.is_empty() {
                println!("no configs yet (the game's own <system>.tuning.json files)");
                return Ok(true);
            }
            let ids: Vec<String> = scenarios::state(&project, &open_index(&project)?, &[])?
                .scenarios
                .into_iter()
                .map(|s| s.id)
                .collect();
            let shows = |knob: &configs::Knob| match &knob.see {
                Some(id) if ids.contains(id) => format!("  → {id}"),
                Some(id) => format!("  → {id} (no such Scenario)"),
                None => "  → no Scenario".to_owned(),
            };
            for file in &files {
                if let Some(problem) = &file.problem {
                    println!("{}: {problem}", file.file);
                    continue;
                }
                let knobs: Vec<_> = file
                    .knobs
                    .iter()
                    .filter(|k| !key || k.key)
                    .filter(|k| all || key || !(k.advanced || configs::is_cell(k)))
                    .collect();
                if knobs.is_empty() {
                    continue;
                }
                let presets = if file.presets.is_empty() {
                    String::new()
                } else {
                    format!(
                        " · presets: {}",
                        file.presets
                            .iter()
                            .map(|p| p.name.as_str())
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                };
                println!("# {} ({}){presets}", file.name, file.file);
                for knob in knobs {
                    println!("{}{}", configs::line(knob), shows(knob));
                }
            }
            Ok(true)
        }
        ConfigCommand::Find { words } => {
            let query = words.join(" ");
            let files = configs::load_all(&project);
            let hits = configs::find(&files, &query);
            if args.json {
                print_json(&hits.iter().map(|(_, k)| k).collect::<Vec<_>>())?;
                return Ok(true);
            }
            if hits.is_empty() {
                println!("no knob matches {query:?}; `mosim config list` shows them all");
                return Ok(true);
            }
            for (_, knob) in hits.iter().take(10) {
                println!("{}", configs::line(knob));
            }
            Ok(true)
        }
        ConfigCommand::Set { path, value } => {
            let outcome = configs::set(&project, &path, configs::parse_value(&value))?;
            if args.json {
                print_json(&outcome)?;
            } else {
                println!("{path}: {} → {}", outcome.before, outcome.after);
            }
            Ok(true)
        }
    }
}
