//! `mosim run …` and `mosim action …`: the programs Mosim runs for the game (`project.json` `run`:
//! the game's dev server and any backend it needs) and the game's action buttons (Play › Actions).
//! Both talk to the running Mosim, so they see and change what the user sees.

use anyhow::{Result, bail};
use clap::Subcommand;
use serde_json::{Value, json};

use crate::agent::{ProjectArgs, open_project};
use crate::daemon_client;

#[derive(Debug, Subcommand)]
pub enum RunCommand {
    /// Every program in `project.json` `run`: running or not, its port, and when it started.
    List,
    /// A program's last lines of output.
    Logs {
        name: String,
        #[arg(long, default_value_t = 60)]
        lines: usize,
    },
    /// Start it, or start it again (after changing its code or config). Whatever else holds its
    /// port (a copy Mosim didn't start) is stopped first.
    Restart { name: String },
    /// Stop it.
    Stop { name: String },
}

#[derive(Debug, Subcommand)]
pub enum ActionCommand {
    /// Every action file, as Play › Actions shows it.
    List,
    /// Run one as the user's button does (in the game Play shows, unless it says
    /// `needsGame = false`) and print what it said back. `--input key=value`, repeatable.
    Run {
        id: String,
        #[arg(long = "input", value_name = "KEY=VALUE")]
        inputs: Vec<String>,
    },
}

fn project_id(args: &ProjectArgs) -> Result<String> {
    let project = open_project(args)?;
    daemon_client::open_project(project.root())
}

pub fn cmd_run(args: &ProjectArgs, command: RunCommand) -> Result<bool> {
    let id = project_id(args)?;
    let procs = || daemon_client::call("proc.list", &json!({ "project": id }));
    match command {
        RunCommand::List => {
            let list = procs()?;
            if args.json {
                println!("{}", serde_json::to_string_pretty(&list)?);
                return Ok(true);
            }
            let list = list.as_array().cloned().unwrap_or_default();
            if list.is_empty() {
                println!("nothing to run yet: add commands to `run` in .mosim/project.json");
            }
            for p in &list {
                let text = |k: &str| p[k].as_str().unwrap_or_default().to_owned();
                let status = text("status");
                let port = p["port"]
                    .as_u64()
                    .map(|n| format!(" :{n}"))
                    .unwrap_or_default();
                let since = p["started"]
                    .as_f64()
                    .map(|ms| format!(", started {}", ago(ms)))
                    .unwrap_or_default();
                println!("{}  {status}{port}{since}  ({})", text("name"), text("cmd"));
                if status != "running" && p["portOpen"].as_bool() == Some(true) {
                    println!(
                        "  its port is held by a program Mosim didn't start (`mosim run restart {}` replaces it)",
                        text("name")
                    );
                }
            }
            Ok(true)
        }
        RunCommand::Logs { name, lines } => {
            let list = procs()?;
            let Some(p) = list
                .as_array()
                .and_then(|l| l.iter().find(|p| p["name"] == name.as_str()))
            else {
                bail!("no run command {name:?} in .mosim/project.json");
            };
            let all: Vec<&str> = p["lines"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            for l in &all[all.len().saturating_sub(lines)..] {
                println!("{l}");
            }
            if all.is_empty() {
                println!("no output yet");
            }
            Ok(true)
        }
        RunCommand::Restart { name } => {
            daemon_client::call("proc.free", &json!({ "project": id, "name": name }))?;
            println!("{name} started");
            Ok(true)
        }
        RunCommand::Stop { name } => {
            daemon_client::call("proc.stop", &json!({ "project": id, "name": name }))?;
            println!("{name} stopped");
            Ok(true)
        }
    }
}

pub fn cmd_action(args: &ProjectArgs, command: ActionCommand) -> Result<bool> {
    match command {
        ActionCommand::List => {
            let project = open_project(args)?;
            let state = mosim_engine::actions::list(&project);
            if args.json {
                println!("{}", serde_json::to_string_pretty(&state)?);
                return Ok(true);
            }
            if state.actions.is_empty() {
                println!("no actions yet (`.mosim/actions/<group>/<id>.action.ts`)");
            }
            for a in &state.actions {
                let needs = if a.needs_game {
                    "needs the game"
                } else {
                    "any time"
                };
                let icon = if a.icon.is_some() { "" } else { ", no picture" };
                println!("{}  \"{}\"  {needs}{icon}  ({})", a.id, a.name, a.path);
                if let Some(inputs) = a.inputs.as_ref().and_then(Value::as_object) {
                    let keys: Vec<&str> = inputs.keys().map(String::as_str).collect();
                    println!("  inputs: {}", keys.join(", "));
                }
            }
            Ok(true)
        }
        ActionCommand::Run { id, inputs } => {
            let mut values = serde_json::Map::new();
            for pair in inputs {
                let Some((k, v)) = pair.split_once('=') else {
                    bail!("--input takes key=value, got {pair:?}");
                };
                // Numbers and true/false as such; anything else as text.
                let value = serde_json::from_str::<Value>(v)
                    .ok()
                    .filter(|v| !v.is_string() && !v.is_object() && !v.is_array())
                    .unwrap_or_else(|| Value::String(v.to_owned()));
                values.insert(k.to_owned(), value);
            }
            let project = project_id(args)?;
            let ran = daemon_client::call_long(
                "action.run",
                &json!({ "project": project, "id": id, "inputs": values }),
            )?;
            let message = ran["message"].as_str().unwrap_or_default();
            println!("{}", if message.is_empty() { "done" } else { message });
            Ok(true)
        }
    }
}

/// `3 min ago` for a Unix ms time.
fn ago(ms: f64) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let s = ((now - ms) / 1000.0).max(0.0) as u64;
    match s {
        0..60 => format!("{s} s ago"),
        60..3600 => format!("{} min ago", s / 60),
        _ => format!("{} h ago", s / 3600),
    }
}
