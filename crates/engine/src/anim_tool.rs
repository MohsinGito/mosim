//! The animation tool (doc 19, A4/A5): render contact sheets, solve a pose, lint, measure and
//! bake rigged characters. It is the runtime's own rig core (`runtime/src/anim/main.ts`) bundled
//! into `anim-tool.js` by `npm run build:lint -w @mosim/runtime` and run under `node`, like the
//! layout lint, so pictures, checks and the shipped rig match what the game plays exactly. The
//! move checks and our moves' timing numbers are judged in Rust (`rig::lint`, `rig::measure`)
//! from what the player bakes.

use std::path::{Path, PathBuf};
use std::time::Duration;

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use ts_rs::TS;

use crate::checks::runtime_lint::run_node;
use crate::error::{Error, Result};

const BUNDLE: &str = include_str!("anim-tool.js");
const TIMEOUT: Duration = Duration::from_secs(120);

/// One finding of the animation checks (`rig::lint`, plus the player's posed body checks).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnimIssue {
    /// `anim.pop`, `anim.loop-seam`, `fit.fold`…
    pub code: String,
    /// `error`, `warning` or `info`.
    pub severity: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub r#move: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub frame: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub target: Option<String>,
    pub message: String,
}

/// A rendered picture.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Rendered {
    /// Absolute path of the PNG.
    pub out: String,
    pub width: u32,
    pub height: u32,
    /// One line per cell, in reading order.
    pub cells: Vec<String>,
    /// Solver notes ("hand.r out of reach by 12 px").
    pub notes: Vec<String>,
}

/// What a bake wrote.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Baked {
    /// Project-relative path of the shipped rig.
    pub path: String,
    #[ts(type = "number")]
    pub bytes: u64,
    #[ts(type = "number")]
    pub atlas_bytes: u64,
    pub atlas: [u32; 2],
    pub moves: Vec<String>,
    pub failed: Vec<BakeFailure>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BakeFailure {
    pub r#move: String,
    pub error: String,
}

/// What to render for a move.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RenderMode {
    /// One cell per key pose, onion skin of the one before, arcs.
    Poses,
    /// One cell per frame in a range (written frames, inclusive).
    Frames(u32, u32),
    /// About a dozen frames across the whole move.
    Sheet,
}

/// Whether the tool can run here (`node` is on `PATH`).
#[must_use]
pub fn available() -> bool {
    which::which("node").is_ok()
}

fn character_dir(project: &Project, id: &str) -> PathBuf {
    project.meta_dir().join("characters").join(id)
}

/// Where renders go: `.mosim/local/anim/<id>/`.
#[must_use]
pub fn render_dir(project: &Project, id: &str) -> PathBuf {
    project.local_dir().join("anim").join(id)
}

/// The game's copy of a rigged character, `<id>.rig.json`: in the content folder for a game on
/// `@mosim/runtime`, else among the game's own files ([`crate::game_rig`]).
#[must_use]
pub fn shipped_rig_path(project: &Project, id: &str) -> PathBuf {
    crate::game_rig::path(project, id)
}

fn template_of(project: &Project, id: &str) -> Result<Value> {
    if !mosim_project::content::is_valid_id(id) {
        return Err(Error::Invalid(format!(
            "{id:?} is not a valid character id"
        )));
    }
    let dir = character_dir(project, id);
    let body: Value = mosim_project::fsutil::read_json(&dir.join("body.json")).map_err(|_| {
        Error::NotFound(format!(
            "rigged character {id} (no .mosim/characters/{id}/body.json)"
        ))
    })?;
    let template = body
        .get("template")
        .and_then(Value::as_str)
        .unwrap_or("humanoid");
    crate::anim::library()
        .templates
        .into_iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(template))
        .ok_or_else(|| Error::NotFound(format!("template {template}")))
}

fn call(project: &Project, id: &str, op: &str, extra: Map<String, Value>) -> Result<Value> {
    let mut req = Map::new();
    req.insert("op".into(), json!(op));
    req.insert(
        "dir".into(),
        json!(character_dir(project, id).to_string_lossy()),
    );
    req.insert("id".into(), json!(id));
    req.insert("template".into(), template_of(project, id)?);
    req.extend(extra);
    let payload =
        serde_json::to_vec(&Value::Object(req)).map_err(|e| Error::Invalid(e.to_string()))?;
    let out = run_node("anim-tool", BUNDLE, &payload, TIMEOUT).map_err(|why| {
        if available() {
            Error::Invalid(why)
        } else {
            Error::Invalid("the animation tool needs node on PATH (https://nodejs.org)".into())
        }
    })?;
    serde_json::from_slice(&out).map_err(|e| Error::Invalid(format!("bad output from node: {e}")))
}

/// Runs one anim tool op for a character (for ops that live in other modules).
pub(crate) fn call_op(
    project: &Project,
    id: &str,
    op: &str,
    extra: Map<String, Value>,
) -> Result<Value> {
    call(project, id, op, extra)
}

/// Turns the Spine rig the rig kit built (`rig/spine/` in the character folder) into the
/// character's files: `body.json`, `parts/`, `scene.json` and one move per animation. Moves the rig
/// doesn't make stay as they are. Needs no body yet (a new character starts here). `keep_scene`:
/// the rig was built from the scene's pieces (`scene_layers`), so the scene stays as it is.
pub fn import_rig(project: &Project, id: &str, keep_scene: bool) -> Result<Value> {
    let dir = crate::rig::kit::character_dir(project, id)?;
    let spine = dir.join("rig").join("spine");
    if !spine.join("rig.json").is_file() {
        return Err(Error::NotFound(format!(
            "rig/spine/rig.json in {id} (the kit's build writes it)"
        )));
    }
    let payload = serde_json::to_vec(&json!({
        "op": "import",
        "dir": dir.to_string_lossy(),
        "id": id,
        "spine": spine.to_string_lossy(),
        "keepScene": keep_scene,
    }))
    .map_err(|e| Error::Invalid(e.to_string()))?;
    let out = run_node("anim-tool", BUNDLE, &payload, TIMEOUT).map_err(Error::Invalid)?;
    serde_json::from_slice(&out).map_err(|e| Error::Invalid(format!("bad output from node: {e}")))
}

/// Draws every frame of a move at 1:1 on the body's canvas into `rig/film/<move>/f0000.png`…,
/// with Mosim's own renderer (what the game plays), for close-up review.
pub fn film(project: &Project, id: &str, name: &str) -> Result<Value> {
    let out = crate::rig::kit::character_dir(project, id)?
        .join("rig")
        .join("film")
        .join(name);
    let mut extra = Map::new();
    extra.insert("move".into(), json!(name));
    extra.insert("out".into(), json!(out.to_string_lossy()));
    call(project, id, "film", extra)
}

/// Draws a move's motion graph to `out`: one chart per moving chain, with `vs` (another
/// character's move) below and `pairs` (ours, theirs) side by side. Returns the tool's answer.
pub fn graph(
    project: &Project,
    id: &str,
    name: &str,
    vs: Option<(&str, &str)>,
    pairs: &[(&str, &str)],
    out: &Path,
) -> Result<Value> {
    let mut extra = Map::new();
    extra.insert("move".into(), json!(name));
    extra.insert("out".into(), json!(out.to_string_lossy()));
    if let Some((other, m)) = vs {
        extra.insert(
            "vs".into(),
            json!({
                "dir": character_dir(project, other).to_string_lossy(),
                "id": other,
                "template": template_of(project, other)?,
                "move": m,
            }),
        );
    }
    if !pairs.is_empty() {
        extra.insert("pairs".into(), json!(pairs));
    }
    call(project, id, "graph", extra)
}

/// Runs TypeScript builder jobs (`runtime/src/anim/parity.ts`) for the Rust builder's parity
/// tests (doc 19, engine split): one answer per job, `{ "error": … }` when a job throws.
pub fn parity(jobs: &[Value]) -> Result<Vec<Value>> {
    let payload = serde_json::to_vec(&json!({ "op": "parity", "jobs": jobs }))
        .map_err(|e| Error::Invalid(e.to_string()))?;
    let out = run_node("anim-tool", BUNDLE, &payload, TIMEOUT).map_err(Error::Invalid)?;
    serde_json::from_slice(&out).map_err(|e| Error::Invalid(format!("bad output from node: {e}")))
}

