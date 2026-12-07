//! `mosim anim handle | follow | point | hitbox | mask | path | shape | mix | target` (doc 19, engine split
//! and 5): the rig controls for agents. Each edits `body.json` (or `mixes.json`) and prints
//! what it did and the checks about it, one line each.

use anyhow::{Result, bail};
use clap::Subcommand;
use mosim_engine::anim_build::{self, FollowSpec, HandleSpec};
use mosim_project::Project;
use serde_json::{Map, Value, json};

#[derive(Debug, Subcommand)]
pub enum HandleCommand {
    /// Adds a handle moves can pose: `handle wren add gun --joint gun.tip --chain arm.r,forearm.r`.
    Add {
        name: String,
        #[arg(long)]
        joint: String,
        /// One or two joints above it that bend to reach.
        #[arg(long, value_delimiter = ',')]
        chain: Vec<String>,
        /// Turn the joint to point at the goal instead of reaching.
        #[arg(long)]
        aim: bool,
        /// Pinned by default (feet).
        #[arg(long)]
        pin: bool,
        /// The game can point it at a world point while playing.
        #[arg(long)]
        live: bool,
        /// Default space for goals.
        #[arg(long = "in")]
        space: Option<String>,
    },
    Remove {
        name: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum FollowCommand {
    /// Joints that copy another: `follow wren add pupils --joints pupil.l,pupil.r --target eye.look`.
    Add {
        name: String,
        #[arg(long, value_delimiter = ',', required = true)]
        joints: Vec<String>,
        #[arg(long)]
        target: String,
        /// Copy local channels instead of world.
        #[arg(long)]
        local: bool,
        /// Add the target's change instead of matching it.
        #[arg(long)]
        relative: bool,
        /// How much it copies: `1`, or per amount `rotate=1,x=0.5`.
        #[arg(long)]
        mix: Option<String>,
    },
    /// Follows worth adding, from joint names (pupils, wheels).
    Suggest {
        /// Add them.
        #[arg(long)]
        apply: bool,
    },
    Remove {
        name: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum PointCommand {
    /// A named spot the game reads: `point wren add muzzle --joint gun --at 610,402`.
    Add {
        name: String,
        #[arg(long)]
        joint: String,
        /// Canvas x,y.
        #[arg(long)]
        at: String,
        /// Direction, degrees.
        #[arg(long, allow_hyphen_values = true)]
        rotate: Option<f64>,
    },
    Remove {
        name: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum HitboxCommand {
    /// Traces a hit shape around pieces: `hitbox boss add body --from torso,head`.
    Add {
        name: String,
        #[arg(long, value_delimiter = ',', required = true)]
        from: Vec<String>,
        /// Joint it rides on (default: the first piece's).
        #[arg(long)]
        joint: Option<String>,
    },
    Remove {
        name: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum MaskCommand {
    /// Pieces from `--from` to `--end` show only inside a polygon:
    /// `mask coin add face --joint root --polygon 0,0,100,0,100,100 --from front`.
    Add {
        name: String,
        #[arg(long)]
        joint: String,
        /// Canvas x,y pairs.
        #[arg(long, allow_hyphen_values = true)]
        polygon: String,
        #[arg(long)]
        from: String,
        #[arg(long)]
        end: Option<String>,
    },
    Remove {
        name: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum PathCommand {
    /// A line along a long piece with joints laid on it: `path snake add spine --along body`.
    /// Moves key `paths: {"spine": [[0, 0], [30, 1]]}` to slide them along.
    Add {
        name: String,
        /// The piece whose middle line it follows.
        #[arg(long)]
        along: String,
        /// Lay these joints on it instead of making new ones.
        #[arg(long, value_delimiter = ',')]
        joints: Vec<String>,
        /// How many joints to make (`<name>.1…`).
        #[arg(long, default_value_t = 4)]
        count: usize,
    },
    Remove {
        name: String,
    },
}

#[derive(Debug, Subcommand)]
pub enum ShapeCommand {
    /// A shape key moves key by weight: `shape wren face add puff --bulge 410,220,40,8`.
    Add {
        name: String,
        /// Push out from a point: x,y,radius,amount (canvas px).
        #[arg(long, allow_hyphen_values = true)]
        bulge: Option<String>,
        /// Pull toward a joint: joint,amount[,radius].
        #[arg(long)]
        pull: Option<String>,
        /// Squash along an angle: degrees,amount[,x,y].
        #[arg(long, allow_hyphen_values = true)]
        squash: Option<String>,
    },
    Remove {
        name: String,
    },
}

fn numbers(s: &str) -> Result<Vec<f64>> {
    s.split(',')
        .map(|v| {
            v.trim()
                .parse::<f64>()
                .map_err(|_| anyhow::anyhow!("{v:?} is not a number"))
        })
        .collect()
}

fn print_checks(checks: &[String]) {
    for c in checks {
        println!("check: {c}");
    }
}

pub fn handle(project: &Project, id: &str, cmd: HandleCommand) -> Result<bool> {
    match cmd {
        HandleCommand::Add {
            name,
            joint,
            chain,
            aim,
            pin,
            live,
            space,
        } => {
            let spec = HandleSpec {
                joint,
                chain,
                aim,
                pin,
                live,
                space,
            };
            let checks = anim_build::add_handle(project, id, &name, &spec)?;
            println!(
                "handle {name} on {}{} · pose it: mosim anim pose {id} --set {name}=x,y",
                spec.joint,
                if spec.live {
                    format!(" · the game aims it through the reach {name} (joint {name}.aim)")
                } else {
                    String::new()
                }
            );
            print_checks(&checks);
            Ok(checks.is_empty())
        }
        HandleCommand::Remove { name } => {
            anim_build::remove(project, id, "handles", &name)?;
            println!("removed handle {name}");
            Ok(true)
        }
    }
}

fn parse_mix(s: &str) -> Result<Value> {
    if let Ok(v) = s.trim().parse::<f64>() {
        return Ok(json!(v));
    }
    let mut out = Map::new();
    for part in s.split(',') {
        let Some((k, v)) = part.split_once('=') else {
            bail!("{part:?}: write rotate=1,x=0.5 (or one number)");
        };
        let k = k.trim();
        if !["rotate", "x", "y", "scaleX", "scaleY", "shearY"].contains(&k) {
            bail!("{k:?}: amounts are rotate, x, y, scaleX, scaleY, shearY");
        }
        out.insert(k.to_owned(), json!(v.trim().parse::<f64>()?));
    }
    Ok(Value::Object(out))
}

pub fn follow(project: &Project, id: &str, cmd: FollowCommand) -> Result<bool> {
    match cmd {
        FollowCommand::Add {
            name,
            joints,
            target,
            local,
            relative,
            mix,
        } => {
            let spec = FollowSpec {
                joints,
                target,
                local,
                relative,
                mix: mix.as_deref().map(parse_mix).transpose()?,
            };
            let checks = anim_build::add_follow(project, id, &name, &spec)?;
            println!(
                "follow {name}: {} copy {} · key {} and they follow",
                spec.joints.join(", "),
                spec.target,
                spec.target
            );
            print_checks(&checks);
            Ok(checks.is_empty())
        }
        FollowCommand::Suggest { apply } => {
            let lines = anim_build::suggest_follows(project, id, apply)?;
            if lines.is_empty() {
                println!(
                    "no follows to suggest from joint names (pupils, wheels, held items, left/right pairs)"
                );
            }
            for l in lines {
                println!("{l}");
            }
            Ok(true)
        }
        FollowCommand::Remove { name } => {
            anim_build::remove(project, id, "follows", &name)?;
            println!("removed follow {name}");
            Ok(true)
        }
    }
}

pub fn point(project: &Project, id: &str, cmd: PointCommand) -> Result<bool> {
    match cmd {
        PointCommand::Add {
            name,
            joint,
            at,
            rotate,
        } => {
            let v = numbers(&at)?;
            let [x, y] = v[..] else {
                bail!("--at is x,y");
            };
            let checks = anim_build::add_point(project, id, &name, &joint, [x, y], rotate)?;
            println!("point {name} on {joint} at {x},{y}");
            print_checks(&checks);
            Ok(checks.is_empty())
        }
        PointCommand::Remove { name } => {
            anim_build::remove(project, id, "points", &name)?;
            println!("removed point {name}");
            Ok(true)
        }
    }
}

pub fn hitbox(project: &Project, id: &str, cmd: HitboxCommand) -> Result<bool> {
    match cmd {
        HitboxCommand::Add { name, from, joint } => {
            let (n, checks) = anim_build::add_hitbox(project, id, &name, &from, joint.as_deref())?;
            println!(
                "hitbox {name}: {n} points around {} · mosim show move:{id}/<move> --xray shows it",
                from.join(", ")
            );
            print_checks(&checks);
            Ok(checks.is_empty())
        }
        HitboxCommand::Remove { name } => {
            anim_build::remove(project, id, "hitboxes", &name)?;
            println!("removed hitbox {name}");
            Ok(true)
        }
    }
}

pub fn mask(project: &Project, id: &str, cmd: MaskCommand) -> Result<bool> {
    match cmd {
        MaskCommand::Add {
            name,
            joint,
            polygon,
            from,
            end,
        } => {
            let v = numbers(&polygon)?;
            if v.len() < 6 || v.len() % 2 != 0 {
                bail!("--polygon is x,y pairs, 3 or more");
            }
            let pts: Vec<[f64; 2]> = v.chunks(2).map(|c| [c[0], c[1]]).collect();
            let checks =
                anim_build::add_mask(project, id, &name, &joint, &pts, &from, end.as_deref())?;
            println!(
                "mask {name}: {from}{} show only inside {} points",
                end.map(|e| format!(" to {e}")).unwrap_or_default(),
                pts.len()
            );
            print_checks(&checks);
            Ok(checks.is_empty())
        }
        MaskCommand::Remove { name } => {
            anim_build::remove(project, id, "masks", &name)?;
            println!("removed mask {name}");
            Ok(true)
        }
    }
}

pub fn shape(project: &Project, id: &str, piece: &str, cmd: ShapeCommand) -> Result<bool> {
    match cmd {
        ShapeCommand::Add {
            name,
            bulge,
            pull,
            squash,
        } => {
            let mut shape = Map::new();
            if let Some(b) = bulge {
                let v = numbers(&b)?;
                if v.len() != 4 {
                    bail!("--bulge is x,y,radius,amount");
                }
                shape.insert("bulge".into(), json!(v));
            }
            if let Some(p) = pull {
                let mut parts = p.split(',');
                let joint = parts.next().unwrap_or_default().trim().to_owned();
                let rest = numbers(&parts.collect::<Vec<_>>().join(","))?;
                let mut o =
                    json!({ "joint": joint, "amount": rest.first().copied().unwrap_or(0.0) });
                if let Some(r) = rest.get(1) {
                    o["radius"] = json!(r);
                }
                shape.insert("pull".into(), o);
            }
            if let Some(s) = squash {
                let v = numbers(&s)?;
                let mut o = match v[..] {
                    [a, m] | [a, m, _, _] => json!({ "angle": a, "amount": m }),
                    _ => bail!("--squash is degrees,amount[,x,y]"),
                };
                if let [_, _, x, y] = v[..] {
                    o["at"] = json!([x, y]);
                }
                shape.insert("squash".into(), o);
            }
            if shape.is_empty() {
                bail!("describe the shape: --bulge, --pull or --squash");
            }
            let (moved, checks) =
                anim_build::set_shape(project, id, piece, &name, Some(Value::Object(shape)))?;
            println!(
                "shape {piece}.{name}: moves {moved} vertices · key it in a move: \"shapes\": {{ \"{piece}.{name}\": [[0, 0], [6, 1], [12, 0]] }}"
            );
            print_checks(&checks);
            Ok(checks.is_empty())
        }
        ShapeCommand::Remove { name } => {
            anim_build::set_shape(project, id, piece, &name, None)?;
            println!("removed shape {piece}.{name}");
            Ok(true)
        }
    }
}

pub fn path(project: &Project, id: &str, cmd: PathCommand) -> Result<bool> {
    match cmd {
        PathCommand::Add {
            name,
            along,
            joints,
            count,
        } => {
            let (on, checks) = anim_build::add_path(project, id, &name, &along, &joints, count)?;
            println!(
                "path {name} along {along}: {} · key it in a move: \"paths\": {{ \"{name}\": [[0, 0], [30, 1]] }}",
                on.join(", ")
            );
            print_checks(&checks);
            Ok(checks.is_empty())
        }
        PathCommand::Remove { name } => {
            anim_build::remove(project, id, "paths", &name)?;
            println!("removed path {name} (its joints stay)");
            Ok(true)
        }
    }
}

/// `mix <id> <from> <to> <seconds|none>`.
pub fn mix(project: &Project, id: &str, from: &str, to: &str, secs: &str) -> Result<bool> {
    let secs = if secs == "none" {
        None
    } else {
        Some(secs.parse::<f64>()?)
    };
    anim_build::set_mix(project, id, from, to, secs)?;
    match secs {
        Some(s) => println!("{from} → {to} mixes over {s} s (mixes.json; the next bake ships it)"),
        None => println!("{from} → {to} uses the default mix again"),
    }
    Ok(true)
}

fn f(v: &Value, k: &str) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(0.0)
}

/// `target <id> --vs <reference>`: both rigs' numbers side by side.
pub fn target(project: &Project, id: &str, reference: &str, json_out: bool) -> Result<bool> {
    let r = anim_build::target(project, id, reference)?;
    if json_out {
        crate::agent::print_json(&r)?;
        return Ok(true);
    }
    let ours = &r["ours"];
    let theirs = &r["reference"];
    let (wa, wb) = (id.len().max(8) + 2, reference.len().max(8) + 2);
    println!("{:<18}{id:>wa$}{reference:>wb$}", "");
    for (label, key) in [
        ("joints", "joints"),
        ("pieces", "pieces"),
        ("meshes", "meshes"),
        ("bones per vertex", "bonesPerVertex"),
        ("handles / IK", "handles"),
        ("follows", "follows"),
        ("paths", "paths"),
        ("dangles", "dangles"),
        ("moves", "moves"),
    ] {
        println!("{label:<18}{:>wa$}{:>wb$}", f(ours, key), f(theirs, key));
    }
    let moves = |v: &Value| {
        v.get("perMove")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    println!("per move: seconds · keys per second · joints moved");
    let (a, b) = (moves(ours), moves(theirs));
    for m in &a {
        let name = m.get("name").and_then(Value::as_str).unwrap_or_default();
        let other = b
            .iter()
            .find(|x| x.get("name").and_then(Value::as_str) == Some(name));
        let line = |x: &Value| {
            format!(
                "{:.2} s · {:.1}/s · {}",
                f(x, "seconds"),
                f(x, "keysPerSecond"),
                f(x, "jointsMoved")
            )
        };
        println!(
            "  {name:<16}{}{}",
            line(m),
            other
                .map(|o| format!("   ({reference}: {})", line(o)))
                .unwrap_or_default()
        );
    }
    let ours_names: Vec<&str> = a
        .iter()
        .filter_map(|m| m.get("name").and_then(Value::as_str))
        .collect();
    for m in b.iter().filter(|m| {
        !ours_names.contains(&m.get("name").and_then(Value::as_str).unwrap_or_default())
    }) {
        println!(
            "  {reference}/{}: {:.2} s · {:.1}/s · {}",
            m.get("name").and_then(Value::as_str).unwrap_or_default(),
            f(m, "seconds"),
            f(m, "keysPerSecond"),
            f(m, "jointsMoved")
        );
    }
    println!(
        "source: our body.json and move files (keys as keyed); {reference}'s skeleton JSON (keys as exported)"
    );
    Ok(true)
}
