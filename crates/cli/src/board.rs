//! `mosim board status|check|add|place`: a board for the agent that reads and draws it: a
//! release's plan board (by its id), the design board (`design`) or a session's board (by the
//! session id).

use anyhow::Result;
use clap::Subcommand;
use mosim_engine::board::{self, check, read};

use crate::agent::{ProjectArgs, open_project, print_json};

#[derive(Debug, Subcommand)]
pub enum BoardCommand {
    /// The board as you take it in: a picture of it with each item numbered, the items in
    /// reading order with where they sit and what they overlap, what changed since you last
    /// looked, and problems.
    Status {
        /// The board: a release id (`v0-5`, its plan board), `design` (the design board) or a session
        /// id (that session's board).
        board: String,
        /// Skip drawing the picture (quicker).
        #[arg(long)]
        no_picture: bool,
        /// Read one frame (a group's id or name) in full, with a sharp picture of just it.
        #[arg(long)]
        frame: Option<String>,
    },
    /// What breaks the board: bad files, missing sources, mockups that reach outside their file.
    Check { board: String },
    /// Put a picture file on the board (a PNG/JPG/WebP/GIF, or an SVG drawing).
    Add {
        board: String,
        file: std::path::PathBuf,
        #[arg(long)]
        title: Option<String>,
        /// The screen or thing it pictures (`ui:dialogue`): tasks naming that ref show it.
        #[arg(long)]
        shows: Option<String>,
    },
    /// Put items where you want them, all at once: `<id>=<x>,<y>` or `<id>=<x>,<y>,<w>,<h>`
    /// (top-left corner and size, measured like `board status` shows them). Then the whole board
    /// is tidied: each group's items in neat rows in your order, items linked by arrows as a flow
    /// left to right, groups hugging what they hold, nothing overlapping. No spots: just tidies.
    Place {
        board: String,
        #[arg(value_parser = parse_spot)]
        spots: Vec<board::Spot>,
        /// Keep your spots exactly as given; don't tidy the board.
        #[arg(long)]
        as_is: bool,
    },
}

/// `<id>=<x>,<y>[,<w>,<h>]`.
fn parse_spot(arg: &str) -> std::result::Result<board::Spot, String> {
    let bad = || format!("{arg:?}: write <id>=<x>,<y> or <id>=<x>,<y>,<w>,<h>");
    let (id, rest) = arg.split_once('=').ok_or_else(bad)?;
    let nums: Vec<f64> = rest
        .split(',')
        .map(|v| v.trim().parse::<f64>().map_err(|_| bad()))
        .collect::<std::result::Result<_, _>>()?;
    let (at, size) = match nums.as_slice() {
        [x, y] => ([*x, *y], None),
        [x, y, width, height] if *width > 0.0 && *height > 0.0 => {
            ([*x, *y], Some([*width, *height]))
        }
        _ => return Err(bad()),
    };
    Ok(board::Spot {
        id: id.trim().to_owned(),
        at,
        size,
    })
}

/// A new item id from what it is and the clock (`grab-m3k9x2`).
pub fn new_id(kind: &str) -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    let mut n = ms;
    let mut tag = String::new();
    while n > 0 {
        let d = u32::try_from(n % 36).unwrap_or(0);
        tag.insert(0, char::from_digit(d, 36).unwrap_or('0'));
        n /= 36;
    }
    format!("{kind}-{tag}")
}

pub fn cmd_board(args: &ProjectArgs, command: &BoardCommand) -> Result<bool> {
    let project = open_project(args)?;
    match command {
        BoardCommand::Status {
            board: b,
            no_picture,
            frame,
        } => {
            let key = b;
            let dir = board::dir_of(&project, b)?;
            let b = board::load(project.root(), &dir);
            if args.json {
                print_json(&b)?;
            } else {
                // What changed is kept per reader: the session running this, else one shared record.
                let reader = std::env::var("MOSIM_SESSION").unwrap_or_else(|_| "agent".to_owned());
                print!(
                    "{}",
                    read::read(
                        &project,
                        &dir,
                        &b,
                        key,
                        &reader,
                        !no_picture,
                        frame.as_deref()
                    )?
                );
            }
            Ok(true)
        }
        BoardCommand::Check { board: b } => {
            let dir = board::dir_of(&project, b)?;
            let b = board::load(project.root(), &dir);
            let problems = check::check(&dir, &b);
            let lines: Vec<String> = problems
                .iter()
                .map(|p| match &p.item {
                    Some(i) => format!("{i}: {}", p.text),
                    None => p.text.clone(),
                })
                .collect();
            if args.json {
                print_json(&lines)?;
            } else if lines.is_empty() {
                println!("ok");
            } else {
                for line in &lines {
                    println!("{line}");
                }
            }
            Ok(problems.iter().all(|p| p.warning))
        }
        BoardCommand::Add {
            board: b,
            file,
            title,
            shows,
        } => {
            let dir = board::dir_of(&project, b)?;
            let item = board::add_picture(
                &dir,
                &new_id("pic"),
                file,
                title.as_deref(),
                shows.as_deref(),
                "agent",
            )?;
            println!("{}", item.id);
            Ok(true)
        }
        BoardCommand::Place {
            board: b,
            spots,
            as_is,
        } => {
            let dir = board::dir_of(&project, b)?;
            board::place(&dir, spots)?;
            if *as_is {
                println!("placed {}", spots.len());
            } else {
                board::prettify(&dir)?;
                println!("placed {}, board tidied", spots.len());
            }
            Ok(true)
        }
    }
}
