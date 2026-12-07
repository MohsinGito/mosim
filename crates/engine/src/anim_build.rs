//! Body edits for the rig controls (doc 19, engine split) behind `mosim anim handle | follow |
//! point | hitbox | mask | path | shape | mix | target`: each reads `body.json`, changes one thing with
//! [`crate::rig::controls`], checks it and saves it schema-checked.

use mosim_project::{Project, fsutil};
use serde_json::{Map, Value, json};

use crate::anim_tool;
use crate::error::{Error, Result};
use crate::rig::controls;

fn dir(project: &Project, id: &str) -> std::path::PathBuf {
    project.meta_dir().join("characters").join(id)
}

fn read_body(project: &Project, id: &str) -> Result<Value> {
    fsutil::read_json(&dir(project, id).join("body.json"))
        .map_err(|_| Error::NotFound(format!("rigged character {id} (no body.json)")))
}

/// Saves the edited body and returns the checks that are about `name`.
fn save(project: &Project, id: &str, body: &Value, name: &str) -> Result<Vec<String>> {
    crate::anim::save_body(project, id, body)?;
    let saved = read_body(project, id)?;
    Ok(controls::check_body(&saved)
        .into_iter()
        .filter(|(_, target, _)| target == name || target.starts_with(&format!("{name}.")))
        .map(|(_, _, msg)| msg)
        .collect())
}

fn has_joint(body: &Value, name: &str) -> bool {
    let own = body
        .get("joints")
        .and_then(Value::as_array)
        .is_some_and(|a| {
            a.iter()
                .any(|j| j.get("name").and_then(Value::as_str) == Some(name))
        });
    own || body
        .get("dangles")
        .and_then(Value::as_array)
        .is_some_and(|a| {
            a.iter().any(|d| {
                let n = d.get("name").and_then(Value::as_str).unwrap_or_default();
                name.strip_prefix(n)
                    .and_then(|r| r.strip_prefix('.'))
                    .is_some_and(|r| r.parse::<u32>().is_ok())
            })
        })
}

fn need_joint(body: &Value, name: &str) -> Result<()> {
    if has_joint(body, name) {
        Ok(())
    } else {
        Err(Error::Invalid(format!("the body has no joint {name}")))
    }
}

/// What a handle edit asks for.
#[derive(Debug, Clone, Default)]
pub struct HandleSpec {
    pub joint: String,
    pub chain: Vec<String>,
    pub aim: bool,
    pub pin: bool,
    pub live: bool,
    pub space: Option<String>,
}

/// Adds (or replaces) a body handle. Returns the checks about it.
pub fn add_handle(
    project: &Project,
    id: &str,
    name: &str,
    spec: &HandleSpec,
) -> Result<Vec<String>> {
    let body = read_body(project, id)?;
    need_joint(&body, &spec.joint)?;
    for c in &spec.chain {
        need_joint(&body, c)?;
    }
    let item = controls::object(vec![
        ("name", Some(json!(name))),
        ("joint", Some(json!(spec.joint))),
        ("chain", (!spec.chain.is_empty()).then(|| json!(spec.chain))),
        ("aim", spec.aim.then_some(json!(true))),
        ("pin", spec.pin.then_some(json!(true))),
        ("in", spec.space.as_ref().map(|s| json!(s))),
        ("live", spec.live.then_some(json!(true))),
    ]);
    save(project, id, &controls::upsert(&body, "handles", item), name)
}

/// What `mosim anim lag` asks for: chains (a base joint, or `a,b,c`) and how the spring feels.
#[derive(Debug, Clone, Default)]
pub struct LagSpec {
    pub chains: Vec<String>,
    /// Frames each joint arrives later.
    pub delay: Option<f64>,
    /// How far past it swings, 0..0.9.
    pub overshoot: Option<f64>,
    /// Swing growth per joint toward the tip.
    pub grow: Option<f64>,
    /// Most one joint bends, degrees.
    pub cap: Option<f64>,
}