fn decode<T: serde::de::DeserializeOwned>(v: Value) -> Result<T> {
    serde_json::from_value(v).map_err(|e| Error::Invalid(format!("bad output from node: {e}")))
}

fn ensure_dir(path: &Path) -> Result<()> {
    std::fs::create_dir_all(path).map_err(|e| mosim_project::Error::io(path, e).into())
}

/// Renders a move to `out` (default `.mosim/local/anim/<id>/<move>-<mode>.png`).
pub fn render(
    project: &Project,
    id: &str,
    name: &str,
    mode: &RenderMode,
    silhouette: bool,
    out: Option<&Path>,
) -> Result<Rendered> {
    render_with(project, id, name, mode, silhouette, false, out)
}

/// [`render`], with the x-ray drawn over each cell: joints, mesh hulls and triangles, paths, hit
/// shapes, points and masks (doc 19, engine split).
pub fn render_with(
    project: &Project,
    id: &str,
    name: &str,
    mode: &RenderMode,
    silhouette: bool,
    xray: bool,
    out: Option<&Path>,
) -> Result<Rendered> {
    let (mode_name, frames) = match mode {
        RenderMode::Poses => ("poses", None),
        RenderMode::Frames(a, b) => ("frames", Some(json!([a, b]))),
        RenderMode::Sheet => ("sheet", None),
    };
    let out = if let Some(p) = out {
        p.to_path_buf()
    } else {
        let dir = render_dir(project, id);
        ensure_dir(&dir)?;
        let suffix = if let RenderMode::Frames(a, b) = mode {
            format!("frames-{a}-{b}")
        } else {
            mode_name.to_owned()
        };
        dir.join(format!("{name}-{suffix}.png"))
    };
    let mut extra = Map::new();
    extra.insert("move".into(), json!(name));
    extra.insert("mode".into(), json!(mode_name));
    if let Some(f) = frames {
        extra.insert("frames".into(), f);
    }
    extra.insert("silhouette".into(), json!(silhouette));
    if xray {
        extra.insert("xray".into(), json!(true));
    }
    extra.insert("out".into(), json!(out.to_string_lossy()));
    decode(call(project, id, "render", extra)?)
}

/// Solves goals (`{"hand.r": {"to": [72, 38], "in": "chest"}}`) on the stance, or on the pose at
/// `frame` of a move, and renders before/after. Writes no character file.
pub fn pose(
    project: &Project,
    id: &str,
    goals: &Value,
    from: Option<(&str, Option<u32>)>,
) -> Result<Rendered> {
    let dir = render_dir(project, id);
    ensure_dir(&dir)?;
    let out = dir.join("pose.png");
    let mut extra = Map::new();
    extra.insert("goals".into(), goals.clone());
    if let Some((name, frame)) = from {
        extra.insert("from".into(), json!({ "move": name, "frame": frame }));
    }
    extra.insert("out".into(), json!(out.to_string_lossy()));
    decode(call(project, id, "pose", extra)?)
}

/// The body's fit checks and every move's (or one move's) checks, plus the project's genre
/// profile targets when it has one (doc 20).
pub fn lint(project: &Project, id: &str, name: Option<&str>) -> Result<Vec<AnimIssue>> {
    let mut issues = move_checks(project, id, name, true)?;
    // The builder's own checks on what the body adds (handles, follows, masks, shapes).
    if name.is_none() {
        let body: Value =
            mosim_project::fsutil::read_json(&character_dir(project, id).join("body.json"))
                .unwrap_or(Value::Null);
        issues.extend(crate::rig::controls::check_body(&body).into_iter().map(
            |(code, target, message)| AnimIssue {
                code,
                severity: "warning".into(),
                r#move: None,
                frame: None,
                target: Some(target),
                message,
            },
        ));
        if let Err(e) = mixes(project, id) {
            issues.push(AnimIssue {
                code: "anim.mixes".into(),
                severity: "warning".into(),
                r#move: None,
                frame: None,
                target: None,
                message: e.to_string(),
            });
        }
    }
    Ok(issues)
}

/// The body's posed checks and the move checks, plus the profile's targets when asked.
fn move_checks(
    project: &Project,
    id: &str,
    name: Option<&str>,
    with_profile: bool,
) -> Result<Vec<AnimIssue>> {
    let mut extra = Map::new();
    if let Some(n) = name {
        extra.insert("move".into(), json!(n));
    }
    if with_profile && let Some(p) = crate::anim::project_profile(project) {
        extra.insert("profile".into(), p);
    }
    // The player bakes and poses (`lintFacts`); the judging is the builder's (`rig::lint`).
    let raw = call(project, id, "lint", extra)?;
    let part = |key: &str| raw.get(key).cloned().unwrap_or(Value::Null);
    let dir = character_dir(project, id);
    let body: Value =
        mosim_project::fsutil::read_json(&dir.join("body.json")).unwrap_or(Value::Null);
    let mut issues: Vec<AnimIssue> = decode(part("body"))?;
    if name.is_none() {
        issues.extend(crate::rig::lint::lint_body(&body));
    }
    let built: crate::rig::lint::BodyFacts = decode(part("built"))?;
    let moves: Vec<crate::rig::lint::MoveFacts> = decode(part("moves"))?;
    let dangles = crate::rig::lint::dangle_joints(&body);
    for f in &moves {
        let file = dir.join("moves").join(format!("{}.move.json", f.name));
        let m: Value = mosim_project::fsutil::read_json(&file).unwrap_or(Value::Null);
        issues.extend(crate::rig::lint::lint_move(&m, f, &built, &dangles));
    }
    issues.extend(decode::<Vec<AnimIssue>>(part("profile"))?);
    Ok(issues)
}

/// A reference move to measure beside ours: `ref:<rig>/<move>` (study only).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReferenceMove {
    pub rig: String,
    pub r#move: String,
}

impl std::str::FromStr for ReferenceMove {
    type Err = Error;

    fn from_str(s: &str) -> Result<Self> {
        let rest = s.strip_prefix("ref:").unwrap_or(s);
        let (rig, name) = rest.split_once('/').ok_or_else(|| {
            Error::Invalid(format!(
                "{s:?}: write ref:<rig>/<move>, e.g. ref:monster-3206/idle_01"
            ))
        })?;
        Ok(Self {
            rig: rig.to_owned(),
            r#move: name.to_owned(),
        })
    }
}

/// Timing numbers for a move, and for a reference move beside it.
pub fn measure(
    project: &Project,
    id: &str,
    name: &str,
    reference: Option<&ReferenceMove>,
) -> Result<Value> {
    // Ours from how the file is keyed (`rig::measure`); a reference rig's from its keys, which
    // takes the player's Spine reader.
    let moves: Vec<_> = crate::anim::read_moves(project, id)
        .into_iter()
        .filter(|m| !m.data.is_null())
        .collect();
    let Some(ours) = moves.iter().find(|m| m.name == name) else {
        let names: Vec<&str> = moves.iter().map(|m| m.name.as_str()).collect();
        return Err(Error::Invalid(format!(
            "no move \"{name}\" (moves: {})",
            if names.is_empty() {
                "none yet".into()
            } else {
                names.join(", ")
            }
        )));
    };
    let mut out = Map::new();
    out.insert(
        "move".into(),
        json!(crate::rig::measure::measure_move(name, &ours.data)),
    );
    let mut extra = Map::new();
    if let Some(r) = reference {
        let json = crate::anim::reference_json(project, &r.rig)?;
        extra.insert(
            "reference".into(),
            json!({
                "json": json.to_string_lossy(),
                "rig": r.rig,
                "move": r.r#move,
            }),
        );
        let theirs = call(project, id, "measure", extra)?;
        out.insert("reference".into(), theirs);
    }
    Ok(Value::Object(out))
}

