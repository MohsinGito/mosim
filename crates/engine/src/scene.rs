//! A rigged character's scene (doc 19, Parts): `.mosim/characters/<id>/scene.json`, its pieces
//! placed over the master painting, shared by the agent (`mosim anim plan|crops|place|…`) and the
//! Animation tab's Scene editor. The agent plans the pieces (name, joint, outline, z order), gets
//! each drawn whole from a tight crop of the master and places it back by the crop; the user moves,
//! sizes, orders and comments; open comments are the agent's next requests. Applying a scene
//! writes the in-place `parts/<piece>.png` the body uses (`anim_tool::scene_apply`), so fitting,
//! moves and the bake read it like any other parts. When the user approves the scene, the
//! character's art is done.

use std::fmt::Write as _;
use std::path::PathBuf;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::error::{Error, Result};

/// Where a crop of the master sat: the frame's centre and the canvas pixels its side covers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SceneCrop {
    pub x: f64,
    pub y: f64,
    /// Canvas pixels the whole frame side covers, margin included.
    pub span: f64,
    /// The crop image's side in pixels.
    pub frame: u32,
}

/// One piece of the character, back to front in the scene's list.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScenePiece {
    pub name: String,
    /// The body joint it rides on (guessed from the name when absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub joint: Option<String>,
    /// `art` (the art agent draws it whole from a crop, the default) or `cut` (cut exactly from
    /// the master). The old name `codex` still reads as `art`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub make: Option<String>,
    /// Rough outline on the master, canvas pixels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub outline: Option<Vec<[f64; 2]>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub crop: Option<SceneCrop>,
    /// Character-relative picture of the piece as drawn (`scene/pieces/arm_f.png`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub image: Option<String>,
    /// The picture before the last redraw.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub previous: Option<String>,
    /// Centre on the canvas.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub y: Option<f64>,
    /// Canvas pixels per image pixel.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scale: Option<f64>,
    /// Degrees, clockwise on screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rotate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flip: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hidden: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub locked: Option<bool>,
    /// The outfit it belongs to (a hat the knight outfit adds): it only shows while that outfit
    /// is worn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub outfit: Option<String>,
}

impl ScenePiece {
    /// How the piece is made: `art` (the default; `codex` is its old name) or what the plan says.
    #[must_use]
    pub fn make_kind(&self) -> &str {
        match self.make.as_deref() {
            None | Some("codex") => "art",
            Some(other) => other,
        }
    }

    fn placed(&self) -> bool {
        self.image.is_some() && self.x.is_some() && self.y.is_some()
    }
}

/// A comment pinned on a piece or a spot.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SceneComment {
    pub id: String,
    /// The piece it is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub piece: Option<String>,
    /// A spot on the canvas.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub at: Option<[f64; 2]>,
    pub text: String,
    /// `user` or `agent`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub done: Option<bool>,
    /// What the agent did about it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reply: Option<String>,
}

impl SceneComment {
    #[must_use]
    pub fn is_open(&self) -> bool {
        self.done != Some(true)
    }
}

/// Where a piece sits on another master's canvas.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScenePlacement {
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scale: Option<f64>,
    /// Degrees, clockwise on screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rotate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flip: Option<bool>,
}

/// Another master beside the main one: the character in another pose, angle or moment (a side
/// view, the wind-up of an attack, a hurt face), drawn in the master's style, with its own canvas
/// in the Scene tab. The pieces are the scene's own (same layers, same pictures); `pieces` is how
/// they are arranged over this master, a pose to build moves from. Pieces it doesn't list sit where
/// they do on the main canvas. Only the main canvas reaches the rig.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SceneMaster {
    /// Lowercase `snake_case`, unique in the scene (`side`, `slash_windup`).
    pub name: String,
    /// Character-relative picture (`masters/side.png`).
    pub image: String,
    /// What it shows and what it is for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    /// Piece name → where it sits on this master's canvas.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub pieces: std::collections::BTreeMap<String, ScenePlacement>,
}