/// Follow-through as keys: each chain's joints after its base lag behind like a damped spring,
/// written as the move's layer `lag:<base>` (replacing one of that name). Returns what it wrote.
pub fn lag(project: &Project, id: &str, name: &str, spec: &LagSpec) -> Result<Vec<String>> {
    let mut data = crate::anim::read_moves(project, id)
        .into_iter()
        .find(|m| m.name == name)
        .map(|m| m.data)
        .filter(Value::is_object)
        .ok_or_else(|| Error::NotFound(format!("move {name} of {id}")))?;
    let mut extra = Map::new();
    extra.insert("move".into(), json!(name));
    extra.insert("chains".into(), json!(spec.chains));
    let options = controls::object(vec![
        ("delay", spec.delay.map(|v| json!(v))),
        ("overshoot", spec.overshoot.map(|v| json!(v))),
        ("grow", spec.grow.map(|v| json!(v))),
        ("cap", spec.cap.map(|v| json!(v))),
    ]);
    extra.insert("options".into(), options);
    let out = anim_tool::call_op(project, id, "lag", extra)?;
    let mut lines = Vec::new();
    let layers = data
        .as_object_mut()
        .map(|o| o.entry("layers").or_insert_with(|| json!([])))
        .and_then(Value::as_array_mut)
        .ok_or_else(|| Error::Invalid(format!("move {name}: layers is not a list")))?;
    for r in out["results"].as_array().into_iter().flatten() {
        let layer = r["layer"].as_str().unwrap_or("lag");
        layers.retain(|l| l["name"].as_str() != Some(layer));
        let curves = r["curves"].as_object().cloned().unwrap_or_default();
        if curves.is_empty() {
            lines.push(format!(
                "{layer}: nothing to follow (removed if it was there)"
            ));
        } else {
            let said: Vec<String> = curves
                .iter()
                .map(|(j, c)| {
                    let n = c["rotate"].as_array().map_or(0, Vec::len);
                    format!("{j} {n} keys")
                })
                .collect();
            lines.push(format!("{layer}: {}", said.join(", ")));
            layers.push(json!({ "name": layer, "curves": curves }));
        }
        for n in r["notes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            lines.push(format!("  {n}"));
        }
    }
    crate::anim::save_move(project, id, name, &data, None)?;
    Ok(lines)
}

/// What a follow edit asks for.
#[derive(Debug, Clone, Default)]
pub struct FollowSpec {
    pub joints: Vec<String>,
    pub target: String,
    pub local: bool,
    pub relative: bool,
    /// One number, or per amount (`rotate=1,x=0`).
    pub mix: Option<Value>,
}

pub fn add_follow(
    project: &Project,
    id: &str,
    name: &str,
    spec: &FollowSpec,
) -> Result<Vec<String>> {
    let body = read_body(project, id)?;
    need_joint(&body, &spec.target)?;
    for j in &spec.joints {
        need_joint(&body, j)?;
    }
    let item = controls::object(vec![
        ("name", Some(json!(name))),
        ("joints", Some(json!(spec.joints))),
        ("target", Some(json!(spec.target))),
        ("local", spec.local.then_some(json!(true))),
        ("relative", spec.relative.then_some(json!(true))),
        ("mix", spec.mix.clone()),
    ]);
    save(project, id, &controls::upsert(&body, "follows", item), name)
}

/// Follows worth adding (from joint names), each with why; `apply` adds those that can be.
pub fn suggest_follows(project: &Project, id: &str, apply: bool) -> Result<Vec<String>> {
    let body = read_body(project, id)?;
    let found = controls::suggest_follows(&body);
    let mut next = body.clone();
    let mut lines = Vec::new();
    for (item, why) in found {
        if item.is_null() {
            lines.push(why);
            continue;
        }
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        lines.push(format!(
            "{}{name}: {why}",
            if apply { "added " } else { "" }
        ));
        if apply {
            next = controls::upsert(&next, "follows", item);
        }
    }
    if apply && next != body {
        crate::anim::save_body(project, id, &next)?;
    }
    Ok(lines)
}