/// Bakes the game's copy of the rig (`<id>.rig.json`, [`shipped_rig_path`]): every move solved
/// into keys, the art packed onto one page, stamped with its sources ([`crate::game_rig`]). A
/// game on `@mosim/runtime` also gets the player copied into `.mosim/runtime/`; any other game
/// plays it with the character player that comes with its content loader.
pub fn bake(project: &Project, id: &str) -> Result<Baked> {
    let out = shipped_rig_path(project, id);
    if let Some(parent) = out.parent() {
        ensure_dir(parent)?;
    }
    remesh_missing(project, id)?;
    // A move whose file doesn't match the schema is not baked; the bake says why (doc 19, engine split).
    let invalid: Vec<BakeFailure> = crate::anim::read_moves(project, id)
        .into_iter()
        .filter_map(|m| {
            m.error.map(|e| BakeFailure {
                r#move: m.name,
                error: format!("not baked, the file doesn't match the move schema: {e}"),
            })
        })
        .collect();
    // Write beside it and rename, so the game never reads half a rig.
    let tmp = out.with_extension("json.mosim-tmp");
    let mut extra = Map::new();
    extra.insert("out".into(), json!(tmp.to_string_lossy()));
    if !invalid.is_empty() {
        let skip: Vec<&str> = invalid.iter().map(|f| f.r#move.as_str()).collect();
        extra.insert("skip".into(), json!(skip));
    }
    let mixes = mixes(project, id)?;
    if !mixes.is_empty() {
        let list: Vec<Value> = mixes
            .iter()
            .map(|(from, to, duration)| json!({ "from": from, "to": to, "duration": duration }))
            .collect();
        extra.insert("mixes".into(), Value::Array(list));
    }
    let raw = call(project, id, "bake", extra);
    let packed = raw.and_then(|raw| {
        let images: Vec<String> = decode(raw.get("images").cloned().unwrap_or(json!([])))?;
        let page = pack_page(&tmp, &character_dir(project, id), &images)?;
        Ok((raw, page))
    });
    let (raw, (bytes, atlas_bytes, size)) = match packed {
        Ok(v) => v,
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
    };
    let stamped = std::fs::read_to_string(&tmp)
        .map(|text| crate::game_rig::stamp(project, id, &text))
        .and_then(|text| std::fs::write(&tmp, text));
    if let Err(e) = stamped {
        let _ = std::fs::remove_file(&tmp);
        return Err(mosim_project::Error::io(&tmp, e).into());
    }
    std::fs::rename(&tmp, &out).map_err(|e| mosim_project::Error::io(&out, e))?;
    crate::game_rig::remember(project, id, &out)?;
    if mosim_project::init::uses_runtime(project.root()) {
        // The game needs the player for what was just baked; keep its copy there and current.
        crate::runtime_pkg::ensure(project)?;
    }
    Ok(Baked {
        path: project.relative(&out).unwrap_or_default(),
        bytes,
        atlas_bytes,
        atlas: size,
        moves: decode(raw.get("moves").cloned().unwrap_or(json!([])))?,
        failed: {
            let mut failed: Vec<BakeFailure> =
                decode(raw.get("failed").cloned().unwrap_or(json!([])))?;
            failed.extend(invalid);
            failed
        },
    })
}

/// Packs the pictures a baked rig draws onto one page (`rig::atlas`, free rectangles; shelves
/// if they don't fit under 4096 px) and writes the atlas into the rig file at the bake's marker.
/// Returns the file's bytes, the page's PNG bytes and the page size.
fn pack_page(rig: &Path, dir: &Path, images: &[String]) -> Result<(u64, u64, [u32; 2])> {
    use crate::rig::atlas;
    use base64::Engine as _;
    let mut pictures = Vec::with_capacity(images.len());
    for name in images {
        let rel = Path::new(name);
        if rel.is_absolute()
            || rel
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            continue;
        }
        if let Ok(img) = crate::rig::png::read(&dir.join(rel)) {
            pictures.push((name.clone(), img));
        }
    }
    let tight = atlas::Options {
        packing: atlas::Packing::MaxRects,
        ..atlas::Options::default()
    };
    let packed = atlas::pack(&pictures, &tight)
        .or_else(|| atlas::pack(&pictures, &atlas::Options::default()))
        .ok_or_else(|| Error::Invalid("the parts don't fit on one atlas page".into()))?;
    // The page holds the parts' own (straight alpha) pixels.
    let png = crate::rig::png::encode(&packed.page)?;
    let regions: Map<String, Value> = packed
        .regions
        .iter()
        .map(|(n, r)| (n.clone(), json!(r.shipped())))
        .collect();
    let value = json!({
        "width": packed.page.width,
        "height": packed.page.height,
        "image": format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&png)),
        "regions": regions,
    });
    let text = std::fs::read_to_string(rig).map_err(|e| mosim_project::Error::io(rig, e))?;
    let marker = "\"@mosim-atlas@\"";
    if !text.contains(marker) {
        return Err(Error::Invalid(
            "bad output from node: no atlas marker in the rig".into(),
        ));
    }
    let text = text.replacen(marker, &value.to_string(), 1);
    std::fs::write(rig, &text).map_err(|e| mosim_project::Error::io(rig, e))?;
    Ok((
        text.len() as u64,
        png.len() as u64,
        [packed.page.width, packed.page.height],
    ))
}

/// Mix times between moves from the character's `mixes.json` (none when there is no file),
/// checked against its moves (doc 19, engine split).
pub fn mixes(project: &Project, id: &str) -> Result<Vec<(String, String, f64)>> {
    let path = character_dir(project, id).join("mixes.json");
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let data: Value = mosim_project::fsutil::read_json(&path)
        .map_err(|e| Error::Invalid(format!("mixes.json: {e}")))?;
    let moves: Vec<String> = crate::anim::read_moves(project, id)
        .into_iter()
        .map(|m| m.name)
        .collect();
    crate::rig::controls::read_mixes(&data, &moves)
        .map_err(|e| Error::Invalid(format!("mixes.json: {e}")))
}

/// Gives bendy pieces that lost their mesh (a body rewritten by hand) a fresh one before a bake,
/// so they don't ship stiff (doc 19, engine split).
fn remesh_missing(project: &Project, id: &str) -> Result<()> {
    let dir = character_dir(project, id);
    let Ok(body) = mosim_project::fsutil::read_json::<Value>(&dir.join("body.json")) else {
        return Ok(());
    };
    let missing = crate::rig::mesh::unmeshed(&body);
    if missing.is_empty() {
        return Ok(());
    }
    let next = crate::rig::mesh::remesh_dir(&dir, &body);
    let still = crate::rig::mesh::unmeshed(&next);
    tracing::info!(
        id,
        remeshed = missing.len() - still.len(),
        "bendy pieces remeshed before bake"
    );
    if !still.is_empty() {
        return Err(Error::Invalid(format!(
            "bendy pieces without a mesh (their part picture is missing or empty): {}",
            still.join(", ")
        )));
    }
    crate::anim::save_body(project, id, &next)?;
    Ok(())
}

/// The guide the art agent draws parts from: a canvas-sized picture of where every piece sits (or the
/// template's stance as a stick figure when there are no parts yet) and its key, one line each.
/// With `outfit`, the lines say where that outfit's parts go and how to register them.
pub fn parts_guide(project: &Project, id: &str, outfit: Option<&str>) -> Result<Rendered> {
    let dir = render_dir(project, id);
    ensure_dir(&dir)?;
    let out = dir.join(match outfit {
        Some(o) => format!("guide-{o}.png"),
        None => "guide.png".to_owned(),
    });
    let mut extra = Map::new();
    if let Some(o) = outfit {
        check_outfit_name(o)?;
        extra.insert("outfit".into(), json!(o));
    }
    extra.insert("out".into(), json!(out.to_string_lossy()));
    decode(call(project, id, "parts", extra)?)
}

/// One finding about an outfit (`runtime/src/core/rig/outfit.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutfitIssue {
    /// `outfit.size`, `outfit.fit`, `outfit.look`…
    pub code: String,
    pub outfit: String,
    #[serde(default)]
    pub target: Option<String>,
    pub message: String,
}

/// What registering an outfit did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutfitAdded {
    pub notes: Vec<String>,
    pub issues: Vec<OutfitIssue>,
}

