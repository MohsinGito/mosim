//! `mosim sim`, `mosim leaks` and `mosim players list` (doc 22): retention in a few lines. Mosim
//! runs the simulation itself after every session; these are for when a task is about retention.

use anyhow::Result;
use clap::Subcommand;
use mosim_engine::retention;

use crate::agent::{ProjectArgs, open_project, print_json};

#[derive(Debug, Subcommand)]
pub enum PlayersCommand {
    /// One line per player type: id, the numbers, who they are.
    List,
}

pub fn cmd_sim(args: &ProjectArgs, set: Option<&str>) -> Result<bool> {
    let project = open_project(args)?;
    let out = retention::sim(&project, set)?;
    if args.json {
        print_json(&out)?;
    } else {
        for line in &out.lines {
            println!("{line}");
        }
    }
    Ok(true)
}

pub fn cmd_leaks(args: &ProjectArgs, set: Option<&str>) -> Result<bool> {
    let project = open_project(args)?;
    let lines = retention::leaks(&project, set)?;
    if args.json {
        print_json(&lines)?;
    } else {
        for line in &lines {
            println!("{line}");
        }
    }
    Ok(true)
}

pub fn cmd_players(args: &ProjectArgs, command: &PlayersCommand) -> Result<bool> {
    let project = open_project(args)?;
    match command {
        PlayersCommand::List => {
            if args.json {
                print_json(&retention::load_files(&project).players)?;
            } else {
                for line in retention::player_lines(&project) {
                    println!("{line}");
                }
            }
        }
    }
    Ok(true)
}
