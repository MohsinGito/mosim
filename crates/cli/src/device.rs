//! `mosim device` and `mosim toolchain` (doc 16): devices, a game's log on one, screenshots, and
//! the tools each platform needs. Short output: agents read it.

use anyhow::{Result, bail};
use clap::Subcommand;
use mosim_build::devices::{self, Device, LogLevel, LogLine};
use mosim_build::toolchain::{self, ToolState};
use serde_json::json;

use crate::agent::{ProjectArgs, open_project};
use crate::daemon_client;

#[derive(Debug, Subcommand)]
pub enum DeviceCommand {
    /// Every device: phones (USB, Wi-Fi), emulators (on or off), browsers.
    List,
    /// The game's log on a device, newest last (needs the app running).
    Log {
        device: String,
        /// The target whose app to follow (default: the only one for the device's platform).
        #[arg(long)]
        target: Option<String>,
        /// Only the last N lines.
        #[arg(long, default_value_t = 80)]
        tail: u32,
        /// Only this level and above: verbose, debug, info, warn, error.
        #[arg(long)]
        level: Option<String>,
    },
}

use mosim_engine::util::ascii_slug as slug;

/// A device by id (`android:emulator-5554`), serial, or name (`pixel-8`).
pub fn resolve(name: &str) -> Result<Device> {
    let all = devices::all();
    let want = slug(name);
    let found = all
        .iter()
        .find(|d| d.id == name || d.handle() == name)
        .or_else(|| all.iter().find(|d| slug(&d.name) == want))
        .or_else(|| all.iter().find(|d| slug(&d.name).contains(&want)));
    match found {
        Some(d) => Ok(d.clone()),
        None => bail!(
            "no device {name:?}. Devices: {}",
            if all.is_empty() {
                "none (plug in a phone (USB debugging on for Android, Developer Mode for iPhone), or install an emulator or simulator in Build › Setup)".to_owned()
            } else {
                all.iter()
                    .map(|d| d.id.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            }
        ),
    }
}

#[allow(clippy::too_many_lines)] // one arm per subcommand
pub fn cmd_device(args: &ProjectArgs, command: DeviceCommand) -> Result<bool> {
    match command {
        DeviceCommand::List => {
            let all = devices::all();
            if args.json {
                println!("{}", serde_json::to_string_pretty(&all)?);
                return Ok(true);
            }
            if all.is_empty() {
                println!("no devices");
            }
            for d in &all {
                println!(
                    "{}  {} · {:?} · {:?}{}{}",
                    d.id,
                    d.name,
                    d.kind,
                    d.state,
                    d.os.as_deref()
                        .map(|o| format!(" · {o}"))
                        .unwrap_or_default(),
                    d.hint
                        .as_deref()
                        .map(|h| format!(" · {h}"))
                        .unwrap_or_default(),
                );
            }
            Ok(true)
        }
        DeviceCommand::Log {
            device,
            target,
            tail,
            level,
        } => {
            let project = open_project(args)?;
            let device = resolve(&device)?;
            let target = if let Some(t) = target {
                t
            } else {
                let fits: Vec<_> = mosim_build::target::list(&project)
                    .into_iter()
                    .filter(|t| t.platform == device.platform)
                    .collect();
                match fits.as_slice() {
                    [one] => one.id.clone(),
                    [] => bail!(
                        "no {} target: add one in the Build tab",
                        device.platform.as_str()
                    ),
                    many => bail!(
                        "which target? --target {}",
                        many.iter()
                            .map(|t| t.id.as_str())
                            .collect::<Vec<_>>()
                            .join(" | ")
                    ),
                }
            };
            let id = daemon_client::open_project(project.root())?;
            let mut params =
                json!({ "project": id, "target": target, "device": device.id, "tail": tail });
            if let Some(level) = level {
                params["level"] = json!(LogLevel::parse(&level));
            }
            let value = daemon_client::call("device.logs", &params)?;
            if args.json {
                println!("{}", serde_json::to_string_pretty(&value)?);
                return Ok(true);
            }
            let lines: Vec<LogLine> = serde_json::from_value(value["lines"].clone())?;
            if let Some(note) = value["note"].as_str() {
                println!("({note})");
            }
            for l in &lines {
                println!("{}", format_line(l));
            }
            if lines.is_empty() && value["note"].is_null() {
                println!("no log lines yet");
            }
            Ok(true)
        }
    }
}

/// `E game  TypeError: reward is undefined  at src/shop.ts:118`.
fn format_line(l: &LogLine) -> String {
    let level = match l.level {
        LogLevel::Verbose => "V",
        LogLevel::Debug => "D",
        LogLevel::Info => "I",
        LogLevel::Warn => "W",
        LogLevel::Error => "E",
    };
    let at = l
        .frames
        .iter()
        .find(|f| f.local)
        .or_else(|| l.frames.first())
        .map(|f| format!("  at {}:{}", f.file, f.line))
        .unwrap_or_default();
    format!("{level} {:<7} {}{at}", l.source, l.text)
}

pub fn cmd_toolchain(args: &ProjectArgs) -> Result<bool> {
    let tools = toolchain::all_tools();
    if args.json {
        println!("{}", serde_json::to_string_pretty(&tools)?);
        return Ok(true);
    }
    for t in &tools {
        let mark = match t.state {
            ToolState::Ok => "ok  ",
            ToolState::Missing if t.optional => "opt ",
            ToolState::Missing => "MISS",
            ToolState::Old => "OLD ",
            ToolState::Licence => "LIC ",
        };
        println!(
            "{mark} {} {}: {}{}",
            t.platform.as_str(),
            t.label,
            t.version
                .as_deref()
                .map(|v| format!("{v} · "))
                .unwrap_or_default(),
            t.path.as_deref().unwrap_or(&t.detail)
        );
    }
    Ok(tools.iter().all(|t| t.optional || t.ok()))
}