/// How to register an outfit: new pieces' joints, tints and dangles it brings.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OutfitOptions {
    /// New piece → joint (otherwise the joint of the piece it covers most).
    pub on: Vec<(String, String)>,
    /// Piece (or `*`) → `#rrggbb`.
    pub tints: Vec<(String, String)>,
    pub dangles: Vec<String>,
}

fn check_outfit_name(name: &str) -> Result<()> {
    if crate::anim::is_outfit_name(name) {
        Ok(())
    } else {
        Err(Error::Invalid(format!(
            "{name:?} is not an outfit name (lowercase letters, digits and _)"
        )))
    }
}

/// Registers `parts/<name>/*.png` as an outfit in `body.json` (schema-checked) and returns what
/// it did and the outfit's checks. A registered character is re-baked by the daemon when its
/// folder goes quiet, like any other edit.
pub fn outfit(
    project: &Project,
    id: &str,
    name: &str,
    options: &OutfitOptions,
) -> Result<OutfitAdded> {
    check_outfit_name(name)?;
    let pairs = |list: &[(String, String)]| {
        Value::Object(
            list.iter()
                .map(|(k, v)| (k.clone(), json!(v)))
                .collect::<Map<String, Value>>(),
        )
    };
    let mut extra = Map::new();
    extra.insert("name".into(), json!(name));
    if !options.on.is_empty() {
        extra.insert("on".into(), pairs(&options.on));
    }
    if !options.tints.is_empty() {
        extra.insert("tints".into(), pairs(&options.tints));
    }
    if !options.dangles.is_empty() {
        extra.insert("dangles".into(), json!(options.dangles));
    }
    let raw = call(project, id, "outfit", extra)?;
    let body = raw
        .get("body")
        .ok_or_else(|| Error::Invalid("bad output from node: no body".into()))?;
    crate::anim::save_body(project, id, body)?;
    Ok(OutfitAdded {
        notes: decode(raw.get("notes").cloned().unwrap_or(json!([])))?,
        issues: decode(raw.get("issues").cloned().unwrap_or(json!([])))?,
    })
}

// ── character pipeline (doc 20) ───────────────────────────────────────────

/// Measures the style card from a character's master painting (`master.png` by default) and
/// writes it to `.mosim/characters/<id>/style.json`. Every later sheet is checked against it.
pub fn style(project: &Project, id: &str, image: Option<&str>) -> Result<Value> {
    template_of(project, id)?;
    let dir = character_dir(project, id);
    let img = read_png(&in_dir(&dir, image.unwrap_or("master.png")))?;
    let card = crate::rig::style::style_of(&img);
    let value = serde_json::to_value(&card).map_err(|e| Error::Invalid(e.to_string()))?;
    let path = dir.join("style.json");
    mosim_project::fsutil::write_atomic(
        &path,
        mosim_project::fsutil::format_json(&value).as_bytes(),
    )?;
    Ok(value)
}

/// How far an image (character-relative or absolute) drifts from the style card.
pub fn drift(project: &Project, id: &str, image: &str, scale: Option<f64>) -> Result<Value> {
    template_of(project, id)?;
    let dir = character_dir(project, id);
    let path = dir.join("style.json");
    if !path.is_file() {
        return Err(Error::NotFound(format!(
            "style.json: run mosim anim style {id} on the master first"
        )));
    }
    let card: crate::rig::style::StyleCard = mosim_project::fsutil::read_json(&path)?;
    let img = read_png(&in_dir(&dir, image))?;
    let d = crate::rig::style::drift_of(&card, &img, scale.unwrap_or(1.0));
    serde_json::to_value(&d).map_err(|e| Error::Invalid(e.to_string()))
}

/// Removes the flat background an image was drawn on (the corner colour, or `color`). Only the
/// background connected to the border goes unless `all`.
pub fn key_out(
    project: &Project,
    id: &str,
    image: &str,
    out: &str,
    color: Option<&str>,
    all: bool,
) -> Result<Value> {
    template_of(project, id)?;
    let dir = character_dir(project, id);
    key_picture(&in_dir(&dir, image), &in_dir(&dir, out), color, all)
}

/// Removes the flat background of any image (absolute paths), no character needed: art that
/// came back from the art agent without alpha. Writes `out` (which may be `image` itself).
pub fn key_file(image: &Path, out: &Path) -> Result<Value> {
    key_picture(image, out, None, false)
}

fn key_picture(image: &Path, out: &Path, color: Option<&str>, all: bool) -> Result<Value> {
    let img = read_png(image)?;
    let key = color.map(crate::rig::style::hex_rgb);
    let r = crate::rig::style::key_out(&img, key, 40.0, 110.0, !all);
    if let Some(parent) = out.parent() {
        ensure_dir(parent)?;
    }
    crate::rig::png::write(out, &r.image)?;
    Ok(json!({
        "out": out.to_string_lossy(),
        "key": r.key,
        "removed": (r.removed * 1000.0).round() / 1000.0,
    }))
}

/// A character-relative or absolute path.
fn in_dir(dir: &Path, path: &str) -> PathBuf {
    let p = Path::new(path);
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        dir.join(p)
    }
}

fn read_png(path: &Path) -> Result<crate::rig::png::Bitmap> {
    crate::rig::png::read(path)
}

/// A template's look family by name, or why not.
fn look_family(template: &Value, family: &str) -> Result<crate::rig::looksheet::LookFamily> {
    let families: Vec<crate::rig::looksheet::LookFamily> = template
        .get("lookSheets")
        .cloned()
        .map(serde_json::from_value)
        .transpose()
        .map_err(|e| Error::Invalid(format!("the template's lookSheets: {e}")))?
        .unwrap_or_default();
    families
        .iter()
        .find(|f| f.name == family)
        .cloned()
        .ok_or_else(|| {
            let names: Vec<&str> = families.iter().map(|f| f.name.as_str()).collect();
            Error::NotFound(format!(
                "no look family \"{family}\" in {} (families: {})",
                template.get("id").and_then(Value::as_str).unwrap_or("?"),
                if names.is_empty() {
                    "none".to_owned()
                } else {
                    names.join(", ")
                }
            ))
        })
}

/// The guide for one look family (`hands`, `forearms`, `faces`): a sheet-sized grid with each
/// piece faint where its looks go, plus the layout `cut` reads back
/// (`.mosim/local/anim/<id>/looks-<family>.png` and `.json`). Runs in the Rust builder.
pub fn looks_guide(
    project: &Project,
    id: &str,
    family: &str,
    all: bool,
    looks: &[String],
) -> Result<Value> {
    let template = template_of(project, id)?;
    let f = look_family(&template, family)?;
    let cdir = character_dir(project, id);
    let body: Value = mosim_project::fsutil::read_json(&cdir.join("body.json"))?;
    let images = crate::rig::mesh::piece_bitmaps(&cdir, &body);
    let layout = crate::rig::looksheet::layout(&body, &f, &images, all, looks);
    let about = f.about.clone().unwrap_or_default();
    if layout.cells.is_empty() {
        return Ok(json!({ "out": null, "layout": null, "cells": [], "about": about }));
    }
    let dir = render_dir(project, id);
    ensure_dir(&dir)?;
    let out = dir.join(format!("looks-{family}.png"));
    let guide = crate::rig::looksheet::guide(&layout, &body, &images);
    write_picture(&out, &crate::rig::scene::straight(&guide))?;
    let layout_path = dir.join(format!("looks-{family}.json"));
    let layout_json = serde_json::to_value(&layout).map_err(|e| Error::Invalid(e.to_string()))?;
    mosim_project::fsutil::write_atomic(
        &layout_path,
        mosim_project::fsutil::format_json(&layout_json).as_bytes(),
    )?;
    Ok(json!({
        "out": out.to_string_lossy(),
        "layout": layout_path.to_string_lossy(),
        "size": layout.size,
        "cells": crate::rig::looksheet::key(&layout),
        "about": about,
    }))
}

