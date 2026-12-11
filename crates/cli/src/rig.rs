//! `mosim rig …` (doc 27): the rig kit. Image tools that turn one painting into pieces, joints and
//! moves: cut along the art's lines, ask the art agent for parts drawn whole and put them back, stack them,
//! build the rig, film a move at 1:1 and look at close-ups that follow each part. The kit runs in
//! the research venv; its work lives in the character's `rig/` folder.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use anyhow::{Result, bail};
use clap::Subcommand;
use mosim_engine::anim_tool;
use mosim_engine::rig::kit;
use serde_json::{Value, json};

use crate::agent::{ProjectArgs, open_project, print_json};

#[derive(Debug, Subcommand)]
pub enum RigCommand {
    /// Numbered regions of the master, split along its own outlines (`rig/regions.png`): a plan
    /// can name a piece by region numbers. Best on clean cel lines; loose pencil lines leak.
    Regions { character: String },
    /// Cuts the plan's pieces from the master along its lines (watershed from their `regions`,
    /// `strokes` and `seeds`) and makes the cut ones whole (`rig/layers/`), with their hidden parts
    /// continued in their own colours. Look at `rig/cut/overlay.png`.
    Cut {
        character: String,
        /// Only these pieces' layers (the cut itself always covers every piece).
        pieces: Vec<String>,
    },
    /// Finds the spikes of a cut piece (mane points, crest spikes, strands) and prints a stroke per
    /// spike for the plan. `piece+piece` joins pieces.
    Spikes {
        character: String,
        piece: String,
        /// Shortest spike, px.
        #[arg(long, default_value_t = 40.0)]
        min: f64,
    },
    /// Puts drawings back where their piece sits in the master (`rig/drawn/`): by shape for a
    /// piece drawn in any framing, by a shift for a whole-frame edit (`base`). Files are named after the piece.
    Fit {
        character: String,
        /// Drawings, or folders of them.
        files: Vec<PathBuf>,
        /// The piece a single file is for, when its name isn't the piece's.
        #[arg(long = "as")]
        as_piece: Option<String>,
    },
    /// Stacks every piece (drawn, else cut) into the character: colour match, layer order (from
    /// the plan or found from the master), wrapping parts split, tucked roots carried under
    /// (`rig/stack/`, `rest.png`, `diff.png`).
    Compose { character: String },
    /// Joints, weighted meshes and wave moves from the plan, written as the character's body,
    /// parts, scene and moves (moves the plan doesn't make stay). The newest pictures win: the
    /// scene as it is now (and it stays), unless `cut`/`compose` made pieces after it (then the
    /// scene is made again from those). `rig/spine/xray.png` shows the joints.
    Build { character: String },
    /// Every frame of a move at 1:1 with Mosim's renderer (`rig/film/<move>/`), plus an mp4 and a
    /// small gif when ffmpeg is installed.
    Film { character: String, r#move: String },
    /// 1:1 close-ups of a filmed move that follow each part: rest | frame a | frame b
    /// (`rig/audit/<move>-*.png`). Look at every one.
    Audit {
        character: String,
        r#move: String,
        /// Frames to compare: `30,90` (default: a quarter and three quarters in).
        #[arg(long)]
        frames: Option<String>,
        /// A close-up box (repeat): `jaw=400,300,600,500`.
        #[arg(long = "box")]
        boxes: Vec<String>,
    },
    /// What moves in a reference move, per piece group (turn, move, scale) and how densely it is
    /// keyed: a demo id (`monster-3704`) or a Spine `rig.json[.gz]`. No move: lists its moves.
    Inventory { rig: String, r#move: Option<String> },
    /// How close whole-character drawings are to the master where they should match (colour,
    /// tint, outline offset), to pick between tries.
    Compare {
        character: String,
        images: Vec<PathBuf>,
        /// Only these pieces' areas: `head,chest`.
        #[arg(long)]
        on: Option<String>,
    },
}

fn abs(p: &Path) -> String {
    std::fs::canonicalize(p)
        .unwrap_or_else(|_| p.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

fn say(args: &ProjectArgs, text: &str, extra: Value) -> Result<()> {
    if args.json {
        let mut v = json!({ "output": text });
        if let (Some(o), Value::Object(e)) = (v.as_object_mut(), extra) {
            o.extend(e);
        }
        print_json(&v)
    } else {
        print!("{text}");
        Ok(())
    }
}

/// Builds the rig from the plan, then turns it into the character's files.
fn build(args: &ProjectArgs, project: &mosim_project::Project, character: &str) -> Result<()> {
    let dir = kit::character_dir(project, character)?;
    // The newest pictures win: the scene as it is now, unless the kit's pieces were made after it.
    let rig = dir.join("rig");
    let kit_pieces = [rig.join("stack").join("order.json"), rig.join("layers")]
        .iter()
        .filter_map(|p| newest(p))
        .max();
    let from_scene =
        newest(&dir.join("scene.json")).is_some_and(|s| kit_pieces.is_none_or(|k| s > k));
    let scene = if from_scene {
        anim_tool::scene_layers(project, character, &rig.join("from-scene"))?
    } else {
        let _ = std::fs::remove_dir_all(rig.join("from-scene"));
        Vec::new()
    };
    let mut out = String::new();
    if !scene.is_empty() {
        writeln!(
            out,
            "pictures: the scene's {} pieces, as they are now",
            scene.len()
        )?;
    } else if dir.join("scene.json").is_file() {
        writeln!(
            out,
            "pictures: the kit's pieces (newer than the scene, which is made again)"
        )?;
    }
    out += &kit::run(&dir, "build", &[])?;
    let made = anim_tool::import_rig(project, character, !scene.is_empty())?;
    for line in plan_feet(project, character, &dir)? {
        writeln!(out, "{line}")?;
    }
    if !scene.is_empty() {
        let applied = anim_tool::scene_rebuilt(project, character)?;
        for s in &applied.skipped {
            writeln!(out, "  scene piece not in the body: {s}")?;
        }
    }
    let card = dir.join("character.json");
    if !card.is_file() {
        let v = json!({ "id": character, "name": character, "dim": "rig", "source": "body.json" });
        std::fs::write(&card, serde_json::to_string_pretty(&v)? + "\n")?;
    }
    let moves: Vec<&str> = made["moves"]
        .as_array()
        .map(|m| m.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let moves = if moves.is_empty() {
        "none".to_owned()
    } else {
        moves.join(", ")
    };
    writeln!(
        out,
        "wrote body.json ({} joints, {} pieces), parts/, scene.json and moves: {moves}",
        made["joints"], made["pieces"]
    )?;
    for n in made["notes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        writeln!(out, "  {n}")?;
    }
    writeln!(
        out,
        "next: mosim anim lint {character}, then mosim rig film {character} <move>"
    )?;
    say(args, &out, json!({ "import": made }))
}

/// When a file, or the newest file in a folder, last changed.
fn newest(path: &Path) -> Option<std::time::SystemTime> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_dir() {
        return meta.modified().ok();
    }
    std::fs::read_dir(path)
        .ok()?
        .filter_map(|e| e.ok()?.metadata().ok()?.modified().ok())
        .max()
}

/// Each plan leg (`{"name": "flt", "ik": ["fla", "flb"]}`) becomes a handle on its foot (the joint under
/// `flb` that keeps its own turn, else `flb`'s first child). Not pinned: keyed legs play as keyed, and a
/// pose that wants the foot planted says `"pin": true`.
fn plan_feet(project: &mosim_project::Project, character: &str, dir: &Path) -> Result<Vec<String>> {
    let Ok(text) = std::fs::read_to_string(dir.join("rig").join("plan.json")) else {
        return Ok(Vec::new());
    };
    let plan: Value = serde_json::from_str(&text)?;
    let joints: Vec<&Value> = plan["joints"].as_array().into_iter().flatten().collect();
    let name = |j: &Value| j["name"].as_str().map(str::to_owned);
    let mut out = Vec::new();
    for j in &joints {
        let (Some(handle), Some([thigh, shin])) = (
            name(j),
            j["ik"]
                .as_array()
                .and_then(|a| <&[Value; 2]>::try_from(a.as_slice()).ok()),
        ) else {
            continue;
        };
        let (Some(thigh), Some(shin)) = (thigh.as_str(), shin.as_str()) else {
            continue;
        };
        let kids: Vec<&&Value> = joints
            .iter()
            .filter(|k| k["parent"].as_str() == Some(shin))
            .collect();
        let foot = kids
            .iter()
            .find(|k| k.get("inherit").is_some())
            .or_else(|| kids.first())
            .and_then(|k| name(k));
        let Some(foot) = foot else {
            out.push(format!(
                "  leg {handle}: no foot joint under {shin}, so no handle"
            ));
            continue;
        };
        let spec = mosim_engine::anim_build::HandleSpec {
            joint: foot.clone(),
            chain: vec![thigh.to_owned(), shin.to_owned()],
            ..Default::default()
        };
        mosim_engine::anim_build::add_handle(project, character, &handle, &spec)?;
        out.push(format!(
            "  foot handle {handle} on {foot} (bends {thigh}, {shin}), free until a pose pins it"
        ));
    }
    Ok(out)
}

fn ffmpeg(input: &Path, filters: &[&str], out: &Path) -> bool {
    std::process::Command::new("ffmpeg")
        .args(["-loglevel", "error", "-y", "-framerate", "30", "-i"])
        .arg(input)
        .args(filters)
        .arg(out)
        .status()
        .is_ok_and(|s| s.success())
}

/// Films a move at 1:1, plus an mp4 and a small gif when ffmpeg is here.
fn film(
    args: &ProjectArgs,
    project: &mosim_project::Project,
    character: &str,
    name: &str,
) -> Result<()> {
    let r = anim_tool::film(project, character, name)?;
    let dir = kit::character_dir(project, character)?
        .join("rig")
        .join("film");
    let mut out = format!("{} frames at 1:1 -> rig/film/{name}/\n", r["frames"]);
    if which::which("ffmpeg").is_ok() {
        let pattern = dir.join(name).join("f%04d.png");
        let mp4 = [
            "-c:v",
            "libx264",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-vf",
            "pad=ceil(iw/2)*2:ceil(ih/2)*2",
        ];
        if ffmpeg(&pattern, &mp4, &dir.join(format!("{name}.mp4"))) {
            writeln!(out, "rig/film/{name}.mp4 (1:1)")?;
        }
        let gif = [
            "-vf",
            "fps=15,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none",
        ];
        if ffmpeg(&pattern, &gif, &dir.join(format!("{name}.gif"))) {
            writeln!(out, "rig/film/{name}.gif (small)")?;
        }
    }
    writeln!(out, "next: mosim rig audit {character} {name}")?;
    say(args, &out, json!({ "film": r }))
}

pub fn cmd_rig(args: &ProjectArgs, command: RigCommand) -> Result<()> {
    if let RigCommand::Inventory { rig, r#move } = &command {
        let dir = std::env::current_dir()?;
        let rig = if Path::new(rig).exists() {
            abs(Path::new(rig))
        } else {
            rig.clone()
        };
        let mut a = vec![rig];
        a.extend(r#move.clone());
        let text = kit::run(&dir, "inventory", &a)?;
        return say(args, &text, json!({}));
    }
    let project = open_project(args)?;
    let (id, cmd, a): (String, &str, Vec<String>) = match command {
        RigCommand::Regions { character } => (character, "regions", vec![]),
        RigCommand::Cut { character, pieces } => (character, "cut", pieces),
        RigCommand::Spikes {
            character,
            piece,
            min,
        } => (character, "spikes", vec![piece, min.to_string()]),
        RigCommand::Fit {
            character,
            files,
            as_piece,
        } => {
            if files.is_empty() {
                bail!("name the drawings (files or folders) to fit");
            }
            let mut a: Vec<String> = files.iter().map(|f| abs(f)).collect();
            if let Some(p) = as_piece {
                a.extend(["--as".to_owned(), p]);
            }
            (character, "fit", a)
        }
        RigCommand::Compose { character } => (character, "compose", vec![]),
        RigCommand::Build { character } => return build(args, &project, &character),
        RigCommand::Film { character, r#move } => return film(args, &project, &character, &r#move),
        RigCommand::Audit {
            character,
            r#move,
            frames,
            boxes,
        } => {
            let mut a = vec![r#move];
            if let Some(f) = frames {
                a.extend(["--frames".to_owned(), f]);
            }
            for b in boxes {
                a.extend(["--box".to_owned(), b]);
            }
            (character, "audit", a)
        }
        RigCommand::Inventory { .. } => unreachable!("handled above"),
        RigCommand::Compare {
            character,
            images,
            on,
        } => {
            let mut a: Vec<String> = images.iter().map(|f| abs(f)).collect();
            if let Some(o) = on {
                a.extend(["--on".to_owned(), o]);
            }
            (character, "compare", a)
        }
    };
    let dir = kit::character_dir(&project, &id)?;
    let text = kit::run(&dir, cmd, &a)?;
    say(args, &text, json!({}))
}