pub fn add_point(
    project: &Project,
    id: &str,
    name: &str,
    joint: &str,
    at: [f64; 2],
    rotate: Option<f64>,
) -> Result<Vec<String>> {
    let body = read_body(project, id)?;
    need_joint(&body, joint)?;
    let item = controls::object(vec![
        ("name", Some(json!(name))),
        ("joint", Some(json!(joint))),
        ("at", Some(json!(at))),
        ("rotate", rotate.map(|r| json!(r))),
    ]);
    save(project, id, &controls::upsert(&body, "points", item), name)
}

/// Traces a hit shape around pieces and adds it on `joint` (default: the first piece's joint).
/// Returns the polygon's point count and the checks about it.
pub fn add_hitbox(
    project: &Project,
    id: &str,
    name: &str,
    from: &[String],
    joint: Option<&str>,
) -> Result<(usize, Vec<String>)> {
    let body = read_body(project, id)?;
    let pieces = body
        .get("pieces")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let piece = |n: &str| {
        pieces
            .iter()
            .find(|p| p.get("name").and_then(Value::as_str) == Some(n))
    };
    for n in from {
        if piece(n).is_none() {
            return Err(Error::Invalid(format!("the body has no piece {n}")));
        }
    }
    let joint = joint
        .map(str::to_owned)
        .or_else(|| {
            from.first()
                .and_then(|n| piece(n))
                .and_then(|p| p.get("joint").and_then(Value::as_str))
                .map(str::to_owned)
        })
        .ok_or_else(|| Error::Invalid("name the pieces to trace: --from torso,head".into()))?;
    need_joint(&body, &joint)?;
    let bitmaps = crate::rig::mesh::piece_bitmaps(&dir(project, id), &body);
    let polygon = controls::trace_hitbox(&body, from, &bitmaps);
    if polygon.len() < 3 {
        return Err(Error::Invalid(format!(
            "{} draw nothing to trace (their part pictures are missing or empty)",
            from.join(", ")
        )));
    }
    let item = json!({ "name": name, "joint": joint, "polygon": polygon, "from": from });
    let n = polygon.len();
    Ok((
        n,
        save(
            project,
            id,
            &controls::upsert(&body, "hitboxes", item),
            name,
        )?,
    ))
}

pub fn add_mask(
    project: &Project,
    id: &str,
    name: &str,
    joint: &str,
    polygon: &[[f64; 2]],
    from: &str,
    end: Option<&str>,
) -> Result<Vec<String>> {
    let body = read_body(project, id)?;
    need_joint(&body, joint)?;
    if polygon.len() < 3 {
        return Err(Error::Invalid("a mask needs 3 or more points".into()));
    }
    let item = controls::object(vec![
        ("name", Some(json!(name))),
        ("joint", Some(json!(joint))),
        ("polygon", Some(json!(polygon))),
        ("from", Some(json!(from))),
        ("end", end.map(|e| json!(e))),
    ]);
    save(project, id, &controls::upsert(&body, "masks", item), name)
}

/// Adds (or with `shape: None` removes) a shape key on a piece. Returns how many vertices it
/// moves and the checks about it.
pub fn set_shape(
    project: &Project,
    id: &str,
    piece: &str,
    name: &str,
    shape: Option<Value>,
) -> Result<(usize, Vec<String>)> {
    let body = read_body(project, id)?;
    let next = controls::set_shape(&body, piece, name, shape)
        .ok_or_else(|| Error::Invalid(format!("the body has no piece {piece}")))?;
    let checks = save(project, id, &next, piece)?;
    let saved = read_body(project, id)?;
    let moved = saved
        .get("pieces")
        .and_then(Value::as_array)
        .and_then(|a| {
            a.iter()
                .find(|p| p.get("name").and_then(Value::as_str) == Some(piece))
        })
        .and_then(|p| p.pointer(&format!("/shapes/{name}/offsets")))
        .and_then(Value::as_array)
        .map_or(0, |o| {
            o.chunks(2)
                .filter(|c| c.iter().any(|v| v.as_f64().unwrap_or(0.0).abs() > 0.01))
                .count()
        });
    Ok((moved, checks))
}