/// Cuts a drawn look sheet back into `parts/<piece>--<look>.png` in place, registers the looks
/// on the body (schema-checked) and returns one check per cell. Runs in the Rust builder.
pub fn cut(project: &Project, id: &str, sheet: &Path, family: &str) -> Result<Value> {
    let layout_path = render_dir(project, id).join(format!("looks-{family}.json"));
    if !layout_path.is_file() {
        return Err(Error::NotFound(format!(
            "the {family} layout: run mosim anim looks {id} {family} first"
        )));
    }
    template_of(project, id)?;
    let dir = character_dir(project, id);
    let layout: crate::rig::looksheet::LookSheetLayout =
        mosim_project::fsutil::read_json(&layout_path)?;
    let body: Value = mosim_project::fsutil::read_json(&dir.join("body.json"))?;
    let images = crate::rig::mesh::piece_bitmaps(&dir, &body);
    let sheet = read_png(&in_dir(&dir, &sheet.to_string_lossy()))?;
    let card: Option<crate::rig::style::StyleCard> =
        mosim_project::fsutil::read_json(&dir.join("style.json")).ok();
    let r = crate::rig::looksheet::cut(&layout, &sheet, &body, &images, card.as_ref());
    for (rel, img) in &r.files {
        write_picture(&dir.join(rel), img)?;
    }
    crate::anim::save_body(project, id, &r.body)?;
    Ok(json!({
        "checks": r.checks,
        "files": r.files.iter().map(|(rel, _)| rel).collect::<Vec<_>>(),
    }))
}

/// Long, thin pieces that should dangle, and the pieces looked at and left out (with why);
/// `apply` adds them (remeshed) to the body. Runs in the Rust builder (`rig::dangles`).
pub fn dangles(project: &Project, id: &str, apply: bool) -> Result<Value> {
    template_of(project, id)?;
    let dir = character_dir(project, id);
    let body: Value = mosim_project::fsutil::read_json(&dir.join("body.json"))?;
    let images = crate::rig::mesh::piece_bitmaps(&dir, &body);
    let found =
        crate::rig::dangles::suggest(&body, &images, crate::rig::dangles::Options::default());
    if apply && !found.suggestions.is_empty() {
        let next = crate::rig::dangles::with_dangles(&body, &found.suggestions);
        crate::anim::save_body(project, id, &crate::rig::mesh::remesh(&next, &images))?;
    }
    serde_json::to_value(&found).map_err(|e| Error::Invalid(e.to_string()))
}

/// Meshes one bendy piece over `bones` (any chain or set of joints, doc 19, engine split) at a
/// `density`, saves the body and returns the mesh's numbers: vertices, triangles, joints per
/// vertex (most and mean) and the vertices each joint pulls on. A hand-painted mesh is kept.
pub fn mesh(
    project: &Project,
    id: &str,
    piece: &str,
    bones: Option<&[String]>,
    density: Option<f64>,
) -> Result<Value> {
    template_of(project, id)?;
    let dir = character_dir(project, id);
    let mut body: Value = mosim_project::fsutil::read_json(&dir.join("body.json"))?;
    let known: std::collections::HashSet<String> = body["joints"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|j| j["name"].as_str().map(str::to_owned))
        .chain(
            body["dangles"]
                .as_array()
                .into_iter()
                .flatten()
                .flat_map(|d| {
                    let n = d["joints"].as_u64().unwrap_or(3);
                    let name = d["name"].as_str().unwrap_or_default().to_owned();
                    (1..=n).map(move |i| format!("{name}.{i}"))
                }),
        )
        .collect();
    let Some(p) = body["pieces"]
        .as_array_mut()
        .and_then(|l| l.iter_mut().find(|p| p["name"] == piece))
    else {
        return Err(Error::NotFound(format!("piece {piece} in {id}")));
    };
    if let Some(bones) = bones {
        if let Some(bad) = bones.iter().find(|b| !known.contains(*b)) {
            return Err(Error::Invalid(format!("no joint {bad} in the body")));
        }
        if bones.len() < 2 {
            return Err(Error::Invalid("--bones needs two or more joints".into()));
        }
        p["bones"] = json!(bones);
    }
    if let Some(d) = density {
        if !(d > 0.0 && d <= 4.0) {
            return Err(Error::Invalid("--density is above 0 and at most 4".into()));
        }
        p["density"] = json!(d);
    }
    let painted = p.pointer("/mesh/painted") == Some(&json!(true));
    if !painted && let Some(o) = p.as_object_mut() {
        o.shift_remove("mesh");
    }
    if !crate::rig::mesh::is_bendy(
        &body,
        &body["pieces"]
            .as_array()
            .and_then(|l| l.iter().find(|p| p["name"] == piece))
            .cloned()
            .unwrap_or_default(),
    ) {
        return Err(Error::Invalid(format!(
            "{piece} doesn't bend: give it --bones (two or more joints), a `to` joint or a dangle"
        )));
    }
    let next = crate::rig::mesh::remesh_dir(&dir, &body);
    crate::anim::save_body(project, id, &next)?;
    let p = next["pieces"]
        .as_array()
        .and_then(|l| l.iter().find(|p| p["name"] == piece))
        .cloned()
        .unwrap_or_default();
    let Some(m) = p.get("mesh") else {
        return Err(Error::Invalid(format!(
            "{piece}: no mesh (its picture is missing or empty)"
        )));
    };
    let weights: Vec<Vec<(String, f64)>> =
        serde_json::from_value(m["weights"].clone()).unwrap_or_default();
    let mut pulls: Vec<(String, usize)> = Vec::new();
    for w in &weights {
        for (j, x) in w {
            if *x <= 0.0 {
                continue;
            }
            match pulls.iter_mut().find(|e| &e.0 == j) {
                Some(e) => e.1 += 1,
                None => pulls.push((j.clone(), 1)),
            }
        }
    }
    let count = weights.len().max(1);
    #[allow(clippy::cast_precision_loss)]
    let mean = weights.iter().map(Vec::len).sum::<usize>() as f64 / count as f64;
    Ok(json!({
        "piece": piece,
        "bones": crate::rig::mesh::segments_for(&next, &p).iter().map(|s| s.joint.clone()).collect::<Vec<_>>(),
        "vertices": weights.len(),
        "triangles": m["triangles"].as_array().map_or(0, |t| t.len() / 3),
        "hull": m["hull"],
        "maxPerVertex": weights.iter().map(Vec::len).max().unwrap_or(0),
        "meanPerVertex": (mean * 100.0).round() / 100.0,
        "pulls": pulls.into_iter().map(|(j, n)| json!([j, n])).collect::<Vec<_>>(),
        "painted": painted,
    }))
}

/// How to read a keypoint track.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TrackOptions {
    pub kind: Option<String>,
    pub mirror: bool,
    pub swap: bool,
    pub snap: bool,
    pub max_poses: Option<u32>,
}

/// Blocks a move from a keypoint track (`mosim art track` output, COCO-17 names) and saves it
/// as `moves/<name>.move.json`. Returns the key poses and notes.
pub fn track(
    project: &Project,
    id: &str,
    keypoints: &Path,
    name: &str,
    options: &TrackOptions,
) -> Result<Value> {
    if !crate::anim::is_move_name(name) {
        return Err(Error::Invalid(format!("{name:?} is not a move name")));
    }
    let mut opts = Map::new();
    opts.insert("name".into(), json!(name));
    if let Some(k) = &options.kind {
        opts.insert("kind".into(), json!(k));
    }
    opts.insert("mirror".into(), json!(options.mirror));
    opts.insert("swap".into(), json!(options.swap));
    opts.insert("snap".into(), json!(options.snap));
    if let Some(m) = options.max_poses {
        opts.insert("maxPoses".into(), json!(m));
    }
    let mut extra = Map::new();
    extra.insert("keypoints".into(), json!(keypoints.to_string_lossy()));
    extra.insert("options".into(), Value::Object(opts));
    let mut raw = call(project, id, "track", extra)?;
    let data = raw
        .get("move")
        .cloned()
        .ok_or_else(|| Error::Invalid("bad output from node: no move".into()))?;
    crate::anim::save_move(project, id, name, &data, None)?;
    if let Some(obj) = raw.as_object_mut() {
        obj.remove("move");
    }
    Ok(raw)
}

