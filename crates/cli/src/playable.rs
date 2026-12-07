//! `mosim playable` (plan `studio-content`, Phase 6): agents make and check playable ads. A
//! playable is a small copy of a slice of the game in `.mosim/studio/<id>/src/`; its settings,
//! steps and networks are in `playable.json` beside it. `pack` makes the one-file ads and checks
//! them against each network's rules; the user's playable editor follows the files.

use anyhow::Result;
use clap::Subcommand;
use mosim_engine::studio::playable::{self, networks};

use crate::agent::{ProjectArgs, open_project, print_json};

#[derive(Debug, Subcommand)]
pub enum PlayableCommand {
    /// The ad networks, their file rules and install calls.
    Networks,
    /// Starts a playable in Studio; prints its id and folder.
    New {
        #[arg(long)]
        name: Option<String>,
    },
    /// A playable's steps, settings, networks and its last packed files.
    Show { id: String },
    /// Packs the playable: the live view and one file per network (or only `--network`), each
    /// checked against the network's rules.
    Pack {
        id: String,
        #[arg(long = "network")]
        networks: Vec<String>,
    },
}

fn mb(bytes: u64) -> String {
    #[allow(clippy::cast_precision_loss)]
    let m = bytes as f64 / (1024.0 * 1024.0);
    format!("{m:.2} MB")
}

pub fn cmd_playable(args: &ProjectArgs, command: PlayableCommand) -> Result<bool> {
    let project = open_project(args)?;
    match command {
        PlayableCommand::Networks => return networks_list(args),
        PlayableCommand::New { name } => {
            let s = playable::create(&project, name.as_deref())?;
            if args.json {
                print_json(&s)?;
            } else {
                println!(
                    "{}: make its page in .mosim/studio/{}/src/index.html",
                    s.id, s.id
                );
            }
        }
        PlayableCommand::Show { id } => {
            let s = playable::open(&project, &id)?;
            if args.json {
                print_json(&s)?;
                return Ok(true);
            }
            println!(
                "{} ({})",
                s.doc.name,
                if s.made { "made" } else { "not made yet" }
            );
            for (i, st) in s.doc.steps.iter().enumerate() {
                println!("  {} {} [{:?}] {}", i + 1, st.name, st.kind, st.note);
            }
            println!("  networks: {}", s.doc.networks.join(", "));
            for f in &s.files {
                let bad: Vec<&str> = f
                    .checks
                    .iter()
                    .filter(|c| !c.ok)
                    .map(|c| c.label.as_str())
                    .collect();
                println!(
                    "  {}: {} {}",
                    f.network,
                    mb(f.bytes),
                    if bad.is_empty() {
                        "ok".to_owned()
                    } else {
                        bad.join("; ")
                    }
                );
            }
            if s.stale {
                println!("  changed since it was packed: run `mosim playable pack {id}`");
            }
        }
        PlayableCommand::Pack { id, networks } => {
            let only = (!networks.is_empty()).then_some(networks.as_slice());
            let out = playable::pack(&project, &id, only)?;
            if args.json {
                print_json(&out)?;
                return Ok(true);
            }
            for n in &out.notes {
                println!("note: {n}");
            }
            let mut ok = true;
            for f in &out.state.files {
                let p = &f.parts;
                println!(
                    "{}: {} (pictures {}, sound {}, code {}) → {}",
                    f.network,
                    mb(f.bytes),
                    mb(p.pictures),
                    mb(p.sound),
                    mb(p.code),
                    f.path
                );
                for c in &f.checks {
                    ok &= c.ok;
                    println!("  {} {}", if c.ok { "ok " } else { "BAD" }, c.label);
                }
            }
            return Ok(ok);
        }
    }
    Ok(true)
}

fn networks_list(args: &ProjectArgs) -> Result<bool> {
    let all = networks::all();
    if args.json {
        print_json(&all)?;
        return Ok(true);
    }
    for n in all {
        println!(
            "{} ({}): {:?}, up to {}{}; install: {}",
            n.id,
            n.name,
            n.package,
            n.max_bytes.map_or_else(|| "no stated limit".into(), mb),
            n.mraid.map(|v| format!(", MRAID {v}")).unwrap_or_default(),
            n.install
        );
        for r in n.rules {
            println!("  - {r}");
        }
        println!("  rules: {}", n.source);
    }
    Ok(true)
}