/// A path along a long piece, with `count` new joints (or `joints`) laid along it. Returns the
/// joints on it and the checks about it.
pub fn add_path(
    project: &Project,
    id: &str,
    name: &str,
    along: &str,
    joints: &[String],
    count: usize,
) -> Result<(Vec<String>, Vec<String>)> {
    let body = read_body(project, id)?;
    for j in joints {
        need_joint(&body, j)?;
    }
    let image = body
        .get("pieces")
        .and_then(Value::as_array)
        .and_then(|a| {
            a.iter()
                .find(|p| p.get("name").and_then(Value::as_str) == Some(along))
        })
        .and_then(|p| p.get("image").and_then(Value::as_str))
        .ok_or_else(|| Error::Invalid(format!("the body has no piece {along}")))?
        .to_owned();
    let bitmaps = crate::rig::mesh::piece_bitmaps(&dir(project, id), &body);
    let img = bitmaps
        .get(&image)
        .ok_or_else(|| Error::Invalid(format!("{along}'s picture {image} can't be read")))?;
    let next =
        controls::path_along(&body, name, along, img, joints, count).map_err(Error::Invalid)?;
    let on: Vec<String> = next
        .get("paths")
        .and_then(Value::as_array)
        .and_then(|a| {
            a.iter()
                .find(|p| p.get("name").and_then(Value::as_str) == Some(name))
        })
        .and_then(|p| p.get("joints").and_then(Value::as_array))
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let checks = save(project, id, &next, name)?;
    Ok((on, checks))
}

/// Removes a handle, follow, point, hitbox, mask or path by name.
pub fn remove(project: &Project, id: &str, kind: &str, name: &str) -> Result<()> {
    let body = read_body(project, id)?;
    let (next, hit) = controls::remove(&body, kind, name);
    if !hit {
        return Err(Error::NotFound(format!("{kind} {name}")));
    }
    crate::anim::save_body(project, id, &next).map(|_| ())
}

/// Sets one mix time in `mixes.json` (`None` removes it), checked against the moves.
pub fn set_mix(project: &Project, id: &str, from: &str, to: &str, secs: Option<f64>) -> Result<()> {
    let path = dir(project, id).join("mixes.json");
    let mut data: Map<String, Value> = if path.is_file() {
        fsutil::read_json(&path).map_err(|e| Error::Invalid(format!("mixes.json: {e}")))?
    } else {
        Map::new()
    };
    let key = format!("{from}→{to}");
    data.retain(|k, _| {
        let (a, b) = k
            .split_once('→')
            .or_else(|| k.split_once('>'))
            .unwrap_or((k, ""));
        !(a.trim() == from && b.trim() == to)
    });
    if let Some(s) = secs {
        data.insert(key, json!(s));
    }
    let value = Value::Object(data);
    let moves: Vec<String> = crate::anim::read_moves(project, id)
        .into_iter()
        .map(|m| m.name)
        .collect();
    controls::read_mixes(&value, &moves).map_err(Error::Invalid)?;
    fsutil::write_atomic(&path, fsutil::format_json(&value).as_bytes())?;
    Ok(())
}

/// Our character's numbers beside a reference rig's (`mosim anim target`), from files only.
pub fn target(project: &Project, id: &str, reference: &str) -> Result<Value> {
    let json = crate::anim::reference_json(project, reference)?;
    let mut extra = Map::new();
    extra.insert(
        "reference".into(),
        json!({ "json": json.to_string_lossy(), "rig": reference }),
    );
    let mut out = anim_tool::call_op(project, id, "target", extra)?;
    // Our moves as keyed (`rig::measure`); the player only reads the body and the reference.
    let per_move: Vec<Value> = crate::anim::read_moves(project, id)
        .into_iter()
        .filter(|m| !m.data.is_null())
        .map(|m| {
            let x = crate::rig::measure::measure_move(&m.name, &m.data);
            json!({ "name": m.name, "seconds": x.length, "keysPerSecond": x.keys_per_second,
                    "jointsMoved": x.joints_moved })
        })
        .collect();
    if let Some(ours) = out.get_mut("ours").and_then(Value::as_object_mut) {
        ours.insert("moves".into(), json!(per_move.len()));
        ours.insert("perMove".into(), Value::Array(per_move));
    }
    Ok(out)
}