/// Writes one move per skill table row (base moves from the character, else the library for its
/// template). Returns the names written and the rows skipped.
pub fn skills(project: &Project, id: &str, table: &Path) -> Result<Value> {
    let template = template_of(project, id)?;
    let tid = template
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("humanoid");
    let library: Vec<Value> = crate::anim::library()
        .moves
        .into_iter()
        .filter(|m| m.template == tid)
        .map(|m| {
            let mut data = m.data;
            if let Some(obj) = data.as_object_mut() {
                obj.insert("name".into(), json!(m.name));
            }
            data
        })
        .collect();
    let mut extra = Map::new();
    extra.insert("table".into(), json!(table.to_string_lossy()));
    extra.insert("library".into(), json!(library));
    let raw = call(project, id, "skills", extra)?;
    let mut written = Vec::new();
    for m in raw
        .get("moves")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(name) = m.get("name").and_then(Value::as_str) else {
            continue;
        };
        crate::anim::save_move(project, id, name, m, None)?;
        written.push(name.to_owned());
    }
    Ok(json!({ "written": written, "skipped": raw.get("skipped").cloned().unwrap_or(json!([])) }))
}

// ── scene (doc 19, Parts) ─────────────────────────────────────────────────

/// What applying a scene to the rig did.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SceneApplied {
    /// Pieces whose `parts/<piece>.png` was written again.
    pub written: Vec<String>,
    /// Pieces the scene dropped (their part file and body piece went).
    pub removed: Vec<String>,
    /// Placed pieces that couldn't join the body, with why.
    pub skipped: Vec<String>,
}

/// One piece in the stack check.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AssembledPiece {
    pub name: String,
    /// Opaque canvas pixels.
    pub area: u32,
    /// Share of them where the master is empty.
    pub outside: f64,
    /// Mean colour difference (0..255) from the master where it is on top.
    pub colour: f64,
}

/// The stack check: every shown piece stacked and compared with the master.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SceneAssembled {
    /// The picture (red: master not covered, blue: spill past the master); project-relative
    /// from the RPC, absolute from the CLI.
    pub out: String,
    /// Share of the master's silhouette no piece covers.
    pub holes: f64,
    /// Share of the stack outside the master.
    pub spill: f64,
    /// Most outside first.
    pub pieces: Vec<AssembledPiece>,
}

/// The lift test: a limb turned around its joint, red where nothing shows behind it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SceneLifted {
    pub out: String,
    pub moved: Vec<String>,
    pub pivot: [f64; 2],
    /// Pixels that showed before and show nothing after.
    pub holes: u32,
    /// Bounds of the holes (x, y, w, h).
    pub r#box: Option<[f64; 4]>,
    /// Why the pivot may be wrong (the body isn't fitted there yet).
    #[serde(default)]
    pub note: Option<String>,
}

/// Checks the piece plan and writes its guide (the master faint, each outline in its colour):
/// `{ out, key, issues }`.
pub fn scene_plan(project: &Project, id: &str) -> Result<Value> {
    let w = scene_work(project, id)?;
    let template = template_of(project, id)?;
    let master_path = w.master_path();
    let master = master_path
        .is_file()
        .then(|| read_png(&master_path))
        .transpose()?;
    let r = crate::rig::scene::plan_guide(
        master.as_ref(),
        w.size,
        &w.scene.pieces,
        w.body.as_ref(),
        &template,
    );
    let dir = render_dir(project, id);
    let out = dir.join("plan.png");
    write_picture(&out, &r.image)?;
    Ok(json!({ "out": out.to_string_lossy(), "key": r.key, "issues": r.issues }))
}

/// The scene, its canvas, the body and the character folder, for the scene's image work.
struct SceneWork {
    dir: PathBuf,
    scene: crate::scene::Scene,
    body: Option<Value>,
    size: [u32; 2],
}

fn scene_work(project: &Project, id: &str) -> Result<SceneWork> {
    template_of(project, id)?;
    let dir = character_dir(project, id);
    let scene = crate::scene::read(project, id)?
        .ok_or_else(|| Error::NotFound("scene.json: write the piece plan first".into()))?;
    let body: Option<Value> = mosim_project::fsutil::read_json(&dir.join("body.json")).ok();
    let canvas = scene
        .canvas
        .or_else(|| {
            let c = body.as_ref()?.get("canvas")?.as_array()?;
            Some([c.first()?.as_f64()?, c.get(1)?.as_f64()?])
        })
        .unwrap_or([1024.0, 1024.0]);
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let size = [canvas[0].max(1.0) as u32, canvas[1].max(1.0) as u32];
    Ok(SceneWork {
        dir,
        scene,
        body,
        size,
    })
}

impl SceneWork {
    fn master_path(&self) -> PathBuf {
        self.dir
            .join(self.scene.reference.as_deref().unwrap_or("master.png"))
    }

    fn master(&self) -> Result<crate::rig::png::Bitmap> {
        let path = self.master_path();
        if !path.is_file() {
            return Err(Error::NotFound(format!(
                "{}: the master comes first",
                self.scene.reference.as_deref().unwrap_or("master.png")
            )));
        }
        read_png(&path)
    }

    /// The next free `scene/pieces/<name>[-n].png`, so a redraw never overwrites the one before.
    fn next_piece_file(&self, name: &str) -> String {
        (1..=u32::MAX)
            .map(|n| {
                if n == 1 {
                    format!("scene/pieces/{name}.png")
                } else {
                    format!("scene/pieces/{name}-{n}.png")
                }
            })
            .find(|rel| !self.dir.join(rel).exists())
            .unwrap_or_default()
    }

    /// Every placed, shown-or-hidden piece whose picture is there, with the picture.
    fn placed(&self) -> Vec<(usize, crate::rig::png::Bitmap)> {
        self.scene
            .pieces
            .iter()
            .enumerate()
            .filter(|(_, p)| crate::rig::scene::placement_of(p).is_some())
            .filter_map(|(i, p)| {
                let img = read_png(&self.dir.join(p.image.as_deref()?)).ok()?;
                Some((i, img))
            })
            .collect()
    }
}

fn write_picture(path: &Path, img: &crate::rig::png::Bitmap) -> Result<()> {
    if let Some(parent) = path.parent() {
        ensure_dir(parent)?;
    }
    crate::rig::png::write(path, img)?;
    Ok(())
}

fn set_placement(p: &mut crate::scene::ScenePiece, t: &crate::rig::scene::Placement) {
    p.x = Some(t.x);
    p.y = Some(t.y);
    p.scale = Some(t.scale);
    p.rotate = Some(t.rotate);
    p.flip = Some(t.flip);
}

/// Cuts a tight crop per piece (`scene/crops/<piece>.png`, the crop saved on the piece) for the art agent,
/// and cuts `make: cut` pieces straight from the master and places them. `only` limits it to
/// some pieces. `{ crops: [{ name, file }], cut, issues }`. Runs in the Rust builder.
pub fn scene_crops(project: &Project, id: &str, only: &[String]) -> Result<Value> {
    let mut w = scene_work(project, id)?;
    let master = w.master()?;
    let mut crops = Vec::new();
    let mut cut = Vec::new();
    let mut issues = Vec::new();
    for i in 0..w.scene.pieces.len() {
        let name = w.scene.pieces[i].name.clone();
        if !only.is_empty() && !only.contains(&name) {
            continue;
        }
        if w.scene.pieces[i].make.as_deref() == Some("cut") {
            match crate::rig::scene::cut_piece(&master, w.size, &w.scene.pieces[i]) {
                Ok((img, t)) => {
                    let rel = w.next_piece_file(&name);
                    write_picture(&w.dir.join(&rel), &img)?;
                    let p = &mut w.scene.pieces[i];
                    if let Some(old) = p.image.take() {
                        p.previous = Some(old);
                    }
                    p.image = Some(rel);
                    set_placement(p, &t);
                    cut.push(name);
                }
                Err(e) => issues.push(e),
            }
        } else {
            let frame = crate::rig::scene::FRAME;
            match crate::rig::scene::crop_piece(
                &master,
                w.size,
                &w.scene.pieces[i],
                frame,
                crate::rig::scene::MARGIN,
            ) {
                Ok((img, crop)) => {
                    let file = w.dir.join(format!("scene/crops/{name}.png"));
                    write_picture(&file, &img)?;
                    w.scene.pieces[i].crop = Some(crop);
                    crops.push(json!({ "name": name, "file": file.to_string_lossy() }));
                }
                Err(e) => issues.push(e),
            }
        }
    }
    for name in only {
        if !w.scene.pieces.iter().any(|p| &p.name == name) {
            issues.push(format!("no piece {name} in the plan"));
        }
    }
    crate::scene::save(project, id, &w.scene)?;
    let mut raw = json!({ "crops": crops, "cut": cut, "issues": issues });
    if !cut.is_empty() {
        let applied = scene_apply(project, id)?;
        raw["applied"] = json!(applied);
    }
    Ok(raw)
}

