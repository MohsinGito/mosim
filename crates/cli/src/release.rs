//! `mosim release`: list the game's releases and add a new one to the roadmap (doc 23).
//! A new release gets its folder, `release.md` and plan board; the Roadmap shows it right away.

use anyhow::{Result, bail};
use clap::Subcommand;
use mosim_engine::releases::edit::{self, NewRelease};
use mosim_engine::releases::{self, ReleaseKind};

use crate::agent::{ProjectArgs, open_project, print_json};

#[derive(Debug, Subcommand)]
pub enum ReleaseCommand {
    /// The releases in roadmap order: id, version, name, phase, status, task count.
    List,
    /// Add a release: `mosim release new "v0.6 Events"` (or just `Events` for the next version).
    New {
        /// `v0.6 Events`, `0.6 Events` or just `Events`.
        #[arg(required = true, num_args = 1..)]
        text: Vec<String>,
        /// The player question it answers (its `## Goal`).
        #[arg(long)]
        goal: Option<String>,
        /// The phase it belongs to (`Prototype`, `MVP`, …).
        #[arg(long)]
        phase: Option<String>,
        /// client (default) or content.
        #[arg(long)]
        kind: Option<String>,
        /// Put it right after this release id (`v0-5`) on the roadmap (else at the end).
        #[arg(long)]
        after: Option<String>,
    },
}

pub fn cmd_release(args: &ProjectArgs, command: ReleaseCommand) -> Result<bool> {
    let project = open_project(args)?;
    match command {
        ReleaseCommand::List => {
            let state = releases::load(&project)?;
            if args.json {
                print_json(&state.releases)?;
                return Ok(true);
            }
            if state.releases.is_empty() {
                println!("no releases yet: add one with `mosim release new \"v0.1 Prototype\"`");
            }
            for r in &state.releases {
                let current = if state.current.as_deref() == Some(r.id.as_str()) {
                    "  (current)"
                } else {
                    ""
                };
                println!(
                    "{:<8} v{:<8} {:<28} {:<12} {:<9} {} tasks{current}",
                    r.id,
                    r.version,
                    r.name,
                    r.phase.as_deref().unwrap_or("-"),
                    r.status.as_str(),
                    r.tasks.len()
                );
            }
        }
        ReleaseCommand::New {
            text,
            goal,
            phase,
            kind,
            after,
        } => {
            let kind = match kind.as_deref() {
                None | Some("client") => ReleaseKind::Client,
                Some("content") => ReleaseKind::Content,
                Some(k) => bail!("unknown kind {k}: client or content"),
            };
            let release = edit::create_release(
                &project,
                &NewRelease {
                    text: text.join(" "),
                    goal,
                    phase,
                    kind: Some(kind),
                    after,
                    skin: None,
                },
            )?;
            if args.json {
                print_json(&release)?;
            } else {
                println!(
                    "added {} (v{} {}): write its features in .mosim/releases/{}/release.md, \
                     its plan board is `mosim board … {}`",
                    release.id, release.version, release.name, release.id, release.id
                );
            }
        }
    }
    Ok(true)
}
