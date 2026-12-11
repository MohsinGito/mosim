//! `mosim open` and `mosim art new|ref|start|redraw|stop|wait|use|fit|pack|sheets`
//! (doc 11 tools).

use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use clap::{Args, Subcommand};
use mosim_engine::{art, sessions, sheets};
use serde_json::json;

use crate::agent::{ProjectArgs, open_project};
use crate::{daemon_client, session};

#[derive(Debug, Subcommand)]
pub enum ArtCommand {
    /// Write a new request: `.mosim/art/<id>/request.md`, references copied beside it.
    New {
        /// `icons/gem`, `characters/wren/master` (folders group the Art tab).
        id: String,
        /// What it is, in a few words.
        #[arg(long)]
        title: String,
        /// The brief the art agent reads: what each file is, its use, size, background, and the role of
        /// each reference (style, layout, identity, edit target). Lines `- name.png` name the files.
        #[arg(long, allow_hyphen_values = true)]
        prompt: String,
        /// Pixel size: `512x512`.
        #[arg(long)]
        size: Option<String>,
        /// The screen, actor or character it is for (`ui:shop`, `character:wren`).
        #[arg(long = "for")]
        r#for: Option<String>,
        /// Where the packed image goes in the game's images folder (`ui/gem.png`).
        #[arg(long)]
        target: Option<String>,
        /// A reference image to attach (repeat): copied into `reference/`.
        #[arg(long = "ref")]
        refs: Vec<String>,
    },
    /// Add reference images to a request (`reference/`; the art agent gets them attached).
    Ref { id: String, files: Vec<String> },
    /// Send a request to the art agent to draw (a session in the running app). `--wait` waits for it.
    Start {
        id: String,
        #[arg(long)]
        wait: bool,
        /// With `--wait`: seconds before it returns "still drawing" (exit 3; run `wait` again).
        #[arg(long, default_value_t = 100)]
        timeout: u64,
    },
    /// Ask for a new version: says only what changes; older results stay. Then `start` it.
    Redraw {
        id: String,
        #[arg(allow_hyphen_values = true)]
        change: String,
    },
    /// Copy the current version's images into a project folder (results stay as they are).
    /// `--key` removes the flat background of PNGs that came back without alpha; the fit options
    /// trim and shrink the copies. Copied into the images folder, their sheet is packed again.
    Use {
        id: String,
        /// Project-relative folder: `public/assets/PNG/ui`, `.mosim/characters/wren/parts`.
        #[arg(long)]
        to: String,
        /// Only these files (repeat).
        #[arg(long)]
        only: Vec<String>,
        #[arg(long)]
        key: bool,
        #[command(flatten)]
        fit: FitArgs,
    },
    /// Trim and shrink PNGs in place, to the size the game draws them at (never enlarges).
    Fit {
        /// Project-relative PNG files.
        #[arg(required = true)]
        files: Vec<String>,
        #[command(flatten)]
        fit: FitArgs,
    },
    /// Pack the images folder's PNGs into sprite sheets (only sheets whose PNGs changed).
    /// One sheet per top-level folder, or as `<images>/sheets.json` groups them.
    Pack {
        /// Only this sheet.
        #[arg(long)]
        sheet: Option<String>,
        /// Pack even if nothing changed.
        #[arg(long)]
        force: bool,
    },
    /// List the sprite sheets: frames, pages, fill, out of date, and PNGs no sheet takes.
    Sheets,
    /// Stop the art agent drawing a request (its brief was wrong): images it already made stay. Then
    /// `redraw` with the fix and `start` again.
    Stop { id: String },
    /// Wait for a request's images. Exit 0 prints them, 1 failed, 3 still drawing (run it again).
    Wait {
        id: String,
        /// Seconds before it returns "still drawing".
        #[arg(long, default_value_t = 100)]
        timeout: u64,
    },
}

/// How to fit a PNG (`mosim art fit`, `mosim art use`).
#[derive(Debug, Clone, Copy, Default, Args)]
pub struct FitArgs {
    /// Cut the clear margin off.
    #[arg(long)]
    trim: bool,
    /// Longest side at most this many pixels.
    #[arg(long)]
    max: Option<u32>,
    /// Width at most this many pixels (height follows).
    #[arg(long)]
    width: Option<u32>,
    /// Height at most this many pixels (width follows).
    #[arg(long)]
    height: Option<u32>,
    /// Trim, then centre the art on a square canvas this size, its longest side `--fill` of it:
    /// a family of icons framed alike.
    #[arg(long)]
    square: Option<u32>,
    /// With `--square`: share of the canvas the art takes (default 0.86).
    #[arg(long)]
    fill: Option<f64>,
}

impl FitArgs {
    fn fit(self) -> sheets::Fit {
        sheets::Fit {
            trim: self.trim,
            max: self.max,
            width: self.width,
            height: self.height,
            square: self.square,
            fill: self.fill,
        }
    }
}