#[allow(clippy::many_single_char_names)]
/// Places drawn pieces (`<piece>.png`, any size) by their crop, keeping the picture before as
/// `previous`, then applies the scene to the rig. `{ placed: [{ name, image, note }], issues,
/// applied }`. Runs in the Rust builder.
pub fn scene_place(project: &Project, id: &str, files: &[PathBuf], key: bool) -> Result<Value> {
    let mut w = scene_work(project, id)?;
    let mut placed = Vec::new();
    let mut issues = Vec::new();
    for file in files {
        let base = file
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let stem = base
            .strip_suffix(".png")
            .or_else(|| base.strip_suffix(".PNG"))
            .unwrap_or(&base);
        let name = stem.strip_suffix("-alpha").unwrap_or(stem).to_owned();
        let Some(i) = w.scene.pieces.iter().position(|p| p.name == name) else {
            issues.push(format!(
                "{base}: no piece {name} in the scene (add it to the plan)"
            ));
            continue;
        };
        let mut img = read_png(file)?;
        if key {
            img = crate::rig::style::key_out(&img, None, 40.0, 110.0, true).image;
        }
        let rel = w.next_piece_file(&name);
        write_picture(&w.dir.join(&rel), &img)?;
        let size = w.size;
        let p = &mut w.scene.pieces[i];
        let mut note = None;
        if let Some(crop) = &p.crop {
            let (t, n) = crate::rig::scene::place_from_crop(crop, img.width, img.height);
            set_placement(p, &t);
            note = n;
        } else if crate::rig::scene::placement_of(p).is_none() {
            let (cw, ch) = (f64::from(size[0]), f64::from(size[1]));
            let scale = 1f64
                .min(cw / f64::from(img.width))
                .min(ch / f64::from(img.height));
            set_placement(
                p,
                &crate::rig::scene::Placement {
                    x: cw / 2.0,
                    y: ch / 2.0,
                    scale,
                    rotate: 0.0,
                    flip: false,
                },
            );
            note = Some("no crop: placed in the middle, move it in the Scene tab".to_owned());
        }
        if let Some(old) = p.image.take() {
            p.previous = Some(old);
        }
        p.image = Some(rel.clone());
        placed.push(json!({ "name": name, "image": rel, "note": note }));
    }
    crate::scene::save(project, id, &w.scene)?;
    let applied = scene_apply(project, id)?;
    Ok(json!({ "placed": placed, "issues": issues, "applied": applied }))
}

/// A file's size and modified time, to tell whether someone else wrote it since.
fn file_stamp(path: &Path) -> Option<Value> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis());
    Some(json!([meta.len(), mtime.to_string()]))
}

/// The scene's apply key for a piece: its picture, placement and the canvas.
fn scene_key(
    dir: &Path,
    image: &str,
    t: &crate::rig::scene::Placement,
    size: [u32; 2],
) -> Option<String> {
    let stamp = file_stamp(&dir.join(image))?;
    Some(json!([image, stamp[0], stamp[1], t, size]).to_string())
}

/// A piece's picture and placement: its own (`outfit` none) or its look in outfit `o`.
fn scene_picture(
    w: &SceneWork,
    name: &str,
    o: Option<usize>,
) -> Option<(String, crate::rig::scene::Placement)> {
    match o {
        None => {
            let p = w.scene.pieces.iter().find(|p| p.name == name)?;
            Some((p.image.clone()?, crate::rig::scene::placement_of(p)?))
        }
        Some(o) => {
            let l = w.scene.outfits.get(o)?.looks.get(name)?;
            let t = crate::rig::scene::Placement {
                x: l.x,
                y: l.y,
                scale: l.scale.unwrap_or(1.0),
                rotate: l.rotate.unwrap_or(0.0),
                flip: l.flip.unwrap_or(false),
            };
            Some((l.image.clone(), t))
        }
    }
}

/// Points a piece (or its look in outfit `o`) at picture `rel`, placed at `t` when given.
fn set_scene_picture(
    w: &mut SceneWork,
    name: &str,
    o: Option<usize>,
    rel: String,
    t: Option<&crate::rig::scene::Placement>,
) {
    match o {
        None => {
            if let Some(p) = w.scene.pieces.iter_mut().find(|p| p.name == name) {
                if let Some(t) = t {
                    set_placement(p, t);
                }
                p.previous = p.image.replace(rel);
            }
        }
        Some(o) => {
            if let Some(l) = w
                .scene
                .outfits
                .get_mut(o)
                .and_then(|x| x.looks.get_mut(name))
            {
                l.image = rel;
                if let Some(t) = t {
                    l.x = t.x;
                    l.y = t.y;
                    l.scale = Some(t.scale);
                    l.rotate = Some(t.rotate);
                    l.flip = Some(t.flip);
                }
            }
        }
    }
}

/// Copies `part` into `scene/pieces/` as the picture of a piece (or its look in outfit `o`);
/// `full` places it over the whole canvas (a part redrawn in place). Returns its new picture.
fn adopt_part(
    w: &mut SceneWork,
    name: &str,
    o: Option<usize>,
    part: &Path,
    full: bool,
) -> Result<String> {
    let stem = match o {
        None => name.to_owned(),
        Some(o) => format!("{name}-{}", w.scene.outfits[o].name),
    };
    let rel = w.next_piece_file(&stem);
    let img = read_png(part)?;
    write_picture(&w.dir.join(&rel), &img)?;
    let t = crate::rig::scene::Placement {
        x: f64::from(w.size[0]) / 2.0,
        y: f64::from(w.size[1]) / 2.0,
        scale: f64::from(w.size[0]) / f64::from(img.width.max(1)),
        rotate: 0.0,
        flip: false,
    };
    set_scene_picture(w, name, o, rel.clone(), full.then_some(&t));
    Ok(rel)
}

