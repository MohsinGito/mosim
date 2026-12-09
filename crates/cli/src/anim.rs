//! `mosim anim …` (doc 19, A4): rigged characters for agents, 0 tokens. Short text views of the
//! body and moves, contact sheets to look at after every change, a pose solver that writes
//! nothing, the free move checks, timing numbers beside a reference move, the library, and the
//! bake that ships a rig to the game.

use anyhow::{Context, Result, bail};
use clap::Subcommand;
use mosim_engine::anim_tool::{self, ReferenceMove};
use mosim_engine::{anim, anim_text};
use serde_json::{Map, Value, json};

use crate::agent::{ProjectArgs, open_project, print_json};

#[derive(Debug, Subcommand)]
pub enum AnimCommand {
    /// A new rigged character from a template: `.mosim/characters/<id>/` with `body.json` and
    /// empty `parts/` and `moves/`.
    New {
        character: String,
        /// humanoid, quadruped, flyer, serpent, blob or prop (`mosim anim library` describes them).
        #[arg(long, default_value = "humanoid")]
        template: String,
        /// Display name.
        #[arg(long)]
        name: Option<String>,
    },
    /// Template, joints with lengths, handles with reach, pieces, looks, dangles, outfits.
    Body { character: String },
    /// Moves with kind, length, poses and beats (or one move).
    Moves {
        character: String,
        r#move: Option<String>,
    },
    /// Solves a pose and renders it, without writing a file:
    /// `mosim anim pose wren --set hand.r=72,38@chest foot.l=pin chest.turn=20`.
    Pose {
        character: String,
        /// Goals: `handle=x,y[@joint]`, `handle=pin|free`, `joint.turn|rotate|x|y=N`,
        /// `joint.scale=w,h`, `joint.shear=deg[,deg]`, `joint.look=fist|back`.
        #[arg(long, num_args = 1.., required = true)]
        set: Vec<String>,
        /// Start from a move's pose instead of the stance: `slash@9`.
        #[arg(long, value_name = "MOVE[@FRAME]")]
        from: Option<String>,
    },
    /// The free checks: body fit, reach, foot slide, loop seam, pop, lockstep, spacing, dangles,
    /// beats, length. One line each.
    Lint {
        character: String,
        r#move: Option<String>,
    },
    /// Timing numbers (keys/s, gap histogram, curve mix), optionally beside a reference move:
    /// `--vs ref:monster-3206/idle_01` (a decoded export or a demo id).
    Measure {
        character: String,
        r#move: String,
        #[arg(long, value_name = "ref:RIG/MOVE")]
        vs: Option<String>,
    },
    /// Library moves that fit a template (or all templates).
    Library {
        template: Option<String>,
        /// Print one library move's JSON.
        #[arg(long, value_name = "MOVE", requires = "template")]
        show: Option<String>,
    },
    /// Demo characters (`~/.mosim/demos/`): no ids prints the combined card list to search (one
    /// line per character: looks, body, kind, parts, moves); ids make one picture sheet of them
    /// in that order; `--add` also copies each into the project's characters.
    Demos {
        ids: Vec<String>,
        #[arg(long)]
        add: bool,
    },
    /// Another rig's bones as a tree (a demo's, say): how much each moves over its moves and how
    /// many pieces hang on it. `--keep a,b,… --to <new>` makes a new character on just those bones,
    /// scaled up, with that rig's moves trimmed to them, its pictures as placeholders in `parts/`
    /// and its rest pose in `pose.png` to paint the new character over.
    Bones {
        from: String,
        /// Bones to keep (roots always stay; a dropped bone's children hang on the nearest kept one above).
        #[arg(long, value_delimiter = ',', requires = "to")]
        keep: Vec<String>,
        /// The new character's id.
        #[arg(long, requires = "keep")]
        to: Option<String>,
    },
    /// Bakes the shipped rig the game plays (`<content>/characters/<id>.rig.json`). Use in game
    /// does this too.
    Bake { character: String },
    /// The guide to draw parts from: a canvas-sized PNG of where every piece sits (or the
    /// template's stance when there are no parts yet) and its key. `--outfit knight` adds where
    /// that outfit's parts go.
    Parts {
        character: String,
        #[arg(long)]
        outfit: Option<String>,
    },
    /// Registers `parts/<outfit>/*.png` as an outfit: `<piece>.png` redraws a piece,
    /// `<piece>--<look>.png` a look, `<piece>--tint.png` a tint mask, other names are new
    /// pieces. Prints what it did and the outfit's checks.
    Outfit {
        character: String,
        outfit: String,
        /// New piece on a joint: `--on plume=head`.
        #[arg(long, value_name = "PIECE=JOINT")]
        on: Vec<String>,
        /// Tint colour for a piece's mask (or `*`): `--tint body=#3355cc`.
        #[arg(long, value_name = "PIECE=#RRGGBB")]
        tint: Vec<String>,
        /// A dangle that comes with the outfit: `--dangle cape`.
        #[arg(long, value_name = "DANGLE")]
        dangle: Vec<String>,
    },
    /// Measures the style card (palette, outline) from the master painting and saves it as
    /// `style.json`; later sheets are checked against it.
    Style {
        character: String,
        /// Character-relative image (default `master.png`).
        #[arg(long)]
        image: Option<String>,
    },
    /// How far an image drifts from the style card (colour ΔE, outline width ratio).
    Drift {
        character: String,
        /// Character-relative or absolute image.
        image: String,
        /// Image px per master px, when drawn at another size.
        #[arg(long)]
        scale: Option<f64>,
    },
    /// Removes the flat background an image was drawn on (for models that return no alpha).
    Key {
        character: String,
        /// Character-relative or absolute image.
        image: String,
        /// Where to write (default `<image>-alpha.png`); never the image itself.
        #[arg(long)]
        out: Option<String>,
        /// Background colour (default: the corners').
        #[arg(long, value_name = "#RRGGBB")]
        color: Option<String>,
        /// Remove that colour everywhere, not only where it touches the border.
        #[arg(long)]
        all: bool,
    },
    /// The guide for one look sheet (`hands`, `forearms`, `faces`): every missing look of the
    /// family in one grid, each cell showing its piece faint where the look goes.
    Looks {
        character: String,
        family: String,
        /// Every look, not only the missing ones.
        #[arg(long)]
        all: bool,
        /// Only these looks: `--look fist --look grip`.
        #[arg(long)]
        look: Vec<String>,
    },
    /// Cuts a drawn look sheet back into `parts/<piece>--<look>.png` in place, registers the
    /// looks, and prints one check per cell.
    Cut {
        character: String,
        family: String,
        /// The drawn sheet (any size; same layout as the guide).
        sheet: std::path::PathBuf,
    },
    /// Long, thin pieces that should dangle (hair strands, sashes, panels), by shape.
    Dangles {
        character: String,
        /// Add them to the body.
        #[arg(long)]
        apply: bool,
    },
    /// Meshes a bendy piece over any chain or set of joints (a wing over 3+ joints, a cape over
    /// chest and shoulders), prints its vertex count and joints per vertex, and renders it bent:
    /// `mosim anim mesh crimson wing --bones wing.l,wing.l2,wing.l3`.
    Mesh {
        character: String,
        piece: String,
        /// The joints it bends with, comma-separated (two or more).
        #[arg(long, value_delimiter = ',')]
        bones: Vec<String>,
        /// Vertices across: 1 is the default, 2 twice as many (up to 4).
        #[arg(long)]
        density: Option<f64>,
    },
    /// Imports a video of the move (a phone recording, a clip from any tool) as the next take in
    /// `takes/<move>/`.
    Take {
        character: String,
        r#move: String,
        /// The video file.
        #[arg(long)]
        file: std::path::PathBuf,
    },
    /// Tracks a take into 2D keypoints (`<take>.keypoints.json`), in the research venv.
    Keypoints {
        video: std::path::PathBuf,
        /// `lightweight`, `balanced` or `performance`.
        #[arg(long, default_value = "balanced")]
        mode: String,
    },
    /// Blocks a move from a keypoint track: key poses at the extremes and around the strike.
    Track {
        character: String,
        keypoints: std::path::PathBuf,
        /// The move to write.
        #[arg(long = "as", value_name = "MOVE")]
        name: String,
        /// `action` (default), `loop` or `reaction`.
        #[arg(long)]
        kind: Option<String>,
        /// The subject faces the other way from the rig.
        #[arg(long)]
        mirror: bool,
        /// The video's right arm drives the rig's left.
        #[arg(long)]
        swap: bool,
        /// Snap the strike to 2–5 frames and hold the contact ≥ 2.
        #[arg(long)]
        snap: bool,
        #[arg(long)]
        poses: Option<u32>,
    },
    /// Writes one move per row of a skill table (base move, wind-up, strike, hold, hits, beats).
    Skills {
        character: String,
        table: std::path::PathBuf,
    },
    /// The character's scene (`scene.json`): its pieces back to front (joint, how each is made,
    /// where it sits) and the open comments.
    Scene { character: String },
    /// More masters beside the main one (another pose, angle or moment, drawn in the master's
    /// style) to animate from: `mosim anim master wren add side side.png --note "side view"`.
    Master {
        character: String,
        #[command(subcommand)]
        command: MasterCommand,
    },
    /// Checks the piece plan in `scene.json` and writes its guide (the master faint, each
    /// outline in its own colour) with one key line per piece.
    Plan { character: String },
    /// A tight crop of the master per piece for the art agent (`scene/crops/<piece>.png`, the crop saved
    /// on the piece); `make: "cut"` pieces are cut straight from the master and placed.
    Crops {
        character: String,
        /// Only these pieces: `--only arm_f,hand_f`.
        #[arg(long, value_delimiter = ',')]
        only: Vec<String>,
    },
    /// Places drawn pieces (`<piece>.png`, files or folders) back by their crops, then applies
    /// the scene to the rig (`parts/` and the body's pieces).
    Place {
        character: String,
        #[arg(required = true)]
        files: Vec<std::path::PathBuf>,
        /// Remove the flat background the pieces were drawn on.
        #[arg(long)]
        key: bool,
    },
    /// Stacks every piece and compares it with the master: a picture (red: not covered, blue:
    /// spill) and the pieces most outside the master first.
    Assemble { character: String },
    /// Turns a piece (and the pieces below its joint) around its joint and paints red what is
    /// missing behind it.
    Lift {
        character: String,
        piece: String,
        /// Degrees, clockwise.
        #[arg(long, default_value_t = 25.0, allow_hyphen_values = true)]
        angle: f64,
    },
    /// Adds a comment to the scene, or marks one done: `mosim anim comment wren c3 --done "made
    /// the jaw whole"`.
    Comment {
        character: String,
        /// The comment to mark done (with `--done`), or the text of a new one.
        text: String,
        /// Mark comment `<text>` done, saying what changed.
        #[arg(long, value_name = "WHAT CHANGED", num_args = 0..=1, default_missing_value = "")]
        done: Option<String>,
        /// The piece a new comment is about.
        #[arg(long)]
        piece: Option<String>,
    },
    /// The project's genre profile (action set and timing targets the lint reads): show it,
    /// `--list` the built-in ones, or `use` one.
    Profile {
        /// A built-in profile to copy into the project (`action-rpg`, `platformer`…).
        r#use: Option<String>,
        #[arg(long)]
        list: bool,
    },
    /// Handles moves pose besides the template's (a gun to aim, a tail tip); `--live` lets the
    /// game aim it while playing.
    Handle {
        character: String,
        #[command(subcommand)]
        command: crate::anim_controls::HandleCommand,
    },
    /// Joints that copy another (pupils follow an eye target, wheels turn together).
    Follow {
        character: String,
        #[command(subcommand)]
        command: crate::anim_controls::FollowCommand,
    },
    /// Named spots on joints the game reads (muzzle, fx).
    Point {
        character: String,
        #[command(subcommand)]
        command: crate::anim_controls::PointCommand,
    },
    /// Hit shapes traced from pieces, tested by the game per frame.
    Hitbox {
        character: String,
        #[command(subcommand)]
        command: crate::anim_controls::HitboxCommand,
    },
    /// Pieces shown only inside a shape (a window, a portal).
    Mask {
        character: String,
        #[command(subcommand)]
        command: crate::anim_controls::MaskCommand,
    },
    /// Lines joints are laid along (a tread, a snake, a vine).
    Path {
        character: String,
        #[command(subcommand)]
        command: crate::anim_controls::PathCommand,
    },
    /// Shape keys on a meshed piece (a cheek puff, a blink squash, a cape billow).
    Shape {
        character: String,
        piece: String,
        #[command(subcommand)]
        command: crate::anim_controls::ShapeCommand,
    },
    /// Follow-through as keys: each joint after a chain's base lags behind the one before like a
    /// damped spring (drags, overshoots, settles), written as the move's layer `lag:<base>` to see
    /// with `mosim show move:<char>/<move> --graph`, edit, mute or delete. Run again to redo it.
    /// A chain gets this or a dangle, not both (both add on top of the keys). Loops meet their start.
    Lag {
        character: String,
        r#move: String,
        /// Chains: a base joint (it and each only child after it) or joints `a,b,c`.
        #[arg(required = true)]
        chains: Vec<String>,
        /// Frames each joint arrives after the one before (default 3).
        #[arg(long)]
        delay: Option<f64>,
        /// How far past it swings before settling, 0..0.9 (default 0.3).
        #[arg(long)]
        overshoot: Option<f64>,
        /// Swing grows by this per joint toward the tip (default 1).
        #[arg(long)]
        grow: Option<f64>,
        /// Most one joint bends, degrees (default 40), so chains don't curl up.
        #[arg(long)]
        cap: Option<f64>,
    },
    /// How long one move blends into the next: `mix wren run idle 0.2` (`none` removes it).
    Mix {
        character: String,
        from: String,
        to: String,
        seconds: String,
    },
    /// Our numbers beside a reference rig's: joints, meshes, bones per vertex, handles, follows,
    /// paths, dangles, moves, and per move keys per second and joints moved.
    Target {
        character: String,
        #[arg(long, value_name = "RIG")]
        vs: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum MasterCommand {
    /// Copies a PNG to `masters/<name>.png` and lists it (same name: replaces it).
    Add {
        /// Lowercase `snake_case`: `side`, `slash_windup`.
        name: String,
        file: std::path::PathBuf,
        /// What it shows and what it is for.
        #[arg(long)]
        note: Option<String>,
    },
    /// Takes a master off the list (its picture stays).
    Remove { name: String },
}

#[allow(clippy::too_many_lines)] // one arm per subcommand
pub fn cmd_anim(args: &ProjectArgs, command: AnimCommand) -> Result<bool> {
    if let AnimCommand::Library { template, show } = &command {
        match (template, show) {
            (Some(t), Some(name)) => print!("{}", anim_text::library_move(t, name)?),
            _ => print!("{}", anim_text::library(template.as_deref())),
        }
        return Ok(true);
    }
    if let AnimCommand::Demos { ids, add: false } = &command {
        demos_cmd(args, ids)?;
        return Ok(true);
    }
    if let AnimCommand::Keypoints { video, mode } = &command {
        let (out, summary) = mosim_engine::video::keypoints(video, mode)?;
        if args.json {
            print_json(&json!({ "out": out, "summary": summary }))?;
        } else {
            println!(
                "{} · {} frames at {} fps · next: mosim anim track <id> {} --as <move>",
                out.display(),
                summary.get("frames").and_then(Value::as_u64).unwrap_or(0),
                summary.get("fps").and_then(Value::as_f64).unwrap_or(0.0),
                out.display()
            );
        }
        return Ok(true);
    }
    let project = open_project(args)?;
    match command {
        AnimCommand::New {
            character,
            template,
            name,
        } => {
            anim::create(&project, &character, &template, name.as_deref(), None)?;
            crate::task::made_for_request(&project, &format!("character:{character}"));
            println!(
                "created .mosim/characters/{character} ({template}) · next: mosim anim parts {character} (the stance guide for the master painting)"
            );
            Ok(true)
        }
        AnimCommand::Body { character } => {
            if args.json {
                print_json(&anim::state(&project, &character)?.body)?;
            } else {
                print!("{}", anim_text::body(&project, &character)?);
            }
            Ok(true)
        }
        AnimCommand::Moves { character, r#move } => {
            if args.json {
                let state = anim::state(&project, &character)?;
                print_json(&state.moves)?;
            } else {
                print!(
                    "{}",
                    anim_text::moves(&project, &character, r#move.as_deref())?
                );
            }
            Ok(true)
        }
        AnimCommand::Pose {
            character,
            set,
            from,
        } => {
            let goals = parse_goals(&set)?;
            let from = from.as_deref().map(parse_from).transpose()?;
            let r = anim_tool::pose(
                &project,
                &character,
                &goals,
                from.as_ref().map(|(m, f)| (m.as_str(), *f)),
            )?;
            if args.json {
                print_json(&json!({ "goals": goals, "render": r }))?;
                return Ok(true);
            }
            println!("goals: {goals}");
            print_rendered(&project, &r);
            Ok(true)
        }
        AnimCommand::Lint { character, r#move } => {
            let issues = anim_tool::lint(&project, &character, r#move.as_deref())?;
            if args.json {
                print_json(&issues)?;
                return Ok(issues.iter().all(|i| i.severity != "error"));
            }
            if issues.is_empty() {
                println!("ok: no findings");
            }
            for i in &issues {
                let place = i.r#move.as_deref().unwrap_or("body");
                println!("{place} {} {}: {}", i.severity, i.code, i.message);
            }
            Ok(issues.iter().all(|i| i.severity != "error"))
        }
        AnimCommand::Measure {
            character,
            r#move,
            vs,
        } => {
            let reference = vs.as_deref().map(str::parse::<ReferenceMove>).transpose()?;
            let out = anim_tool::measure(&project, &character, &r#move, reference.as_ref())?;
            if args.json {
                print_json(&out)?;
                return Ok(true);
            }
            if let Some(m) = out.get("move") {
                println!("{}", measure_line(m));
            }
            if let (Some(m), Some(r)) = (out.get("reference"), reference.as_ref()) {
                println!(
                    "ref:{}/{} {}",
                    r.rig,
                    r.r#move,
                    measure_line(m).split_once(' ').map_or("", |(_, rest)| rest)
                );
                println!("(study only: learn the numbers and structure, never copy keys)");
            }
            Ok(true)
        }
        AnimCommand::Bake { character } => {
            let b = anim_tool::bake(&project, &character)?;
            if args.json {
                print_json(&b)?;
                return Ok(b.failed.is_empty());
            }
            println!(
                "{} · {} · atlas {}×{} ({}) · {} moves",
                b.path,
                size(b.bytes),
                b.atlas[0],
                b.atlas[1],
                size(b.atlas_bytes),
                b.moves.len()
            );
            for f in &b.failed {
                println!("failed {}: {}", f.r#move, f.error);
            }
            Ok(b.failed.is_empty())
        }
        AnimCommand::Scene { character } => {
            if args.json {
                print_json(&mosim_engine::scene::read(&project, &character)?)?;
            } else {
                println!("{}", mosim_engine::scene::text(&project, &character)?);
            }
            Ok(true)
        }
        AnimCommand::Master { character, command } => {
            match command {
                MasterCommand::Add { name, file, note } => {
                    let rel = mosim_engine::scene::add_master(
                        &project,
                        &character,
                        &name,
                        &file,
                        note.as_deref(),
                    )?;
                    println!("{rel} added: it shows in the Scene tab's masters");
                }
                MasterCommand::Remove { name } => {
                    mosim_engine::scene::remove_master(&project, &character, &name)?;
                    println!("{name} removed (the picture stays)");
                }
            }
            Ok(true)
        }
        AnimCommand::Plan { character } => {
            let r = anim_tool::scene_plan(&project, &character)?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            let out = r["out"].as_str().unwrap_or("");
            let shown = project
                .relative(std::path::Path::new(out))
                .unwrap_or_else(|| out.to_owned());
            println!("{shown} · the plan over the master: look at it");
            print_lines(&r["key"], "  ");
            let issues = r["issues"].as_array().cloned().unwrap_or_default();
            print_lines(&r["issues"], "fix: ");
            Ok(issues.is_empty())
        }
        AnimCommand::Crops { character, only } => {
            let r = anim_tool::scene_crops(&project, &character, &only)?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            for c in r["crops"].as_array().into_iter().flatten() {
                println!(
                    "{} {}",
                    c["name"].as_str().unwrap_or("?"),
                    c["file"].as_str().unwrap_or("?")
                );
            }
            let cut = r["cut"].as_array().map_or(0, Vec::len);
            if cut > 0 {
                println!("cut from the master and placed: {cut}");
            }
            print_applied(&r["applied"]);
            print_lines(&r["issues"], "fix: ");
            Ok(r["issues"].as_array().is_none_or(Vec::is_empty))
        }
        AnimCommand::Place {
            character,
            files,
            key,
        } => {
            let files = expand_pngs(&files)?;
            let r = anim_tool::scene_place(&project, &character, &files, key)?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            for p in r["placed"].as_array().into_iter().flatten() {
                let note = p["note"]
                    .as_str()
                    .map(|n| format!(" · {n}"))
                    .unwrap_or_default();
                println!(
                    "{} → {}{note}",
                    p["name"].as_str().unwrap_or("?"),
                    p["image"].as_str().unwrap_or("?")
                );
            }
            print_applied(&r["applied"]);
            print_lines(&r["issues"], "fix: ");
            Ok(r["issues"].as_array().is_none_or(Vec::is_empty))
        }
        AnimCommand::Assemble { character } => {
            let r = anim_tool::scene_assemble(&project, &character)?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            let shown = project
                .relative(std::path::Path::new(&r.out))
                .unwrap_or_else(|| r.out.clone());
            println!(
                "{shown} · {:.1}% of the master not covered (red), {:.1}% of the stack outside it (blue)",
                r.holes * 100.0,
                r.spill * 100.0
            );
            for p in r
                .pieces
                .iter()
                .filter(|p| p.outside > 0.0 || p.colour > 0.0)
                .take(15)
            {
                println!(
                    "  {} {:.0}% outside · colour off by {:.0}",
                    p.name,
                    p.outside * 100.0,
                    p.colour
                );
            }
            Ok(true)
        }
        AnimCommand::Lift {
            character,
            piece,
            angle,
        } => {
            let r = anim_tool::scene_lift(&project, &character, &piece, angle)?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            let shown = project
                .relative(std::path::Path::new(&r.out))
                .unwrap_or_else(|| r.out.clone());
            let at = r.r#box.map_or_else(String::new, |b| {
                format!(" at {:.0},{:.0} {:.0}×{:.0}", b[0], b[1], b[2], b[3])
            });
            println!(
                "{shown} · turned {} by {angle}° around {:.0},{:.0} · {} px show nothing behind (red){at}",
                r.moved.join(", "),
                r.pivot[0],
                r.pivot[1],
                r.holes
            );
            if let Some(note) = &r.note {
                println!("note: {note}");
            }
            Ok(true)
        }
        AnimCommand::Comment {
            character,
            text,
            done,
            piece,
        } => {
            if let Some(reply) = done {
                mosim_engine::scene::resolve(
                    &project,
                    &character,
                    &text,
                    Some(reply.as_str()).filter(|r| !r.is_empty()),
                )?;
                println!("{text} done");
            } else {
                let id = mosim_engine::scene::comment(
                    &project,
                    &character,
                    &text,
                    piece.as_deref(),
                    None,
                    "agent",
                )?;
                println!("{id} added");
            }
            Ok(true)
        }
        AnimCommand::Parts { character, outfit } => {
            let r = anim_tool::parts_guide(&project, &character, outfit.as_deref())?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            let rel = std::path::Path::new(&r.out);
            let shown = project.relative(rel).unwrap_or_else(|| r.out.clone());
            println!("{shown} ({}×{}) · the guide: look at it", r.width, r.height);
            for c in &r.cells {
                println!("  {c}");
            }
            Ok(true)
        }
        AnimCommand::Outfit {
            character,
            outfit,
            on,
            tint,
            dangle,
        } => {
            let options = anim_tool::OutfitOptions {
                on: on.iter().map(|s| pair(s)).collect::<Result<_>>()?,
                tints: tint.iter().map(|s| pair(s)).collect::<Result<_>>()?,
                dangles: dangle,
            };
            let r = anim_tool::outfit(&project, &character, &outfit, &options)?;
            if args.json {
                print_json(&json!({
                    "notes": r.notes,
                    "issues": r.issues.iter().map(|i| json!({
                        "code": i.code, "target": i.target, "message": i.message,
                    })).collect::<Vec<_>>(),
                }))?;
                return Ok(true);
            }
            for n in &r.notes {
                println!("{n}");
            }
            if r.issues.is_empty() {
                println!("ok: {outfit} fits the body and the moves");
            }
            for i in &r.issues {
                println!("warning {}: {}", i.code, i.message);
            }
            Ok(true)
        }
        AnimCommand::Bones { from, keep, to } => {
            bones_cmd(args, &project, &from, &keep, to.as_deref())?;
            Ok(true)
        }
        AnimCommand::Demos { ids, add: true } => {
            if ids.is_empty() {
                bail!("--add needs demo ids");
            }
            let mut added = Vec::new();
            for id in &ids {
                let entry = mosim_engine::demos::add(&project, id)?;
                added.push(entry.id);
            }
            demos_cmd(args, &ids)?;
            if args.json {
                print_json(&json!({ "added": added }))?;
            } else {
                for (demo, id) in ids.iter().zip(&added) {
                    println!(
                        "added {demo} as .mosim/characters/{id}/ (study only: never in the game)"
                    );
                }
            }
            Ok(true)
        }
        AnimCommand::Library { .. } | AnimCommand::Demos { .. } | AnimCommand::Keypoints { .. } => {
            unreachable!("handled above")
        }
        other => pipeline(args, &project, other),
    }
}

/// The character pipeline commands (doc 20).
#[allow(clippy::too_many_lines)] // one arm per subcommand
fn pipeline(
    args: &ProjectArgs,
    project: &mosim_project::Project,
    command: AnimCommand,
) -> Result<bool> {
    let shown = |p: &str| {
        project
            .relative(std::path::Path::new(p))
            .unwrap_or_else(|| p.to_owned())
    };
    match command {
        AnimCommand::Style { character, image } => {
            let card = anim_tool::style(project, &character, image.as_deref())?;
            if args.json {
                print_json(&card)?;
                return Ok(true);
            }
            let swatches: Vec<String> = card["palette"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|s| {
                    format!(
                        "{} {:.0}%",
                        s["hex"].as_str().unwrap_or("?"),
                        s["share"].as_f64().unwrap_or(0.0) * 100.0
                    )
                })
                .collect();
            println!("style.json · palette {}", swatches.join(" · "));
            println!(
                "outline {} px {}",
                card["outline"].as_f64().unwrap_or(0.0),
                card["outlineColor"].as_str().unwrap_or("(none)")
            );
            Ok(true)
        }
        AnimCommand::Drift {
            character,
            image,
            scale,
        } => {
            let d = anim_tool::drift(project, &character, &image, scale)?;
            if args.json {
                print_json(&d)?;
                return Ok(true);
            }
            let ok = d["ok"].as_bool().unwrap_or(false);
            let stray: Vec<&str> = d["stray"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|s| s["hex"].as_str())
                .collect();
            println!(
                "{} colour ΔE {} (≤ 12) · outline ×{} (0.6–1.6){}",
                if ok { "ok" } else { "drifts:" },
                d["palette"],
                d["outline"],
                if stray.is_empty() {
                    String::new()
                } else {
                    format!(" · off-palette {}", stray.join(" "))
                }
            );
            Ok(ok)
        }
        AnimCommand::Key {
            character,
            image,
            out,
            color,
            all,
        } => {
            let out = out.unwrap_or_else(|| {
                let stem = image.strip_suffix(".png").unwrap_or(&image);
                format!("{stem}-alpha.png")
            });
            if out == image {
                bail!(
                    "--out is the image itself: write somewhere else (results are never overwritten)"
                );
            }
            let r = anim_tool::key_out(project, &character, &image, &out, color.as_deref(), all)?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            println!(
                "{} · removed {} ({:.0}% of the image)",
                shown(r["out"].as_str().unwrap_or("")),
                r["key"].as_str().unwrap_or("?"),
                r["removed"].as_f64().unwrap_or(0.0) * 100.0
            );
            Ok(true)
        }
        AnimCommand::Looks {
            character,
            family,
            all,
            look,
        } => {
            let r = anim_tool::looks_guide(project, &character, &family, all, &look)?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            let Some(out) = r["out"].as_str() else {
                println!("ok: every {family} look is drawn (--all to redraw them)");
                return Ok(true);
            };
            let size = &r["size"];
            println!(
                "{} ({}×{}) · the guide: look at it",
                shown(out),
                size[0],
                size[1]
            );
            if let Some(about) = r["about"].as_str().filter(|a| !a.is_empty()) {
                println!("{about}");
            }
            for c in r["cells"].as_array().into_iter().flatten() {
                println!("  {}", c.as_str().unwrap_or(""));
            }
            println!(
                "draw every cell in one image at {}×{}: each look over its faint piece, same place and size,                  in the style of master.png, on one flat colour not in the palette (or transparent);                  then: mosim anim cut {character} {family} <sheet.png>",
                size[0], size[1]
            );
            Ok(true)
        }
        AnimCommand::Cut {
            character,
            family,
            sheet,
        } => {
            let r = anim_tool::cut(project, &character, &sheet, &family)?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            let checks = r["checks"].as_array().cloned().unwrap_or_default();
            let bad = checks.iter().filter(|c| c["ok"] != json!(true)).count();
            for c in &checks {
                println!(
                    "{} {}: {}",
                    c["file"].as_str().unwrap_or("?"),
                    if c["ok"] == json!(true) {
                        "ok"
                    } else if c["problems"] == json!(["style"]) {
                        "ok (style drifts)"
                    } else {
                        "redraw"
                    },
                    c["message"].as_str().unwrap_or("")
                );
            }
            println!(
                "{} looks registered · {bad} to redraw (only the cells that failed; say only what changes)",
                r["files"].as_array().map_or(0, Vec::len)
            );
            Ok(bad == 0)
        }
        AnimCommand::Mesh {
            character,
            piece,
            bones,
            density,
        } => {
            let bones = (!bones.is_empty()).then_some(bones);
            let r = anim_tool::mesh(project, &character, &piece, bones.as_deref(), density)?;
            // Bent at the test pose: every joint after the first turned 25°.
            let chain: Vec<String> = r["bones"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|b| b.as_str().map(str::to_owned))
                .collect();
            let set: Vec<String> = chain
                .iter()
                .skip(1)
                .map(|b| format!("{b}.turn=25"))
                .collect();
            let render = if set.is_empty() {
                None
            } else {
                Some(anim_tool::pose(
                    project,
                    &character,
                    &parse_goals(&set)?,
                    None,
                )?)
            };
            if args.json {
                print_json(&json!({ "mesh": r, "render": render }))?;
                return Ok(true);
            }
            println!(
                "{piece}: {} vertices, {} triangles over {} · joints per vertex: up to {}, mean {}{}",
                r["vertices"],
                r["triangles"],
                chain.join(", "),
                r["maxPerVertex"],
                r["meanPerVertex"],
                if r["painted"] == json!(true) {
                    " (painted by hand: kept)"
                } else {
                    ""
                }
            );
            for p in r["pulls"].as_array().into_iter().flatten() {
                println!("  {} pulls {} vertices", p[0].as_str().unwrap_or(""), p[1]);
            }
            if let Some(render) = &render {
                println!("bent: {}", set.join(" "));
                print_rendered(project, render);
            }
            Ok(true)
        }
        AnimCommand::Dangles { character, apply } => {
            let r = anim_tool::dangles(project, &character, apply)?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            let list = r["suggestions"].as_array().cloned().unwrap_or_default();
            if list.is_empty() {
                println!("ok: no long, thin pieces left without a dangle");
            }
            for s in &list {
                println!("{}", s["why"].as_str().unwrap_or(""));
            }
            let skipped = r["skipped"].as_array().cloned().unwrap_or_default();
            if !skipped.is_empty() {
                println!("looked at and left out:");
            }
            for s in &skipped {
                println!("  {}", s["why"].as_str().unwrap_or(""));
            }
            if !list.is_empty() {
                println!(
                    "{}",
                    if apply {
                        "added: look at mosim show move:<id>/<move> --sheet"
                    } else {
                        "--apply adds them"
                    }
                );
            }
            Ok(true)
        }
        AnimCommand::Take {
            character,
            r#move,
            file,
        } => {
            let saved = mosim_engine::video::import(project, &character, &r#move, &file)?;
            if args.json {
                print_json(&saved)?;
                return Ok(true);
            }
            let s = shown(&saved.to_string_lossy());
            println!("{s} · next: mosim anim keypoints {s}");
            Ok(true)
        }
        AnimCommand::Track {
            character,
            keypoints,
            name,
            kind,
            mirror,
            swap,
            snap,
            poses,
        } => {
            let options = anim_tool::TrackOptions {
                kind,
                mirror,
                swap,
                snap,
                max_poses: poses,
            };
            let r = anim_tool::track(project, &character, &keypoints, &name, &options)?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            for k in r["keys"].as_array().into_iter().flatten() {
                println!(
                    "  {} {}: {}",
                    k["frame"],
                    k["role"].as_str().unwrap_or("?"),
                    k["why"].as_str().unwrap_or("")
                );
            }
            for n in r["notes"].as_array().into_iter().flatten() {
                println!("  note: {}", n.as_str().unwrap_or(""));
            }
            println!(
                "wrote moves/{name}.move.json · next: mosim show move:{character}/{name}, then polish"
            );
            Ok(true)
        }
        AnimCommand::Skills { character, table } => {
            let r = anim_tool::skills(project, &character, &table)?;
            if args.json {
                print_json(&r)?;
                return Ok(true);
            }
            let written: Vec<&str> = r["written"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            println!("wrote {} moves: {}", written.len(), written.join(", "));
            for s in r["skipped"].as_array().into_iter().flatten() {
                println!("skipped {}", s.as_str().unwrap_or(""));
            }
            Ok(true)
        }
        AnimCommand::Handle { character, command } => {
            crate::anim_controls::handle(project, &character, command)
        }
        AnimCommand::Follow { character, command } => {
            crate::anim_controls::follow(project, &character, command)
        }
        AnimCommand::Point { character, command } => {
            crate::anim_controls::point(project, &character, command)
        }
        AnimCommand::Hitbox { character, command } => {
            crate::anim_controls::hitbox(project, &character, command)
        }
        AnimCommand::Mask { character, command } => {
            crate::anim_controls::mask(project, &character, command)
        }
        AnimCommand::Path { character, command } => {
            crate::anim_controls::path(project, &character, command)
        }
        AnimCommand::Shape {
            character,
            piece,
            command,
        } => crate::anim_controls::shape(project, &character, &piece, command),
        AnimCommand::Lag {
            character,
            r#move,
            chains,
            delay,
            overshoot,
            grow,
            cap,
        } => {
            let spec = mosim_engine::anim_build::LagSpec {
                chains,
                delay,
                overshoot,
                grow,
                cap,
            };
            for line in mosim_engine::anim_build::lag(project, &character, &r#move, &spec)? {
                println!("{line}");
            }
            Ok(true)
        }
        AnimCommand::Mix {
            character,
            from,
            to,
            seconds,
        } => crate::anim_controls::mix(project, &character, &from, &to, &seconds),
        AnimCommand::Target { character, vs } => {
            crate::anim_controls::target(project, &character, &vs, args.json)
        }
        AnimCommand::Profile { r#use, list } => {
            if list {
                for p in anim::profiles() {
                    println!(
                        "{} · {}: {}",
                        p["id"].as_str().unwrap_or("?"),
                        p["name"].as_str().unwrap_or("?"),
                        p["about"].as_str().unwrap_or("")
                    );
                }
                return Ok(true);
            }
            let profile = match r#use {
                Some(id) => Some(anim::use_profile(project, &id)?),
                None => anim::project_profile(project),
            };
            let Some(p) = profile else {
                println!(
                    "no profile yet: mosim anim profile <id> (see --list), or let Intake fill one from a reference game"
                );
                return Ok(true);
            };
            if args.json {
                print_json(&p)?;
                return Ok(true);
            }
            println!(
                "{} · template {} · facings {}",
                p["name"].as_str().unwrap_or("?"),
                p["template"].as_str().unwrap_or("?"),
                p["facings"].as_str().unwrap_or("?")
            );
            for a in p["actions"].as_array().into_iter().flatten() {
                println!(
                    "  {} {}{}{}",
                    a["name"].as_str().unwrap_or("?"),
                    a["kind"].as_str().unwrap_or(""),
                    a["length"]
                        .as_array()
                        .map(|r| format!(" {}–{} f", r[0], r[1]))
                        .unwrap_or_default(),
                    if a["optional"] == json!(true) {
                        " (optional)"
                    } else {
                        ""
                    }
                );
            }
            println!("  targets {}", p["targets"]);
            Ok(true)
        }
        _ => unreachable!("handled in cmd_anim"),
    }
}

/// `name=value` → (name, value).
fn pair(s: &str) -> Result<(String, String)> {
    let (k, v) = s
        .split_once('=')
        .with_context(|| format!("{s:?}: write name=value"))?;
    if k.is_empty() || v.is_empty() {
        bail!("{s:?}: write name=value");
    }
    Ok((k.trim().to_owned(), v.trim().to_owned()))
}

fn print_rendered(project: &mosim_project::Project, r: &anim_tool::Rendered) {
    let rel = std::path::Path::new(&r.out);
    let shown = project.relative(rel).unwrap_or_else(|| r.out.clone());
    println!(
        "{shown} ({}×{}) · look at it before you change more",
        r.width, r.height
    );
    for (i, c) in r.cells.iter().enumerate() {
        println!("  {}. {c}", i + 1);
    }
    for n in &r.notes {
        println!("  note: {n}");
    }
}

fn size(bytes: u64) -> String {
    #[allow(clippy::cast_precision_loss)]
    let b = bytes as f64;
    if b >= 1024.0 * 1024.0 {
        format!("{:.1} MB", b / 1024.0 / 1024.0)
    } else {
        format!("{:.0} KB", (b / 1024.0).ceil())
    }
}

fn measure_line(m: &Value) -> String {
    let f = |k: &str| m.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    let gaps: Vec<String> = m
        .get("gaps")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .map(|v| v.as_f64().unwrap_or(0.0).to_string())
                .collect()
        })
        .unwrap_or_default();
    let curve = |k: &str| {
        m.pointer(&format!("/curves/{k}"))
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            * 100.0
    };
    format!(
        "{} · {:.2} s · {} joints · {:.1} keys/s · median gap {} f · gaps [1|2|3-5|6-10|11-20|21+] {} · linear {:.0}% stepped {:.0}% eased {:.0}%",
        m.get("name").and_then(Value::as_str).unwrap_or("?"),
        f("length"),
        f("jointsMoved"),
        f("keysPerSecond"),
        f("medianGap"),
        gaps.join("|"),
        curve("linear"),
        curve("stepped"),
        curve("bezier"),
    )
}

fn parse_from(s: &str) -> Result<(String, Option<u32>)> {
    match s.split_once('@') {
        Some((m, f)) => Ok((
            m.to_owned(),
            Some(
                f.parse()
                    .with_context(|| format!("{s:?}: write move@frame"))?,
            ),
        )),
        None => Ok((s.to_owned(), None)),
    }
}

fn numbers(s: &str) -> Result<Vec<f64>> {
    s.split(',')
        .map(|v| {
            v.trim()
                .parse::<f64>()
                .with_context(|| format!("{v:?} is not a number"))
        })
        .collect()
}

/// `hand.r=72,38@chest`, `foot.l=pin`, `chest.turn=20`, `hip.scale=1.2,0.8`, `hand.r.look=fist`.
fn parse_goals(set: &[String]) -> Result<Value> {
    const FIELDS: [&str; 8] = ["turn", "rotate", "x", "y", "scale", "shear", "look", "pin"];
    let mut goals: Map<String, Value> = Map::new();
    for item in set {
        let Some((key, value)) = item.split_once('=') else {
            bail!("{item:?}: write name=value (hand.r=72,38@chest, foot.l=pin, chest.turn=20)");
        };
        let (name, field) = match key.rsplit_once('.') {
            Some((n, f)) if FIELDS.contains(&f) => (n, Some(f)),
            _ => (key, None),
        };
        let goal = goals
            .entry(name.to_owned())
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .context("goal")?;
        match field {
            None => match value {
                "pin" => {
                    goal.insert("pin".into(), json!(true));
                }
                "free" => {
                    goal.insert("pin".into(), json!(false));
                }
                _ => {
                    let (xy, space) = match value.split_once('@') {
                        Some((xy, sp)) => (xy, Some(sp)),
                        None => (value, None),
                    };
                    let v = numbers(xy)?;
                    let [x, y] = v[..] else {
                        bail!("{item:?}: a position is x,y");
                    };
                    goal.insert("to".into(), json!([x, y]));
                    if let Some(sp) = space {
                        goal.insert("in".into(), json!(sp));
                    }
                }
            },
            Some("look") => {
                goal.insert("look".into(), json!(value));
            }
            Some("pin") => {
                goal.insert("pin".into(), json!(matches!(value, "true" | "1" | "yes")));
            }
            Some("scale") => {
                let v = numbers(value)?;
                let [w, h] = v[..] else {
                    bail!("{item:?}: scale is w,h");
                };
                goal.insert("scale".into(), json!([w, h]));
            }
            Some("shear") => {
                let v = numbers(value)?;
                match v[..] {
                    [x] => goal.insert("shear".into(), json!(x)),
                    [x, y] => goal.insert("shear".into(), json!([x, y])),
                    _ => bail!("{item:?}: shear is degrees, or x,y"),
                };
            }
            Some(f) => {
                let v: f64 = value
                    .parse()
                    .with_context(|| format!("{item:?}: {f} is a number"))?;
                goal.insert(f.into(), json!(v));
            }
        }
    }
    Ok(Value::Object(goals))
}

fn print_lines(v: &Value, prefix: &str) {
    for line in v.as_array().into_iter().flatten() {
        println!("{prefix}{}", line.as_str().unwrap_or(""));
    }
}

/// What applying the scene to the rig did, in one or two lines.
fn print_applied(v: &Value) {
    if v.is_null() {
        return;
    }
    let n = |k: &str| v[k].as_array().map_or(0, Vec::len);
    println!(
        "rig: {} parts written, {} removed",
        n("written"),
        n("removed")
    );
    print_lines(&v["skipped"], "not in the rig: ");
}

/// PNG files, with folders expanded to the PNGs in them.
fn expand_pngs(paths: &[std::path::PathBuf]) -> Result<Vec<std::path::PathBuf>> {
    let mut out = Vec::new();
    for p in paths {
        if p.is_dir() {
            let mut found: Vec<_> = std::fs::read_dir(p)?
                .flatten()
                .map(|e| e.path())
                .filter(|f| {
                    f.extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|e| e.eq_ignore_ascii_case("png"))
                })
                .collect();
            found.sort();
            out.extend(found);
        } else if p.is_file() {
            out.push(p.clone());
        } else {
            anyhow::bail!("no file {}", p.display());
        }
    }
    Ok(out)
}

/// `mosim anim bones <from> [--keep … --to <new>]`: the bone tree, or a new character on some of it.
fn bones_cmd(
    args: &ProjectArgs,
    project: &mosim_project::Project,
    from: &str,
    keep: &[String],
    to: Option<&str>,
) -> Result<()> {
    use mosim_engine::anim_bones;
    if let Some(to) = to {
        let t = anim_bones::take(project, from, keep, to)?;
        crate::task::made_for_request(project, &format!("character:{to}"));
        if args.json {
            return print_json(&t);
        }
        println!(
            "made .mosim/characters/{to}: {} of {from}'s {} bones, its {} pieces and {} moves, {}x larger ({}x{} canvas)",
            t.bones, t.of, t.pieces, t.moves, t.scale, t.canvas[0], t.canvas[1]
        );
        println!(
            "pose.png is {from}'s rest pose at this size: paint {to} over it so each part lands on its bone"
        );
        println!(
            "parts/ holds {from}'s pictures until {to}'s own replace them (same names; meshes and weights stay)"
        );
        if !t.dropped.is_empty() {
            println!("left out: {}", t.dropped.join(", "));
        }
        println!(
            "next: mosim rig film {to} <move> (plays on {from}'s pictures until yours are in)"
        );
        return Ok(());
    }
    let (list, moves) = anim_bones::bones(project, from)?;
    if args.json {
        return print_json(&json!({ "moves": moves, "bones": list }));
    }
    println!(
        "{from}: {} bones, moved over its {moves} moves. Indent = parent. Per bone: pieces on it, the most it turns, moves and stretches",
        list.len()
    );
    for b in &list {
        let mut facts = Vec::new();
        if b.pieces > 0 {
            facts.push(format!("{} pieces", b.pieces));
        }
        if b.turn >= 0.5 {
            facts.push(format!("turns {:.0}°", b.turn));
        }
        if b.travel >= 0.5 {
            facts.push(format!("moves {:.0} px", b.travel));
        }
        if b.stretch >= 0.01 {
            facts.push(format!("stretches {:.0}%", b.stretch * 100.0));
        }
        let facts = if facts.is_empty() {
            "still".to_owned()
        } else {
            facts.join(", ")
        };
        println!("{}{} · {facts}", "  ".repeat(b.depth), b.name);
    }
    println!(
        "next: mosim anim bones {from} --keep <bones> --to <new id> (the ones that move the body; pieces and moves of the rest go to the nearest kept bone above)"
    );
    Ok(())
}

/// `mosim anim demos [ids]`: the card list's path, or a picture sheet of the ids.
fn demos_cmd(args: &ProjectArgs, ids: &[String]) -> Result<()> {
    use mosim_engine::demo_cards;
    let list = demo_cards::catalog()?;
    if ids.is_empty() {
        if args.json {
            return print_json(&json!({
                "list": list.path, "cards": list.cards, "without_card": list.missing,
            }));
        }
        println!(
            "{} · {} characters, one per line{}",
            list.path.display(),
            list.cards,
            if list.missing > 0 {
                format!(" ({} without a card)", list.missing)
            } else {
                String::new()
            }
        );
        println!(
            "JSON lines: id, game, looks, body, kind, parts, moves (plain word → real names), picture"
        );
        println!(
            "search it with your own text search; next: mosim anim demos <id> <id>… to see them"
        );
        return Ok(());
    }
    let text = std::fs::read_to_string(&list.path).unwrap_or_default();
    let (sheet, missing) = demo_cards::sheet(ids)?;
    if args.json {
        return print_json(&json!({ "sheet": sheet, "no_picture": missing }));
    }
    println!("{} (left to right, then down)", sheet.display());
    let looks: std::collections::HashMap<String, String> = text
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|v| ids.iter().any(|id| v["id"] == id.as_str()))
        .filter_map(|v| {
            Some((
                v["id"].as_str()?.to_owned(),
                v["looks"].as_str()?.to_owned(),
            ))
        })
        .collect();
    for (n, id) in ids.iter().enumerate() {
        let looks = looks.get(id).map_or("", String::as_str);
        let gone = if mosim_engine::demos::dir(id).is_none() {
            " (not found)"
        } else if missing.contains(id) {
            " (no picture)"
        } else {
            ""
        };
        println!("{}. {id}{gone} {looks}", n + 1);
    }
    Ok(())
}
