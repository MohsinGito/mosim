//! `mosim content add|update|list` (doc 30): the content loader the game owns, and the game's
//! own content files (`<id>.screen.json`, `<id>.actor.json`, `<id>.feel.json`, `theme.json`).

use anyhow::Result;
use clap::Subcommand;
use mosim_engine::loader::{self, Report};

use crate::agent::{ProjectArgs, open_index, open_project, print_json};

#[derive(Debug, Subcommand)]
pub enum ContentCommand {
    /// Copy the content loader into the game (once; the game owns it from then on).
    Add {
        /// Where it goes, from the game's root.
        #[arg(long, default_value = loader::DEFAULT_DIR)]
        dir: String,
    },
    /// Bring the game's loader up to this Mosim's. Files the game changed are left alone.
    Update {
        /// Replace the files the game changed too (`git diff` then shows what that did).
        #[arg(long)]
        force: bool,
    },
    /// The game's own content files, with where each is used.
    List,
    /// Move a one-file kit (`theme.json`, `kit/tokens.json` + `kit/slices.json`) into a kit
    /// folder: `colors.json`, `texts.json`, `fonts.json`, `sizes.json`, `slices/<folder>/`.
    SplitKit,
}

fn print(report: &Report, verb: &str) {
    println!("{} · {} · {verb}", report.dir, report.engine);
    for f in &report.written {
        println!("  wrote    {f}");
    }
    for f in &report.removed {
        println!("  removed  {f}");
    }
    for f in &report.kept {
        println!("  kept     {f}  (the game changed it; --force takes Mosim's)");
    }
    if report.written.is_empty() && report.removed.is_empty() && report.kept.is_empty() {
        println!("  already current");
    }
}

pub fn cmd_content(args: &ProjectArgs, command: ContentCommand) -> Result<bool> {
    let project = open_project(args)?;
    match command {
        ContentCommand::Add { dir } => {
            let report = loader::add(&project, Some(&dir))?;
            if args.json {
                print_json(&report)?;
            } else {
                print(&report, "added");
                println!(
                    "the game imports it: import {{ content }} from \"<path to>/{}\"",
                    report.dir
                );
                println!(
                    "the `mosim-content` skill says what the files are and how code uses them"
                );
            }
            Ok(true)
        }
        ContentCommand::Update { force } => {
            let report = loader::update(&project, force)?;
            if args.json {
                print_json(&report)?;
            } else {
                print(&report, "updated");
            }
            Ok(true)
        }
        ContentCommand::SplitKit => {
            let report = mosim_engine::kit::split(&project)?;
            if args.json {
                return print_json(&report).map(|()| true);
            }
            println!("kit folder: {}", report.folder);
            for f in &report.written {
                println!("  wrote    {f}");
            }
            for f in &report.removed {
                println!("  removed  {f}");
            }
            Ok(true)
        }
        ContentCommand::List => {
            let index = open_index(&project)?;
            let content_prefix = format!("{}/", project.config.content);
            let items: Vec<_> = index
                .items(&["ui", "actor", "moment"])?
                .into_iter()
                .filter(|i| !i.item.path.starts_with(&content_prefix))
                .filter(|i| mosim_project::classify_owned(&i.item.path).is_some())
                .collect();
            if args.json {
                return print_json(&items).map(|()| true);
            }
            if items.is_empty() {
                println!("no content files yet (the `mosim-content` skill has the formats)");
            }
            for i in &items {
                let kind = match i.item.kind.as_str() {
                    "ui" => "screen",
                    "moment" => "feel",
                    other => other,
                };
                println!(
                    "{kind:<7} {:<20} {}  used {}×",
                    i.item.id, i.item.path, i.uses
                );
            }
            Ok(true)
        }
    }
}