/// Writes the scene's placed pieces into `parts/` (only the ones that changed) and makes them the
/// body's pieces in the scene's order, then meshes the bendy ones. Each outfit's looks go to
/// `parts/<outfit>/<piece>.png` and into the body's outfit. A part written by someone else since
/// (an agent's redraw) wins: it becomes the scene's picture for that piece instead of being drawn
/// over. Runs in the Rust builder.
#[allow(clippy::too_many_lines)]
pub fn scene_apply(project: &Project, id: &str) -> Result<SceneApplied> {
    // One apply at a time: two at once each take the other's part writes for redraws.
    static APPLYING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = APPLYING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !crate::scene::path(project, id).is_file() {
        return Ok(SceneApplied::default());
    }
    let mut w = scene_work(project, id)?;
    if w.body.is_none() {
        return Err(Error::NotFound("body.json".into()));
    }
    let rdir = render_dir(project, id);
    ensure_dir(&rdir)?;
    let cache_path = rdir.join("scene-applied.json");
    let cache: Map<String, Value> =
        mosim_project::fsutil::read_json(&cache_path).unwrap_or_default();
    let mut next = Map::new();
    let mut changed = Vec::new();
    let mut adopted = false;
    // Every piece, then every outfit look (`<outfit>/<piece>` in the cache and under `parts/`).
    let mut jobs: Vec<(String, Option<usize>)> = w
        .scene
        .pieces
        .iter()
        .map(|p| (p.name.clone(), None))
        .collect();
    for (o, outfit) in w.scene.outfits.iter().enumerate() {
        for piece in outfit.looks.keys() {
            if w.scene.pieces.iter().any(|p| &p.name == piece) {
                jobs.push((piece.clone(), Some(o)));
            }
        }
    }
    for (name, o) in jobs {
        let key_name = match o {
            None => name.clone(),
            Some(o) => format!("{}/{name}", w.scene.outfits[o].name),
        };
        let out_rel = format!("parts/{key_name}.png");
        let out = w.dir.join(&out_rel);
        // A look still on its part file (an outfit registered from drawn parts) is copied into
        // the scene first, so writing the part never draws over its own picture.
        if o.is_some() && scene_picture(&w, &name, o).is_some_and(|(i, _)| i == out_rel) {
            adopt_part(&mut w, &name, o, &out, false)?;
            adopted = true;
        }
        let Some((image, t)) = scene_picture(&w, &name, o) else {
            continue;
        };
        let Some(key) = scene_key(&w.dir, &image, &t, w.size) else {
            continue;
        };
        // Old caches hold just the key; newer ones also the part file as last written.
        let (was_key, was_part) = match cache.get(&key_name) {
            Some(Value::String(k)) => (Some(k.as_str()), None),
            Some(v) => (v.get("key").and_then(Value::as_str), v.get("part")),
            None => (None, None),
        };
        let part_now = file_stamp(&out);
        if let (Some(was), Some(now)) = (was_part, &part_now) {
            if was != now {
                // The part was redrawn in place: take it into the scene, full canvas.
                let rel = adopt_part(&mut w, &name, o, &out, true)?;
                if let Some((_, t)) = scene_picture(&w, &name, o) {
                    if let Some(key) = scene_key(&w.dir, &rel, &t, w.size) {
                        next.insert(key_name, json!({ "key": key, "part": now }));
                    }
                }
                adopted = true;
                continue;
            }
        }
        if was_key == Some(key.as_str()) && part_now.is_some() {
            next.insert(key_name, json!({ "key": key, "part": part_now }));
            continue;
        }
        let img = read_png(&w.dir.join(&image))?;
        write_picture(&out, &crate::rig::scene::render_piece(w.size, &img, &t))?;
        next.insert(
            key_name.clone(),
            json!({ "key": key, "part": file_stamp(&out) }),
        );
        if o.is_none() {
            changed.push(name);
        }
    }
    if adopted {
        crate::scene::save(project, id, &w.scene)?;
    }
    let mut removed = Vec::new();
    for name in cache.keys() {
        if next.contains_key(name) {
            continue;
        }
        let _ = std::fs::remove_file(w.dir.join("parts").join(format!("{name}.png")));
        removed.push(name.clone());
    }
    let template = template_of(project, id)?;
    let managed: Vec<String> = cache.keys().cloned().collect();
    let (body, skipped) = crate::rig::scene::apply_to_body(
        w.body.as_ref().unwrap_or(&Value::Null),
        &w.scene.pieces,
        &template,
        &managed,
        &changed,
    );
    let body = crate::rig::scene::outfits_to_body(&body, &w.scene.outfits, &managed, &next);
    let body = crate::rig::mesh::remesh_dir(&w.dir, &body);
    // Unchanged bodies aren't written, so a watcher-run apply doesn't re-bake for nothing.
    if w.body.as_ref() != Some(&body) {
        crate::anim::save_body(project, id, &body)?;
    }
    mosim_project::fsutil::write_atomic(
        &cache_path,
        mosim_project::fsutil::format_json(&Value::Object(next)).as_bytes(),
    )?;
    Ok(SceneApplied {
        written: changed,
        removed,
        skipped,
    })
}

/// The scene's placed pieces, each drawn where it sits on the canvas, into `out/<piece>.png` with
/// `out/order.json` (back to front), so `mosim rig build` starts from the latest scene. Empty (and
/// `out` gone) when the character has no placed scene pieces.
pub fn scene_layers(project: &Project, id: &str, out: &Path) -> Result<Vec<String>> {
    let _ = std::fs::remove_dir_all(out);
    if !crate::scene::path(project, id).is_file() {
        return Ok(Vec::new());
    }
    let w = scene_work(project, id)?;
    let mut order = Vec::new();
    for p in &w.scene.pieces {
        let Some((image, t)) = scene_picture(&w, &p.name, None) else {
            continue;
        };
        let img = read_png(&w.dir.join(&image))?;
        let path = out.join(format!("{}.png", p.name));
        write_picture(&path, &crate::rig::scene::render_piece(w.size, &img, &t))?;
        order.push(p.name.clone());
    }
    if !order.is_empty() {
        mosim_project::fsutil::write_atomic(
            &out.join("order.json"),
            mosim_project::fsutil::format_json(&json!({ "order": order })).as_bytes(),
        )?;
    }
    Ok(order)
}

/// After `mosim rig build` made the parts from the scene (`scene_layers`): the scene's pieces
/// count as applied (their parts are the build's meshes, drawn from those same pictures), then the
/// scene is applied for the rest (outfit looks, piece joints and order).
pub fn scene_rebuilt(project: &Project, id: &str) -> Result<SceneApplied> {
    let w = scene_work(project, id)?;
    let mut done = Map::new();
    for p in &w.scene.pieces {
        if let Some(key) = scene_picture(&w, &p.name, None)
            .and_then(|(image, t)| scene_key(&w.dir, &image, &t, w.size))
        {
            done.insert(p.name.clone(), json!(key));
        }
    }
    let rdir = render_dir(project, id);
    ensure_dir(&rdir)?;
    mosim_project::fsutil::write_atomic(
        &rdir.join("scene-applied.json"),
        mosim_project::fsutil::format_json(&Value::Object(done)).as_bytes(),
    )?;
    scene_apply(project, id)
}

/// The stack check (`.mosim/local/anim/<id>/assemble.png`). Runs in the Rust builder.
pub fn scene_assemble(project: &Project, id: &str) -> Result<SceneAssembled> {
    let w = scene_work(project, id)?;
    let master = w.master()?;
    let pics = w.placed();
    let placed: Vec<crate::rig::scene::Placed<'_>> = pics
        .iter()
        .map(|(i, image)| crate::rig::scene::Placed {
            piece: &w.scene.pieces[*i],
            image,
        })
        .collect();
    let r = crate::rig::scene::assemble(&master, w.size, &placed);
    let dir = render_dir(project, id);
    let out = dir.join("assemble.png");
    write_picture(&out, &r.image)?;
    Ok(SceneAssembled {
        out: out.to_string_lossy().into_owned(),
        holes: r.holes,
        spill: r.spill,
        pieces: r
            .pieces
            .into_iter()
            .map(|p| AssembledPiece {
                name: p.name,
                area: u32::try_from(p.area).unwrap_or(u32::MAX),
                outside: p.outside,
                colour: p.colour,
            })
            .collect(),
    })
}

/// The lift test for one piece (`.mosim/local/anim/<id>/lift-<piece>.png`). Runs in the Rust
/// builder.
pub fn scene_lift(project: &Project, id: &str, piece: &str, angle: f64) -> Result<SceneLifted> {
    let w = scene_work(project, id)?;
    if !w.scene.pieces.iter().any(|p| p.name == piece) {
        return Err(Error::NotFound(format!("piece {piece} in {id}'s scene")));
    }
    let pics = w.placed();
    let placed: Vec<crate::rig::scene::Placed<'_>> = pics
        .iter()
        .map(|(i, image)| crate::rig::scene::Placed {
            piece: &w.scene.pieces[*i],
            image,
        })
        .collect();
    let r = crate::rig::scene::lift(w.size, &placed, w.body.as_ref(), piece, angle)
        .map_err(Error::Invalid)?;
    let out = render_dir(project, id).join(format!("lift-{piece}.png"));
    write_picture(&out, &r.image)?;
    #[allow(clippy::cast_precision_loss)]
    Ok(SceneLifted {
        out: out.to_string_lossy().into_owned(),
        moved: r.moved,
        pivot: r.pivot,
        holes: u32::try_from(r.holes).unwrap_or(u32::MAX),
        r#box: r.bx.map(|b| b.map(|v| v as f64)),
        note: r.note,
    })
}