/// `mosim open [dir]`.
pub fn cmd_open(args: &ProjectArgs) -> Result<bool> {
    let project = open_project(args)?;
    let id = daemon_client::open_project(project.root())?;
    let daemon = daemon_client::running().context("Mosim isn't running")?;
    println!("opened {} ({id})", project.config.name);
    if daemon.web {
        let token = daemon
            .token
            .as_deref()
            .map(|t| format!("?token={t}"))
            .unwrap_or_default();
        println!("{}/{token}", daemon.url);
    }
    Ok(true)
}

/// `mosim art …`.
#[allow(clippy::too_many_lines)] // one arm per subcommand
pub fn cmd_art(args: &ProjectArgs, command: ArtCommand) -> Result<bool> {
    let project = open_project(args)?;
    match command {
        ArtCommand::New {
            id,
            title,
            prompt,
            size,
            r#for,
            target,
            refs,
        } => {
            let size = size
                .map(|s| {
                    let (w, h) = s.split_once(['x', 'X']).context("size is WxH: 512x512")?;
                    Ok::<_, anyhow::Error>((w.trim().parse()?, h.trim().parse()?))
                })
                .transpose()?;
            let mut req = art::create(
                &project,
                &art::NewArtRequest {
                    id,
                    title,
                    prompt,
                    size,
                    slot: art::ArtSlot {
                        r#for,
                        ..art::ArtSlot::default()
                    },
                    target,
                    ..art::NewArtRequest::default()
                },
            )?;
            if !refs.is_empty() {
                req = art::add_references(&project, &req.id, read_files(&refs)?)?;
            }
            crate::task::made_for_request(&project, &format!("art:{}", req.id));
            println!("wrote {}", req.path);
            for r in &req.references {
                println!("  reference {r}");
            }
            println!("next: mosim art start {} --wait", req.id);
            Ok(true)
        }
        ArtCommand::Ref { id, files } => {
            let req = art::add_references(&project, &id, read_files(&files)?)?;
            for r in &req.references {
                println!("reference {r}");
            }
            Ok(true)
        }
        ArtCommand::Redraw { id, change } => {
            let req = art::revise(&project, &id, &change)?;
            println!(
                "{} is now v{} (v{} kept) · next: mosim art start {} --wait",
                req.id,
                req.version,
                req.version - 1,
                req.id
            );
            Ok(true)
        }
        ArtCommand::Start { id, wait, timeout } => {
            let req = art::get(&project, &id)?;
            if req.versions.iter().any(|v| v.version == req.version) {
                bail!(
                    "{id} v{} is already drawn: mosim art redraw {id} \"<what changes>\" first",
                    req.version
                );
            }
            let (task, attachments) = art::draw_task(&req);
            let pid = daemon_client::open_project(project.root())?;
            let targets: Vec<String> = req.slot.r#for.clone().into_iter().collect();
            let record = daemon_client::call(
                "session.start",
                &json!({
                    "project": pid,
                    "request": { "section": "art", "job": "generate", "targets": targets,
                                 "task": task, "attachments": attachments, "checklist": [] },
                    "title": format!("Art · {}", req.title),
                    "item": id,
                    "version": req.version,
                    // Run from an agent's terminal: its session shows this one under it.
                    "spawnedBy": std::env::var("MOSIM_SESSION").ok(),
                }),
            )?;
            println!(
                "The art agent is drawing {id} v{} (session {})",
                req.version,
                record["id"].as_str().unwrap_or("?")
            );
            if wait {
                return wait_for(&project, &id, timeout);
            }
            println!(
                "Nothing tells you when the art agent is done: mosim art wait {id} (or mosim session wait for all); wrong brief: mosim art stop {id}"
            );
            Ok(true)
        }
        ArtCommand::Use {
            id,
            to,
            only,
            key,
            fit,
        } => {
            let used = art::use_results(&project, &id, &to, &only)?;
            for u in &used {
                if u.opaque && key {
                    let dest = project.root().join(&u.to);
                    let r = mosim_engine::anim_tool::key_file(&dest, &dest)?;
                    println!(
                        "{} → {} (background {} removed, {:.0}%)",
                        u.from,
                        u.to,
                        r["key"].as_str().unwrap_or("?"),
                        r["removed"].as_f64().unwrap_or(0.0) * 100.0
                    );
                } else if u.opaque {
                    println!(
                        "{} → {} (no alpha: --key removes its flat background)",
                        u.from, u.to
                    );
                } else {
                    println!("{} → {}", u.from, u.to);
                }
            }
            let fit = fit.fit();
            for u in used
                .iter()
                .filter(|u| u.to.to_ascii_lowercase().ends_with(".png"))
            {
                if !fit.is_empty() {
                    print_fit(&u.to, sheets::fit_file(&project.root().join(&u.to), &fit)?);
                }
            }
            // Into the images folder: the sheets it feeds are packed again.
            let images = sheets::images_dir(&project);
            if images.is_some_and(|d| project.root().join(&to).starts_with(d)) {
                print_sheets(&project, &sheets::pack(&project, None, false)?);
            }
            Ok(true)
        }
        ArtCommand::Fit { files, fit } => {
            let fit = fit.fit();
            if fit.is_empty() {
                bail!("say how to fit: --trim, --max, --width, --height or --square");
            }
            for f in &files {
                let path = project.resolve(f)?;
                print_fit(f, sheets::fit_file(&path, &fit)?);
            }
            if sheets::images_dir(&project)
                .is_some_and(|d| files.iter().any(|f| project.root().join(f).starts_with(&d)))
            {
                println!("next: mosim art pack");
            }
            Ok(true)
        }
        ArtCommand::Pack { sheet, force } => {
            print_sheets(&project, &sheets::pack(&project, sheet.as_deref(), force)?);
            Ok(true)
        }
        ArtCommand::Sheets => {
            let (plan, states) = sheets::status(&project)?;
            print_sheets(&project, &(plan, states));
            Ok(true)
        }
        ArtCommand::Stop { id } => {
            let drawing: Vec<_> = sessions::list(&project)
                .into_iter()
                .filter(|r| r.item.as_deref() == Some(id.as_str()) && r.ended.is_none())
                .collect();
            if drawing.is_empty() {
                println!("The art agent isn't drawing {id}");
            }
            for r in &drawing {
                session::control(&project, &r.id, "session.stop", json!({}))?;
                println!("stopped {} ({})", r.title, r.id);
            }
            if !drawing.is_empty() {
                println!("next: mosim art redraw {id} \"<the fix>\", then mosim art start {id}");
            }
            Ok(true)
        }
        ArtCommand::Wait { id, timeout } => wait_for(&project, &id, timeout),
    }
}

