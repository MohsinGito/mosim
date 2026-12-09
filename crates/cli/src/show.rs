//! `mosim show <what>`: pictures of a move, a board item, a clip or a device. Prints the picture's
//! path, then anything else the page said. The game itself agents run and look at their own way;
//! the app's own views (Frame by frame, board Show cards) still picture it through `show.render`.

use std::fmt::Write as _;

use anyhow::{Context, Result};
use clap::Args;
use mosim_build::devices::{ActionCtx, DeviceAction};
use mosim_engine::show::{self, ShowRequest, Shown};

use crate::agent::{ProjectArgs, open_project, print_json};

#[allow(clippy::struct_excessive_bools)] // one per flag
#[derive(Debug, Args)]
pub struct ShowArgs {
    /// What to show: `move:hero/slash`, `board:v0-3/pic-1`, `clip:<file>`, `device:pixel-8`.
    pub what: String,
    /// One frame this many seconds in.
    #[arg(long, conflicts_with_all = ["from", "to"])]
    pub at: Option<f64>,
    /// A strip of frames from this time (s)…
    #[arg(long)]
    pub from: Option<f64>,
    /// …to this time (s).
    #[arg(long)]
    pub to: Option<f64>,
    /// How many frames in the strip (default 12); for a move, `A-B` is a range of its frames.
    #[arg(long)]
    pub frames: Option<String>,
    /// A reference clip above the frames, at the same times: `clip:<file>@<seconds>`.
    #[arg(long)]
    pub beside: Option<String>,
    /// Also put the picture on this board (a release id, `design`, or a session id).
    #[arg(long)]
    pub board: Option<String>,
    /// Moves: about a dozen frames across the whole move.
    #[arg(long)]
    pub sheet: bool,
    /// Moves: black fill, to see the silhouette.
    #[arg(long)]
    pub silhouette: bool,
    /// Moves: joints, hulls, paths and hit shapes drawn on top.
    #[arg(long)]
    pub xray: bool,
    /// Moves: how each chain of joints (ear, tail, leg…) turns over time, one chart per chain,
    /// numbered on a picture of the character. A hold is a flat line, a snap a steep drop.
    #[arg(long)]
    pub graph: bool,
    /// With --graph: another move charted below on the same time scale, `<character>/<move>`
    /// (a demo comes in with `mosim anim demos <id> --add`).
    #[arg(long, requires = "graph")]
    pub vs: Option<String>,
    /// With --vs: charts side by side on one scale, `ours=theirs,…` (chain numbers or joint names).
    #[arg(long, requires = "vs")]
    pub pair: Option<String>,
}

/// `mosim show …`.
pub fn cmd_show(args: &ProjectArgs, a: &ShowArgs) -> Result<bool> {
    let project = open_project(args)?;
    if let Some((kind, _)) = a.what.split_once(':')
        && matches!(
            kind,
            "ui" | "actor" | "component" | "scene" | "scenario" | "moment"
        )
    {
        anyhow::bail!(
            "Mosim doesn't play the game for agents: run it and look your own way (`mosim run list` has its port)"
        );
    }
    let shown = match a.what.strip_prefix("device:") {
        Some(id) => device_shot(&project, &a.what, id)?,
        None => show::render(
            &project,
            &ShowRequest {
                what: a.what.clone(),
                state: None,
                device: None,
                at: a.at,
                from: a.from,
                to: a.to,
                frames: a.frames.clone(),
                beside: a.beside.clone(),
                sheet: a.sheet,
                silhouette: a.silhouette,
                xray: a.xray,
                graph: a.graph,
                vs: a.vs.clone(),
                pair: a.pair.clone(),
            },
        )?,
    };
    let placed = match &a.board {
        Some(b) => Some(put_on_board(&project, b, &shown)?),
        None => None,
    };
    if args.json {
        print_json(&shown)?;
        return Ok(true);
    }
    // Paths are relative to the game folder.
    let mut head = shown.picture.clone();
    if shown.frames.len() > 1 {
        let (first, last) = (shown.frames[0].t, shown.frames[shown.frames.len() - 1].t);
        let n = shown.frames.len();
        let _ = write!(head, " · {n} frames · {first:.2} to {last:.2} s");
        if let Some(dir) = std::path::Path::new(&shown.frames[0].file).parent() {
            let _ = write!(head, " · each frame: {}/f000.png …", dir.display());
        }
    } else if let Some(f) = shown.frames.first().filter(|f| f.t > 0.0) {
        let _ = write!(head, " · at {:.2} s", f.t);
    }
    println!("{head}");
    for line in shown.numbers.iter().chain(&shown.notes) {
        println!("{line}");
    }
    if let Some(id) = placed {
        println!("on the board as {id}");
    }
    Ok(true)
}

/// A real phone or emulator's screen, through its platform plugin.
fn device_shot(project: &mosim_project::Project, what: &str, id: &str) -> Result<Shown> {
    let device = crate::device::resolve(id)?;
    let plugin = mosim_build::platform::get(device.platform).context("unknown platform")?;
    let media = mosim_build::devices::media_dir(project);
    let ctx = ActionCtx {
        device: &device,
        target: None,
        artifact: None,
        media_dir: &media,
        dev_url: None,
    };
    let outcome = plugin.action(&ctx, DeviceAction::Shot)?;
    let file = outcome.file.with_context(|| outcome.message.clone())?;
    Ok(show::single(project, what, &file)?)
}

/// Copies the picture into the board's media and adds it as an item; returns the item id.
fn put_on_board(project: &mosim_project::Project, key: &str, shown: &Shown) -> Result<String> {
    use mosim_engine::board;
    let dir = board::dir_of(project, key)?;
    let id = crate::board::new_id("show");
    let item = board::add_picture(
        &dir,
        &id,
        &project.root().join(&shown.picture),
        Some(&shown.what),
        Some(&shown.what),
        "agent",
    )?;
    Ok(item.id)
}
