//! `mosim` command-line interface: the daemon (`serve`), project setup (`init`), and the
//! commands agents use to pull context and check their work (`where`, `uses`, `missing`, `map`,
//! `check`, `lint`, `brief`, `direction learn`, `task tick`).

mod agent;
mod anim;
mod anim_controls;
mod board;
mod build;
mod configs;
mod content;
mod daemon_client;
mod device;
mod generate;
mod ops;
mod pic;
mod playable;
mod publish;
mod recipe;
mod ref_phone;
mod reference;
mod release;
mod retention;
mod rig;
mod run;
mod scenario;
mod session;
mod show;
mod skin;
mod task;
mod tools;
mod video;

use std::net::IpAddr;
use std::path::PathBuf;

use agent::{DirectionCommand, ProjectArgs};
use anyhow::{Result, bail};
use clap::{Args, Parser, Subcommand};
use mosim_core::Config;
use mosim_core::server::{self, ServerOptions};
use mosim_engine::checks::CheckKind;
use tracing::{info, warn};
use tracing_subscriber::EnvFilter;

#[derive(Debug, Parser)]
#[command(name = "mosim", version, about = "Mosim: AI game engine editor")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Start the core server and serve the web UI.
    Serve(ServeArgs),

    /// Run the daemon without the web UI (what the desktop app and agents talk to).
    Daemon(ServeArgs),

    /// Intake sources: decode one on demand, query its tables and digests.
    Ref {
        #[command(subcommand)]
        command: reference::RefCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Check the tools intake uses; `--install` sets up the research Python (`UnityPy`).
    Doctor {
        #[arg(long)]
        install: bool,
    },

    /// Open a project in the running Mosim (and print the browser URL in browser mode).
    Open {
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Art requests for the art agent: write one with references, send it, wait for its images.
    Art {
        #[command(subcommand)]
        command: tools::ArtCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Show anything as pictures: a screen, an actor, the game at a Scenario, a moment as a strip
    /// of frames over time, a character's move, a board item, a clip, a device. Prints the
    /// picture's path and the numbers read from the game.
    Show {
        #[command(flatten)]
        args: show::ShowArgs,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Make the current folder (or --project) a Mosim project.
    Init {
        /// Project name (default: from the folder name).
        #[arg(long)]
        name: Option<String>,
        /// Engine: phaser, three or other (default: detected from package.json).
        #[arg(long)]
        engine: Option<String>,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Install or refresh Mosim's agent files (section skills, in `.mosim/`).
    Install {
        /// Also write the game's own agent files: skills in .claude/skills and .agents/skills,
        /// and .claude/settings.json permissions (the Mosim block in CLAUDE.md/AGENTS.md is always written).
        #[arg(long)]
        game_files: bool,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Run the free checks: schema, refs, UI lint (and the game's gate with --gate).
    Check {
        /// Only these checks (schema, refs, lint, gate).
        #[arg(long, value_delimiter = ',')]
        only: Vec<String>,
        /// Also run the gate (typecheck, tests, build from project.json).
        #[arg(long)]
        gate: bool,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Lint one screen (or all) on every project device and state.
    Lint {
        /// The screen's id (`shop` or `ui:shop`).
        #[arg(value_name = "SCREEN")]
        layout: Option<String>,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Direction cards: propose a learned line for the user to accept.
    Direction {
        #[command(subcommand)]
        command: DirectionCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Each direction's recipes: list them (where used, what is older or not built), show one.
    Recipe {
        #[command(subcommand)]
        command: recipe::RecipeCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Releases on the roadmap: list them, add a new one.
    Release {
        #[command(subcommand)]
        command: release::ReleaseCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Release tasks: list, show, new, tick, move, replay, comment.
    #[command(alias = "card")]
    Task {
        #[command(subcommand)]
        command: task::TaskCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Build targets (doc 16): targets, doctor, run, log, report.
    Build {
        #[command(subcommand)]
        command: build::BuildCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Publish (doc 16): the step library, a pipeline's checks, plan and preview; `apply --yes`
    /// for CI.
    Publish {
        #[command(subcommand)]
        command: publish::PublishCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Devices (doc 16): list them, read a game's log on one, take a screenshot.
    Device {
        #[command(subcommand)]
        command: device::DeviceCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Toolchains (doc 16): what each platform needs on this machine, and where it is.
    Toolchain {
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// The game player: copies `@mosim/runtime` into `.mosim/runtime/` (or updates it) and
    /// says whether the game's package.json uses it yet.
    Runtime {
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Rigged characters (doc 19): body and moves in short text, contact sheets, a pose
    /// solver, the free move checks, timing numbers, the library and the bake.
    Anim {
        #[command(subcommand)]
        command: anim::AnimCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// The rig kit (doc 27): cut a painting along its lines, ask the art agent for whole parts and put
    /// them back, stack them, build joints and wave moves, film at 1:1, close-ups that follow parts.
    Rig {
        #[command(subcommand)]
        command: rig::RigCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// The game's knobs (doc 18): list, find by words, set one value.
    Config {
        #[command(subcommand)]
        command: configs::ConfigCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// The game's own content files and its loader (doc 30): `<id>.screen.json`,
    /// `<id>.actor.json`, `<id>.feel.json` and `theme.json` anywhere in the game's source.
    Content {
        #[command(subcommand)]
        command: content::ContentCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Scenarios (doc 29): `.mosim/scenarios/**/<id>.scenario.ts` files, their link check and play check.
    Scenario {
        #[command(subcommand)]
        command: scenario::ScenarioCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// The programs Mosim runs for the game (`project.json` `run`): list, logs, restart, stop.
    Run {
        #[command(subcommand)]
        command: run::RunCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// The game's action buttons (Play › Actions): list them, run one.
    Action {
        #[command(subcommand)]
        command: run::ActionCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Reskins (doc 28): what's in the game's skin, a skin's cards, the skin check.
    Skin {
        #[command(subcommand)]
        command: skin::SkinCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// A release's plan board: what's on it, what changed since its tasks were made, the check, a
    /// mockup drawn to PNG.
    Board {
        #[command(subcommand)]
        command: board::BoardCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Pictures (plan `studio-content`): edit the document the picture editor shows, run AI
    /// tools, export and save.
    Pic {
        #[command(subcommand)]
        command: pic::PicCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Video edits in Studio: list them and export them (Mosim's window renders them).
    Video {
        #[command(subcommand)]
        command: video::VideoCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Playable ads (plan `studio-content`): make, show and pack them for each ad network.
    Playable {
        #[command(subcommand)]
        command: playable::PlayableCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Retention (doc 22): top leak, what changed since the last run, the label (≤5 lines).
    Sim {
        /// A player set from retention/sets.json (default: the first).
        #[arg(long)]
        set: Option<String>,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Retention leaks, one line each: where, players lost, types, label.
    Leaks {
        #[arg(long)]
        set: Option<String>,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Retention player types (doc 22).
    Players {
        #[command(subcommand)]
        command: retention::PlayersCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Run sections' adapters: check every view's functions, or call one (as a dry run).
    Ops {
        #[command(subcommand)]
        command: ops::OpsCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Game-defined sections: `mosim section new seasons`.
    Section {
        #[command(subcommand)]
        command: ops::SectionCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Make a sound, music, voice line (ElevenLabs) or video (Seedance) through Mosim, which
    /// holds the keys and adds the cost to the session.
    Gen {
        #[command(flatten)]
        args: generate::GenArgs,
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Agent spend: today, this week, by section, agent and job, against the budgets.
    Cost {
        #[command(flatten)]
        project: ProjectArgs,
    },

    /// Say your work in this session is finished: when your turn ends, Mosim builds the game and
    /// marks the work done. End a turn without it and Mosim waits for the user's reply.
    Done,

    /// Hand the rest to a fresh session (after writing the handoff note Mosim asked for).
    Handoff,

    /// Agent sessions: list, show a transcript, wait for, stop or tell the ones you started.
    Session {
        #[command(subcommand)]
        command: session::SessionCommand,
        #[command(flatten)]
        project: ProjectArgs,
    },
}

// Doc comments here are `--help` text, so env var names stay unquoted.
#[allow(clippy::doc_markdown)]
#[derive(Debug, Args)]
struct ServeArgs {
    /// Address to bind. Overrides MOSIM_HOST (default 127.0.0.1).
    #[arg(long)]
    host: Option<IpAddr>,

    /// Port to listen on; 0 picks a free one. Overrides MOSIM_PORT (default 7420).
    #[arg(long, short)]
    port: Option<u16>,

    /// Data directory. Overrides MOSIM_DATA_DIR (default ~/.mosim).
    #[arg(long)]
    data_dir: Option<PathBuf>,

    /// Built web UI to serve. Defaults to `web/` next to the binary, then `./apps/web/dist`.
    #[arg(long, env = "MOSIM_WEB_DIR")]
    web_dir: Option<PathBuf>,

    /// Serve the API only, without the web UI.
    #[arg(long, conflicts_with = "web_dir")]
    no_web: bool,

    /// Require this token on /ws and /f (`?token=`). Overrides MOSIM_TOKEN.
    #[arg(long)]
    token: Option<String>,

    /// Exit when stdin closes, so a sidecar never outlives its parent process.
    #[arg(long, hide = true)]
    exit_with_stdin: bool,
}

#[allow(clippy::too_many_lines)] // one arm per command
fn main() -> Result<()> {
    let cli = Cli::parse();
    // The sound decoder notes every MP4 box it skips; only its errors matter.
    let default_level = if matches!(cli.command, Command::Serve(_) | Command::Daemon(_)) {
        "info,symphonia=error,symphonia_format_isomp4=error"
    } else {
        "warn,symphonia=error,symphonia_format_isomp4=error"
    };
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(default_level)),
        )
        .init();

    let ok = match cli.command {
        Command::Serve(args) => {
            tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()?
                .block_on(serve(args))?;
            true
        }
        Command::Daemon(mut args) => {
            args.no_web = true;
            args.web_dir = None;
            tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()?
                .block_on(serve(args))?;
            true
        }
        Command::Open { project } => tools::cmd_open(&project)?,
        Command::Ref { command, project } => {
            reference::cmd_ref(&project, command).map(|()| true)?
        }
        Command::Doctor { install } => reference::cmd_doctor(install).map(|()| true)?,
        Command::Art { command, project } => tools::cmd_art(&project, command)?,
        Command::Show { args, project } => show::cmd_show(&project, &args)?,
        Command::Init {
            name,
            engine,
            project,
        } => init(&project, name, engine.as_deref())?,
        Command::Install {
            game_files,
            project,
        } => install(&project, game_files)?,
        Command::Check {
            only,
            gate,
            project,
        } => {
            let kinds = only
                .iter()
                .map(|k| parse_check(k))
                .collect::<Result<Vec<_>>>()?;
            agent::cmd_check(&project, &kinds, gate)?
        }
        Command::Lint { layout, project } => agent::cmd_lint(&project, layout.as_deref())?,
        Command::Direction { command, project } => {
            agent::cmd_direction(&project, command).map(|()| true)?
        }
        Command::Release { command, project } => release::cmd_release(&project, command)?,
        Command::Task { command, project } => task::cmd_task(&project, command)?,
        Command::Recipe { command, project } => recipe::cmd_recipe(&project, command)?,
        Command::Build { command, project } => build::cmd_build(&project, command)?,
        Command::Publish { command, project } => publish::cmd_publish(&project, command)?,
        Command::Device { command, project } => device::cmd_device(&project, command)?,
        Command::Toolchain { project } => device::cmd_toolchain(&project)?,
        Command::Content { command, project } => content::cmd_content(&project, command)?,
        Command::Runtime { project } => agent::cmd_runtime(&project).map(|()| true)?,
        Command::Anim { command, project } => anim::cmd_anim(&project, command)?,
        Command::Rig { command, project } => rig::cmd_rig(&project, command).map(|()| true)?,
        Command::Config { command, project } => configs::cmd_config(&project, command)?,
        Command::Scenario { command, project } => scenario::cmd_scenario(&project, command)?,
        Command::Run { command, project } => run::cmd_run(&project, command)?,
        Command::Action { command, project } => run::cmd_action(&project, command)?,
        Command::Board { command, project } => board::cmd_board(&project, &command)?,
        Command::Pic { command, project } => pic::cmd_pic(&project, command)?,
        Command::Playable { command, project } => playable::cmd_playable(&project, command)?,
        Command::Video { command, project } => video::cmd_video(&project, command)?,
        Command::Skin { command, project } => skin::cmd_skin(&project, command)?,
        Command::Sim { set, project } => retention::cmd_sim(&project, set.as_deref())?,
        Command::Leaks { set, project } => retention::cmd_leaks(&project, set.as_deref())?,
        Command::Players { command, project } => retention::cmd_players(&project, &command)?,
        Command::Ops { command, project } => ops::cmd_ops(&project, command)?,
        Command::Section { command, project } => ops::cmd_section(&project, command)?,
        Command::Gen { args, project } => generate::cmd_gen(&project, &args)?,
        Command::Cost { project } => session::cmd_cost(&project)?,
        Command::Session { command, project } => session::cmd_session(&project, command)?,
        Command::Done => session::cmd_end(mosim_engine::sessions::Ending::Done)?,
        Command::Handoff => session::cmd_end(mosim_engine::sessions::Ending::Handoff)?,
    };
    if !ok {
        std::process::exit(1);
    }
    Ok(())
}

fn parse_check(kind: &str) -> Result<CheckKind> {
    Ok(match kind.trim() {
        "schema" => CheckKind::Schema,
        "refs" => CheckKind::Refs,
        "lint" => CheckKind::Lint,
        "gate" => CheckKind::Gate,
        other => bail!("unknown check {other:?} (schema, refs, lint, gate)"),
    })
}

fn init(args: &ProjectArgs, name: Option<String>, engine: Option<&str>) -> Result<bool> {
    let root = match &args.project {
        Some(path) => path.clone(),
        None => std::env::current_dir()?,
    };
    let engine = match engine {
        None => None,
        Some("phaser") => Some(mosim_project::Engine::Phaser),
        Some("three") => Some(mosim_project::Engine::Three),
        Some("other") => Some(mosim_project::Engine::Other),
        Some(other) => bail!("unknown engine {other:?} (phaser, three, other)"),
    };
    let project =
        mosim_project::init::init(&root, mosim_project::init::InitOptions { name, engine })?;
    let cards = mosim_engine::direction::ensure_default_cards(&project)?;
    let report = mosim_engine::install::install(
        &project,
        &mosim_engine::sections::Registry::load(&project),
        mosim_engine::install::InstallOptions::default(),
    )?;
    println!(
        "Created {} ({}) with {} Direction cards and {} agent skills.",
        project.config.name,
        project.config.engine.label(),
        cards.len(),
        report.skills.len()
    );
    println!("Next: `mosim serve` and open the folder.");
    Ok(true)
}

fn install(args: &ProjectArgs, game_files: bool) -> Result<bool> {
    let project = agent::open_project(args)?;
    let report = mosim_engine::install::install(
        &project,
        &mosim_engine::sections::Registry::load(&project),
        mosim_engine::install::InstallOptions { game_files },
    )?;
    if !report.changed() {
        println!("agent files are up to date");
    }
    for skill in &report.skills {
        println!("wrote {skill}");
    }
    for file in &report.instructions {
        println!("updated the Mosim block in {file}");
    }
    if report.permissions {
        println!("updated .claude/settings.json permissions");
    }
    for dir in &report.removed {
        println!("removed {dir} (Mosim's skills now live in .mosim/)");
    }
    Ok(true)
}

async fn serve(args: ServeArgs) -> Result<()> {
    let mut config = Config::from_env()?;
    if let Some(host) = args.host {
        config.host = host;
    }
    if let Some(port) = args.port {
        config.port = port;
    }
    if let Some(dir) = args.data_dir {
        config.data_dir = dir;
    }
    if let Some(token) = args.token.filter(|t| !t.is_empty()) {
        config.token = Some(token);
    }

    let static_dir = if args.no_web {
        None
    } else {
        resolve_web_dir(args.web_dir)
    };
    if static_dir.is_none() && !args.no_web {
        warn!("web UI not found (build it with `npm run build -w @mosim/web`); serving API only");
    }

    server::serve(
        &config,
        ServerOptions { static_dir },
        shutdown_signal(args.exit_with_stdin),
    )
    .await
}

fn resolve_web_dir(explicit: Option<PathBuf>) -> Option<PathBuf> {
    if explicit.is_some() {
        return explicit;
    }
    let beside_exe = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("web")));
    beside_exe
        .into_iter()
        .chain([PathBuf::from("apps/web/dist")])
        .find(|dir| dir.join("index.html").is_file())
}

async fn shutdown_signal(exit_with_stdin: bool) {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    let stdin_closed = async {
        if !exit_with_stdin {
            return std::future::pending().await;
        }
        // A plain thread, not tokio's stdin, so a blocked read never holds up runtime shutdown.
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        std::thread::spawn(move || {
            let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
            let _ = tx.send(());
        });
        let _ = rx.await;
    };

    tokio::select! {
        () = ctrl_c => info!("received ctrl-c"),
        () = terminate => info!("received SIGTERM"),
        () = stdin_closed => info!("stdin closed; parent exited"),
    }
}