/// A piece's picture and place in an outfit.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SceneLook {
    /// Character-relative picture (`scene/pieces/torso-e2.png`).
    pub image: String,
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scale: Option<f64>,
    /// Degrees, clockwise on screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rotate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flip: Option<bool>,
}

/// An outfit, worn over the base look: the pieces it redraws (`looks`) and the pieces only it has
/// (`outfit` on the piece). Applying the scene writes each look to `parts/<outfit>/<piece>.png`
/// and the outfit into `body.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SceneOutfit {
    /// Lowercase `snake_case`, unique in the scene (`knight`).
    pub name: String,
    /// Piece name → its picture and place in this outfit; pieces it doesn't list look as they do
    /// without it.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub looks: std::collections::BTreeMap<String, SceneLook>,
}

/// `scene.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Scene {
    /// The rig canvas (default: the body's).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub canvas: Option<[f64; 2]>,
    /// Character-relative picture shown grey underneath (default `master.png`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reference: Option<String>,
    /// More masters to animate from, beside the main one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub masters: Vec<SceneMaster>,
    /// Outfits, edited in the Scene tab like the base look.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub outfits: Vec<SceneOutfit>,
    /// Back to front.
    #[serde(default)]
    pub pieces: Vec<ScenePiece>,
    #[serde(default)]
    pub comments: Vec<SceneComment>,
    /// When the user approved it (ISO time); the character's art is done.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub approved: Option<String>,
}

impl Scene {
    pub fn open_comments(&self) -> impl Iterator<Item = &SceneComment> {
        self.comments.iter().filter(|c| c.is_open())
    }
}

fn dir(project: &Project, id: &str) -> PathBuf {
    project.meta_dir().join("characters").join(id)
}

#[must_use]
pub fn path(project: &Project, id: &str) -> PathBuf {
    dir(project, id).join("scene.json")
}

/// The scene, or `None` when the character has none yet.
pub fn read(project: &Project, id: &str) -> Result<Option<Scene>> {
    let p = path(project, id);
    if !p.is_file() {
        return Ok(None);
    }
    let v: Value = fsutil::read_json(&p)?;
    serde_json::from_value(v)
        .map(Some)
        .map_err(|e| Error::Invalid(format!("scene.json: {e}")))
}

fn need(project: &Project, id: &str) -> Result<Scene> {
    read(project, id)?.ok_or_else(|| {
        Error::NotFound(format!(
            "scene for {id} (write .mosim/characters/{id}/scene.json with the piece plan)"
        ))
    })
}

