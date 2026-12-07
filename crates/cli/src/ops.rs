//! `mosim ops` (check and try a section's adapter functions) and `mosim section new` (doc 09).
//! Agents use these; there is deliberately no command that applies an action.

use anyhow::{Context, Result};
use clap::Subcommand;
use mosim_engine::run;
use mosim_engine::sections::Registry;

use crate::agent::{ProjectArgs, open_project};

#[derive(Debug, Subcommand)]
pub enum OpsCommand {
    /// Check a section's views and run every function they call (actions as dry runs).
    /// With no section, every section that has views or an adapter.
    Check { section: Option<String> },
    /// Run one function and print its result. Actions run as a dry run: nothing changes.
    Call {
        /// Section id (liveops, monetization, stats, or a game section).
        section: String,
        /// Function name, e.g. economy.flow.
        func: String,
        /// The argument object as JSON.
        #[arg(long, default_value = "{}")]
        args: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum SectionCommand {
    /// Create a game-defined section: section.json, an empty view, a skill stub, a schema
    /// folder and an adapter stub. It shows under Run in Mosim.
    New {
        id: String,
        /// Display name (default: from the id).
        #[arg(long)]
        name: Option<String>,
    },
}

pub fn cmd_ops(args: &ProjectArgs, command: OpsCommand) -> Result<bool> {
    let project = open_project(args)?;
    let registry = Registry::load(&project);
    match command {
        OpsCommand::Check { section } => {
            let ids = match section {
                Some(id) => vec![id],
                None => run::checkable(&project, &registry),
            };
            if ids.is_empty() {
                println!("no section has views or an adapter yet");
                return Ok(true);
            }
            match run::adapter::runtime() {
                Some(rt) => println!("runtime: {}", rt.label()),
                None => println!("runtime: none (install Node 22.15+ or Bun to run adapters)"),
            }
            let mut ok = true;
            for id in ids {
                let report = run::check(&project, &registry, &id)?;
                ok &= report.ok();
                print!("{}", run::format_check(&report));
            }
            Ok(ok)
        }
        OpsCommand::Call {
            section,
            func,
            args,
        } => {
            let args: serde_json::Value =
                serde_json::from_str(&args).context("--args must be a JSON object")?;
            let result = run::call(&project, &registry, &section, &func, &args, 0)?;
            for line in &result.logs {
                eprintln!("log: {line}");
            }
            println!("{}", serde_json::to_string_pretty(&result.value)?);
            println!("({}ms, dry run)", result.ms);
            Ok(true)
        }
    }
}

pub fn cmd_section(args: &ProjectArgs, command: SectionCommand) -> Result<bool> {
    let project = open_project(args)?;
    match command {
        SectionCommand::New { id, name } => {
            let written = run::new_section(&project, &id, name.as_deref())?;
            for file in &written {
                println!("wrote {file}");
            }
            let report = mosim_engine::install::install(
                &project,
                &Registry::load(&project),
                mosim_engine::install::InstallOptions::default(),
            )?;
            for skill in &report.skills {
                println!("installed {skill}");
            }
            println!(
                "Next: add widgets to .mosim/sections/{id}/views/main.json and functions to its \
                 adapter, then `mosim ops check {id}`."
            );
            Ok(true)
        }
    }
}