fn print_fit(file: &str, (before, after): ([u32; 2], [u32; 2])) {
    if before == after {
        println!("{file}: {}x{} (unchanged)", before[0], before[1]);
    } else {
        println!(
            "{file}: {}x{} → {}x{}",
            before[0], before[1], after[0], after[1]
        );
    }
}

/// One line per sheet, then what stays loose.
fn print_sheets(
    project: &mosim_project::Project,
    (plan, states): &(sheets::Plan, Vec<sheets::SheetState>),
) {
    // The URL the game loads them from: `public/` is served at the root.
    let rel = project.relative(&plan.sheets_dir).unwrap_or_default();
    let url = rel.strip_prefix("public/").unwrap_or(&rel);
    if states.is_empty() {
        println!(
            "no sheets: put PNGs in folders by kind under {} (ui/, icons/, …)",
            plan.images.display()
        );
    }
    for s in states {
        let pages: Vec<String> = s.pages.iter().map(|[w, h]| format!("{w}x{h}")).collect();
        let what = if s.packed {
            "packed"
        } else if s.stale {
            "out of date: mosim art pack"
        } else {
            "up to date"
        };
        println!(
            "{}: {} frames, {} page{} ({}), {}% full, {what}",
            s.name,
            s.frames,
            pages.len(),
            if pages.len() == 1 { "" } else { "s" },
            pages.join(", "),
            s.fill
        );
        for f in &s.too_big {
            println!("  {f}: too big for a {}px page, stays a file", plan.max);
        }
    }
    if !plan.loose.is_empty() {
        println!("not in a sheet (load as files): {}", plan.loose.join(", "));
    }
    if !states.is_empty() {
        let name = &states[0].name;
        println!(
            "sheets in {rel}; the game loads one with this.load.multiatlas(\"{name}\", \"{url}/{name}.json\", \"{url}/\") and draws this.add.image(x, y, \"{name}\", \"<path without .png>\")"
        );
    }
}

/// Reads files for `add_references`, keeping their names.
fn read_files(paths: &[String]) -> Result<Vec<(String, Vec<u8>)>> {
    paths
        .iter()
        .map(|p| {
            let path = std::path::Path::new(p);
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .with_context(|| format!("{p} has no file name"))?
                .to_owned();
            let bytes = std::fs::read(path).with_context(|| format!("reading {p}"))?;
            Ok((name, bytes))
        })
        .collect()
}

/// Waits for a request's current version: prints its images (done), says it failed, or exits 3
/// when it is still drawing after `timeout` seconds (agent shells time out; call again). A version
/// with some images is only done once the art agent drawing it has ended (it saves files one by one).
fn wait_for(project: &mosim_project::Project, id: &str, timeout: u64) -> Result<bool> {
    let started = Instant::now();
    loop {
        let req = art::get(project, id)?;
        let drawing = sessions::list(project)
            .into_iter()
            .any(|r| r.item.as_deref() == Some(id) && r.ended.is_none());
        match req.status.as_str() {
            "done" if !drawing => {
                for v in req.versions.iter().filter(|v| v.version == req.version) {
                    for image in &v.images {
                        println!("{image}");
                    }
                }
                println!(
                    "look at every image before you use it; redraw: mosim art redraw {id} \"<what changes>\""
                );
                return Ok(true);
            }
            "failed" => {
                println!(
                    "{id} v{} failed to draw: read the art agent's session (mosim session list), then start it again",
                    req.version
                );
                return Ok(false);
            }
            _ => {}
        }
        if started.elapsed() > Duration::from_secs(timeout) {
            let status = if drawing {
                "drawing"
            } else {
                req.status.as_str()
            };
            println!("{id} is still {status}: run mosim art wait {id} again");
            std::process::exit(3);
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}