fn valid_piece_name(name: &str) -> bool {
    !name.is_empty()
        && name.split('_').all(|w| {
            !w.is_empty()
                && w.chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
}

/// What is wrong with a scene, one line each (empty when it can be saved).
#[must_use]
pub fn problems(scene: &Scene) -> Vec<String> {
    let mut out = Vec::new();
    let mut names = std::collections::HashSet::new();
    for p in &scene.pieces {
        if !valid_piece_name(&p.name) {
            out.push(format!(
                "piece {:?}: use lowercase snake_case (`--` is for looks)",
                p.name
            ));
        }
        if !names.insert(p.name.as_str()) {
            out.push(format!("piece {} is listed twice", p.name));
        }
        if p.scale.is_some_and(|s| !(s.is_finite() && s > 0.0)) {
            out.push(format!("piece {}: scale must be above 0", p.name));
        }
        let make = p.make_kind();
        if make != "art" && make != "cut" {
            out.push(format!("piece {}: make is art or cut, not {make}", p.name));
        }
    }
    let mut masters = std::collections::HashSet::new();
    for m in &scene.masters {
        if !valid_piece_name(&m.name) {
            out.push(format!("master {:?}: use lowercase snake_case", m.name));
        }
        if !masters.insert(m.name.as_str()) {
            out.push(format!("master {} is listed twice", m.name));
        }
        if m.image.is_empty() || m.image.contains("..") || m.image.starts_with('/') {
            out.push(format!(
                "master {}: image is a character-relative path",
                m.name
            ));
        }
        for (piece, at) in &m.pieces {
            if at.scale.is_some_and(|s| !(s.is_finite() && s > 0.0)) {
                out.push(format!("master {}: {piece} scale must be above 0", m.name));
            }
        }
    }
    let mut outfits = std::collections::HashSet::new();
    for o in &scene.outfits {
        if !valid_piece_name(&o.name) {
            out.push(format!("outfit {:?}: use lowercase snake_case", o.name));
        }
        if !outfits.insert(o.name.as_str()) {
            out.push(format!("outfit {} is listed twice", o.name));
        }
        for (piece, look) in &o.looks {
            if look.scale.is_some_and(|s| !(s.is_finite() && s > 0.0)) {
                out.push(format!("outfit {}: {piece} scale must be above 0", o.name));
            }
            if look.image.is_empty() || look.image.contains("..") || look.image.starts_with('/') {
                out.push(format!(
                    "outfit {}: {piece} image is a character-relative path",
                    o.name
                ));
            }
        }
    }
    let mut ids = std::collections::HashSet::new();
    for c in &scene.comments {
        if !ids.insert(c.id.as_str()) {
            out.push(format!("comment {} is listed twice", c.id));
        }
    }
    out
}

/// Saves `scene.json` (checked).
pub fn save(project: &Project, id: &str, scene: &Scene) -> Result<()> {
    if !dir(project, id).join("body.json").is_file() {
        return Err(Error::NotFound(format!("rigged character {id}")));
    }
    if let Some(first) = problems(scene).into_iter().next() {
        return Err(Error::Invalid(first));
    }
    // A master's arrangement keeps only pieces the scene still has.
    let mut scene = scene.clone();
    let names: std::collections::HashSet<String> =
        scene.pieces.iter().map(|p| p.name.clone()).collect();
    for m in &mut scene.masters {
        m.pieces.retain(|k, _| names.contains(k));
    }
    for o in &mut scene.outfits {
        o.looks.retain(|k, _| names.contains(k));
    }
    let v = serde_json::to_value(&scene).map_err(|e| Error::Invalid(e.to_string()))?;
    fsutil::write_atomic(&path(project, id), fsutil::format_json(&v).as_bytes())?;
    Ok(())
}

/// Writes a piece's picture as edited in the Scene tab (cropped, drawn on, erased) to the next free
/// `scene/pieces/<piece>-e<n>.png` and returns that character-relative path; the editor points the
/// piece at it in `scene.json`, so undo goes back to the picture before.
pub fn save_piece_image(project: &Project, id: &str, piece: &str, png: &[u8]) -> Result<String> {
    if !dir(project, id).join("body.json").is_file() {
        return Err(Error::NotFound(format!("rigged character {id}")));
    }
    if !valid_piece_name(piece) {
        return Err(Error::Invalid(format!(
            "piece {piece:?}: use lowercase snake_case"
        )));
    }
    if !png.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) {
        return Err(Error::Invalid(format!("{piece}: not a PNG")));
    }
    let base = dir(project, id);
    let mut n = 1;
    let rel = loop {
        let rel = format!("scene/pieces/{piece}-e{n}.png");
        if !base.join(&rel).exists() {
            break rel;
        }
        n += 1;
    };
    fsutil::write_atomic(&base.join(&rel), png)?;
    Ok(rel)
}

/// Adds a comment (by the agent from the CLI, or the user) and returns its id.
pub fn comment(
    project: &Project,
    id: &str,
    text: &str,
    piece: Option<&str>,
    at: Option<[f64; 2]>,
    by: &str,
) -> Result<String> {
    let mut scene = need(project, id)?;
    if let Some(p) = piece
        && !scene.pieces.iter().any(|x| x.name == p)
    {
        return Err(Error::NotFound(format!("piece {p} in {id}'s scene")));
    }
    let n = (1..=scene.comments.len() + 1)
        .find(|n| !scene.comments.iter().any(|c| c.id == format!("c{n}")))
        .unwrap_or(1);
    let cid = format!("c{n}");
    scene.comments.push(SceneComment {
        id: cid.clone(),
        piece: piece.map(str::to_owned),
        at,
        text: text.trim().to_owned(),
        by: Some(by.to_owned()),
        done: None,
        reply: None,
    });
    save(project, id, &scene)?;
    Ok(cid)
}

/// Marks a comment done, with what was done about it.
pub fn resolve(project: &Project, id: &str, comment: &str, reply: Option<&str>) -> Result<()> {
    let mut scene = need(project, id)?;
    let Some(c) = scene.comments.iter_mut().find(|c| c.id == comment) else {
        return Err(Error::NotFound(format!(
            "comment {comment} in {id}'s scene"
        )));
    };
    c.done = Some(true);
    if let Some(r) = reply.map(str::trim).filter(|r| !r.is_empty()) {
        c.reply = Some(r.to_owned());
    }
    save(project, id, &scene)
}

/// Adds another master: copies `file` to `masters/<name>.png` (replacing one of the same name)
/// and lists it in the scene with its note. Returns the character-relative path.
pub fn add_master(
    project: &Project,
    id: &str,
    name: &str,
    file: &std::path::Path,
    note: Option<&str>,
) -> Result<String> {
    let mut scene = need(project, id)?;
    if !valid_piece_name(name) {
        return Err(Error::Invalid(format!(
            "master {name:?}: use lowercase snake_case"
        )));
    }
    let png =
        std::fs::read(file).map_err(|e| Error::NotFound(format!("{}: {e}", file.display())))?;
    if !png.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) {
        return Err(Error::Invalid(format!("{}: not a PNG", file.display())));
    }
    let rel = format!("masters/{name}.png");
    fsutil::write_atomic(&dir(project, id).join(&rel), &png)?;
    let note = note
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(str::to_owned);
    match scene.masters.iter_mut().find(|m| m.name == name) {
        Some(m) => {
            m.image.clone_from(&rel);
            if note.is_some() {
                m.note = note;
            }
        }
        None => scene.masters.push(SceneMaster {
            name: name.to_owned(),
            image: rel.clone(),
            note,
            pieces: std::collections::BTreeMap::new(),
        }),
    }
    save(project, id, &scene)?;
    Ok(rel)
}

/// Takes a master off the scene's list (its picture stays).
pub fn remove_master(project: &Project, id: &str, name: &str) -> Result<()> {
    let mut scene = need(project, id)?;
    let before = scene.masters.len();
    scene.masters.retain(|m| m.name != name);
    if scene.masters.len() == before {
        return Err(Error::NotFound(format!("master {name} in {id}'s scene")));
    }
    save(project, id, &scene)
}

/// Measured size of each reference rig the project studies (bones, slots), to plan against.
fn reference_sizes(project: &Project) -> Vec<String> {
    crate::anim::references(project)
        .into_iter()
        .filter_map(|r| {
            let v: Value = fsutil::read_json(&project.root().join(&r.json)).ok()?;
            let count = |k: &str| v.get(k).and_then(Value::as_array).map_or(0, Vec::len);
            Some(format!(
                "{}/{}: {} bones, {} slots",
                r.source,
                r.name,
                count("bones"),
                count("slots")
            ))
        })
        .collect()
}

fn fmt(v: f64) -> String {
    let r = (v * 100.0).round() / 100.0;
    if r.fract() == 0.0 {
        format!("{r:.0}")
    } else {
        format!("{r}")
    }
}

/// `mosim anim scene <char>`: the scene in short lines, back to front, then the open comments.
#[allow(clippy::too_many_lines)]
pub fn text(project: &Project, id: &str) -> Result<String> {
    let scene = need(project, id)?;
    let mut out = Vec::new();
    let placed = scene.pieces.iter().filter(|p| p.placed()).count();
    out.push(format!(
        "{id}: {} pieces ({placed} placed), {} open comments, {}",
        scene.pieces.len(),
        scene.open_comments().count(),
        scene.approved.as_deref().map_or_else(
            || "not approved yet".to_owned(),
            |a| format!("approved {a}")
        ),
    ));
    out.push(format!(
        "master: {}",
        scene.reference.as_deref().unwrap_or("master.png")
    ));
    for m in &scene.masters {
        let note = m
            .note
            .as_deref()
            .map_or_else(String::new, |n| format!(": {n}"));
        out.push(format!(
            "master {} {} ({} of {} pieces arranged){note}",
            m.name,
            m.image,
            m.pieces.len(),
            scene.pieces.len()
        ));
    }
    for o in &scene.outfits {
        let own: Vec<&str> = scene
            .pieces
            .iter()
            .filter(|p| p.outfit.as_deref() == Some(o.name.as_str()))
            .map(|p| p.name.as_str())
            .collect();
        let looks: Vec<&str> = o.looks.keys().map(String::as_str).collect();
        out.push(format!(
            "outfit {}: redraws {}; adds {}",
            o.name,
            if looks.is_empty() {
                "-".to_owned()
            } else {
                looks.join(", ")
            },
            if own.is_empty() {
                "-".to_owned()
            } else {
                own.join(", ")
            },
        ));
    }
    let refs = reference_sizes(project);
    if !refs.is_empty() {
        out.push(format!("references (study): {}", refs.join("; ")));
    }
    for (i, p) in scene.pieces.iter().enumerate() {
        let mut line = format!(
            "{:>3} {} {} {}",
            i + 1,
            p.name,
            p.joint.as_deref().unwrap_or("-"),
            p.make_kind()
        );
        if p.placed() {
            let _ = write!(
                line,
                " at {},{} x{}",
                fmt(p.x.unwrap_or(0.0)),
                fmt(p.y.unwrap_or(0.0)),
                fmt(p.scale.unwrap_or(1.0))
            );
            if let Some(r) = p.rotate.filter(|r| *r != 0.0) {
                let _ = write!(line, " turn {}", fmt(r));
            }
            if p.flip == Some(true) {
                line.push_str(" flipped");
            }
        } else if p.crop.is_some() {
            line.push_str(" cropped, not drawn");
        } else if p.outline.is_some() {
            line.push_str(" planned");
        } else {
            line.push_str(" no outline");
        }
        if p.hidden == Some(true) {
            line.push_str(" hidden");
        }
        if p.locked == Some(true) {
            line.push_str(" locked");
        }
        if let Some(o) = &p.outfit {
            let _ = write!(line, " (outfit {o})");
        }
        out.push(line);
    }
    let open: Vec<_> = scene.open_comments().collect();
    if !open.is_empty() {
        out.push("open comments:".to_owned());
        for c in open {
            let on = match (&c.piece, c.at) {
                (Some(p), _) => format!(" on {p}"),
                (None, Some([x, y])) => format!(" at {},{}", fmt(x), fmt(y)),
                _ => String::new(),
            };
            out.push(format!("  {}{on}: {}", c.id, c.text));
        }
    }
    Ok(out.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn problems_name_duplicates_and_bad_values() {
        let scene = Scene {
            pieces: vec![
                ScenePiece {
                    name: "head".into(),
                    ..ScenePiece::default()
                },
                ScenePiece {
                    name: "head".into(),
                    scale: Some(0.0),
                    make: Some("paint".into()),
                    ..ScenePiece::default()
                },
            ],
            ..Scene::default()
        };
        let p = problems(&scene).join("\n");
        assert!(p.contains("head is listed twice"));
        assert!(p.contains("scale must be above 0"));
        assert!(p.contains("make is art or cut"));
    }
}
