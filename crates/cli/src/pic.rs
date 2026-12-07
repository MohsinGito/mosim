//! `mosim pic` (plan `studio-content`, Phase 4): agents edit a picture's document, the same one
//! the user has open in the picture editor. Every change goes through the running Mosim, so the
//! editor shows it at once and it is one step in the picture's undo history; the user can take
//! over at any step. AI tools run on the art agent (the user's Codex) or a paid provider whose
//! cost Mosim measures and adds to the asking session.

#![allow(clippy::many_single_char_names)]

use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use clap::Subcommand;
use serde_json::{Value, json};

use crate::agent::{ProjectArgs, open_project, print_json};
use crate::daemon_client;

/// How long `mosim pic ai` waits for the art agent before it says to check again.
const AI_WAIT: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Subcommand)]
pub enum PicCommand {
    /// The picture's size, layers (id, kind, name), sizes, languages, history and AI jobs.
    Show { image: String },
    /// The picture formats (image ad, icon, key art…) with their sizes and templates.
    Formats,
    /// A new design in Studio from a format (and one of its templates); prints its picture.
    /// With `--into <work>` it is another picture in that design's work (another store
    /// screenshot of the set), shown as a tab in the user's picture editor.
    New {
        format: String,
        #[arg(long)]
        template: Option<String>,
        #[arg(long)]
        name: Option<String>,
        /// A design's work (`.mosim/studio/<work>/`) to add it to.
        #[arg(long)]
        into: Option<String>,
    },
    /// Another picture in the same work, copied from this one (its layers, sizes, versions and
    /// pixels); prints the new picture.
    Copy {
        image: String,
        #[arg(long)]
        name: Option<String>,
    },
    /// Adds a picture file as a layer (it is never changed; saving keeps a copy).
    AddPicture {
        image: String,
        /// Project-relative picture.
        file: String,
        #[arg(long)]
        name: Option<String>,
        /// Its centre on the canvas: `X,Y` (default the middle).
        #[arg(long)]
        at: Option<String>,
        /// Its width on the canvas (default its own, fit inside the canvas).
        #[arg(long)]
        width: Option<f64>,
    },
    /// Adds the game's own render as a layer (`<id>@<state>.<device>`, as the UI gallery keeps
    /// them); it stays live when the game changes.
    AddGame {
        image: String,
        shot: String,
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        at: Option<String>,
        #[arg(long)]
        width: Option<f64>,
    },
    /// Adds words in a box.
    AddText {
        image: String,
        words: String,
        #[arg(long)]
        at: Option<String>,
        /// The box: `WxH` (default 60% of the canvas wide).
        #[arg(long = "box")]
        size: Option<String>,
        /// Letter size in pixels.
        #[arg(long = "size")]
        letters: Option<f64>,
        /// `#rrggbb`.
        #[arg(long)]
        color: Option<String>,
        /// A font name, or a game font file (`assets/fonts/pixel.ttf`).
        #[arg(long)]
        font: Option<String>,
    },
    /// Adds a shape: rectangle, rounded, ellipse, polygon, star, line, arrow.
    AddShape {
        image: String,
        kind: String,
        /// `X,Y,W,H` on the canvas (default a square in the middle).
        #[arg(long = "box")]
        area: Option<String>,
        /// `#rrggbb`.
        #[arg(long)]
        fill: Option<String>,
        #[arg(long)]
        stroke: Option<String>,
    },
    /// Sets one value of a layer by dotted path (`opacity 0.5`, `transform.x 200`,
    /// `source.text '"Play now"'`); the value is JSON.
    Set {
        image: String,
        layer: String,
        path: String,
        value: String,
    },
    /// Adds a live filter to a layer (`blur radius=8`, `hue-saturation saturation=20`).
    Filter {
        image: String,
        layer: String,
        filter: String,
        /// `name=number`, repeatable.
        params: Vec<String>,
    },
    /// Deletes a layer.
    Remove { image: String, layer: String },
    /// Applies picture ops (JSON array, as `picture.apply` takes them) as one step.
    Ops {
        image: String,
        ops: String,
        #[arg(long)]
        label: Option<String>,
    },
    /// Steps back (or forward with `--redo`).
    Undo {
        image: String,
        #[arg(long)]
        redo: bool,
        #[arg(long)]
        steps: Option<u32>,
    },
    /// Runs an AI tool: remove-background, subject, fill, extend, upscale, restyle,
    /// variations, make. What it makes lands as new layers (the subject as a mask).
    Ai {
        image: String,
        tool: String,
        /// What to make, in words (restyle and make need it).
        prompt: Option<String>,
        /// The layer it works on (remove-background, subject and upscale need one).
        #[arg(long)]
        layer: Option<String>,
        /// `art-agent` (default; the user's Codex), or a paid provider: `openai-image`,
        /// `openrouter`.
        #[arg(long)]
        by: Option<String>,
        /// How many to make (variations), 1–4.
        #[arg(long)]
        count: Option<u32>,
        /// Extend: pixels to add `LEFT,TOP,RIGHT,BOTTOM`.
        #[arg(long)]
        pad: Option<String>,
        /// Fill: the box to redraw `X,Y,W,H`.
        #[arg(long)]
        area: Option<String>,
        /// Make an earlier job again with the same input.
        #[arg(long)]
        again: Option<String>,
        /// Answer at once instead of waiting for it to land.
        #[arg(long)]
        no_wait: bool,
    },
    /// One AI job; `--wait` waits for it to land.
    Job {
        image: String,
        id: String,
        #[arg(long)]
        wait: bool,
    },
    /// Exports the picture as a plain image into Studio's exports (a design: its main size, each
    /// version). Mosim's window draws it, so it must be open.
    Export {
        image: String,
        /// A design's sizes, comma-separated ids (`main`, `header`…) or `all`.
        #[arg(long)]
        sizes: Option<String>,
        /// Scales, comma-separated (`1,2,3`).
        #[arg(long)]
        scale: Option<String>,
        /// png, jpg or webp.
        #[arg(long)]
        format: Option<String>,
    },
    /// Saves the picture file from its document (Mosim's window draws it).
    Save {
        image: String,
        /// Save as a new picture with this name.
        #[arg(long = "as")]
        name: Option<String>,
    },
}

fn numbers<const N: usize>(s: &str, what: &str) -> Result<[f64; N]> {
    let v: Vec<f64> = s
        .split([',', 'x'])
        .map(|p| p.trim().parse::<f64>())
        .collect::<Result<_, _>>()
        .with_context(|| format!("{what}: numbers like {}", vec!["10"; N].join(",")))?;
    v.try_into()
        .map_err(|_| anyhow::anyhow!("{what}: {N} numbers"))
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn whole<const N: usize>(s: &str, what: &str) -> Result<[u32; N]> {
    let n = numbers::<N>(s, what)?;
    if n.iter().any(|v| *v < 0.0) {
        bail!("{what}: no negative numbers");
    }
    Ok(n.map(|v| v.round() as u32))
}

struct Pic {
    project: String,
    image: String,
    state: Value,
}

impl Pic {
    fn open(project: &str, image: &str) -> Result<Self> {
        let state = daemon_client::call(
            "picture.open",
            &json!({ "project": project, "image": image }),
        )?;
        Ok(Self {
            project: project.to_owned(),
            image: image.to_owned(),
            state,
        })
    }

    fn doc(&self) -> &Value {
        &self.state["doc"]
    }

    fn size(&self) -> (f64, f64) {
        let d = self.doc();
        (
            d["width"].as_f64().unwrap_or(1.0),
            d["height"].as_f64().unwrap_or(1.0),
        )
    }

    /// A layer id not used yet (`<prefix><n>`).
    fn free_id(&self, prefix: &str) -> String {
        let layers = self.doc()["layers"].as_array().cloned().unwrap_or_default();
        let mut n = layers.len() + 1;
        loop {
            let id = format!("{prefix}{n}");
            if !layers.iter().any(|l| l["id"] == id.as_str()) {
                return id;
            }
            n += 1;
        }
    }

    fn apply(&self, ops: &Value, label: Option<&str>) -> Result<Value> {
        let mut p = json!({ "project": self.project, "image": self.image, "ops": ops });
        if let Some(l) = label {
            p["label"] = json!(l);
        }
        daemon_client::call("picture.apply", &p)
    }
}

fn layer_kind(l: &Value) -> &str {
    l.pointer("/source/kind")
        .and_then(Value::as_str)
        .unwrap_or("?")
}

#[allow(clippy::too_many_lines)]
fn print_state(state: &Value) {
    let d = &state["doc"];
    println!(
        "{} · {}×{}{}{}",
        state["image"].as_str().unwrap_or("?"),
        d["width"],
        d["height"],
        d["format"]
            .as_str()
            .map(|f| format!(" · design for {f}"))
            .unwrap_or_default(),
        if d["unsaved"].as_bool() == Some(true) {
            " · unsaved (mosim pic save)"
        } else {
            ""
        }
    );
    if let Some(why) = state["blocked"].as_str() {
        println!("can't be changed now: {why}");
    }
    println!("layers, top first:");
    for l in d["layers"].as_array().into_iter().flatten().rev() {
        let mut notes = Vec::new();
        if l["hidden"].as_bool() == Some(true) {
            notes.push("hidden".to_owned());
        }
        if l["locked"].as_bool() == Some(true) {
            notes.push("locked".to_owned());
        }
        if let Some(ai) = l.pointer("/source/ai") {
            notes.push(format!(
                "AI {} by {}{}",
                ai["tool"].as_str().unwrap_or("?"),
                ai["by"].as_str().unwrap_or("?"),
                ai["usd"]
                    .as_f64()
                    .map(|u| format!(" ${u:.3}"))
                    .unwrap_or_default()
            ));
        }
        let what = match layer_kind(l) {
            "text" => format!(
                "text {:?}",
                l.pointer("/source/text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
            ),
            "picture" => format!(
                "picture {}",
                l.pointer("/source/src")
                    .and_then(Value::as_str)
                    .unwrap_or("")
            ),
            "game" => format!(
                "game {}",
                l.pointer("/source/shot")
                    .and_then(Value::as_str)
                    .unwrap_or("")
            ),
            "shape" => format!(
                "shape {}",
                l.pointer("/source/shape")
                    .and_then(Value::as_str)
                    .unwrap_or("")
            ),
            k => k.to_owned(),
        };
        let t = &l["transform"];
        println!(
            "  {} · {} · {} · {}×{} at {:.0},{:.0}{}{}",
            l["id"].as_str().unwrap_or("?"),
            l["name"].as_str().unwrap_or(""),
            what,
            l["width"],
            l["height"],
            t["x"].as_f64().unwrap_or(0.0),
            t["y"].as_f64().unwrap_or(0.0),
            if l["filters"].as_array().is_some_and(|f| !f.is_empty()) {
                format!(
                    " · filters {}",
                    l["filters"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|f| f["filter"].as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                )
            } else {
                String::new()
            },
            if notes.is_empty() {
                String::new()
            } else {
                format!(" · {}", notes.join(", "))
            }
        );
    }
    let boards = d["boards"].as_array().cloned().unwrap_or_default();
    if !boards.is_empty() {
        let list: Vec<String> = boards
            .iter()
            .map(|b| {
                format!(
                    "{} {}×{}",
                    b["id"].as_str().unwrap_or("?"),
                    b["width"],
                    b["height"]
                )
            })
            .collect();
        println!("other sizes: {}", list.join(", "));
    }
    if let Some(langs) = d["langs"].as_array().filter(|l| !l.is_empty()) {
        let list: Vec<&str> = langs.iter().filter_map(Value::as_str).collect();
        println!("languages: {}", list.join(", "));
    }
    if let Some(steps) = state["steps"].as_array().filter(|s| !s.is_empty()) {
        let last: Vec<&str> = steps
            .iter()
            .rev()
            .take(5)
            .filter_map(Value::as_str)
            .collect();
        println!("last steps: {}", last.join(" ← "));
    }
    for j in state["jobs"].as_array().into_iter().flatten().rev().take(5) {
        println!("  {}", job_line(j));
    }
}

fn job_line(j: &Value) -> String {
    let cost = match (j["status"].as_str(), j["usd"].as_f64()) {
        (Some("done"), Some(u)) => format!(
            " · cost {}${u:.3}",
            if j["estimated"].as_bool() == Some(true) {
                "~"
            } else {
                ""
            }
        ),
        (Some("done"), None) => " · cost not measured".to_owned(),
        _ => String::new(),
    };
    let made: Vec<&str> = j["made"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    format!(
        "AI job {} {} by {}: {}{}{}{}",
        j["id"].as_str().unwrap_or("?"),
        j["tool"].as_str().unwrap_or("?"),
        j["by"].as_str().unwrap_or("?"),
        j["status"].as_str().unwrap_or("?"),
        if made.is_empty() {
            String::new()
        } else {
            format!(" · made {}", made.join(", "))
        },
        cost,
        j["error"]
            .as_str()
            .map(|e| format!(" · {e}"))
            .unwrap_or_default()
    )
}

/// Where a new layer of `w`×`h` pixels goes: centred at `at` (default the middle), `width`
/// wide on the canvas (default its own, fit inside the canvas).
fn placed(pic: &Pic, w: f64, h: f64, at: Option<&String>, width: Option<f64>) -> Result<Value> {
    let (cw, ch) = pic.size();
    let [x, y] = match at {
        Some(a) => numbers::<2>(a, "--at")?,
        None => [cw / 2.0, ch / 2.0],
    };
    let k = width.map_or_else(|| (cw / w).min(ch / h).min(1.0), |wd| wd / w);
    Ok(json!({ "x": x, "y": y, "scaleX": k, "scaleY": k }))
}

fn wait_job(project: &str, image: &str, id: &str, limit: Duration) -> Result<Value> {
    let started = Instant::now();
    loop {
        let j = daemon_client::call(
            "picture.aiJob",
            &json!({ "project": project, "image": image, "id": id }),
        )?;
        if j["status"] != "running" {
            return Ok(j);
        }
        if started.elapsed() > limit {
            return Ok(j);
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

#[allow(clippy::too_many_lines)]
pub fn cmd_pic(args: &ProjectArgs, command: PicCommand) -> Result<bool> {
    let root = open_project(args)?;
    let project = daemon_client::open_project(root.root())?;
    let out: Value = match command {
        PicCommand::Show { image } => {
            let p = Pic::open(&project, &image)?;
            if args.json {
                print_json(&p.state)?;
            } else {
                print_state(&p.state);
            }
            return Ok(true);
        }
        PicCommand::Formats => {
            let all = daemon_client::call("picture.formats", &json!({}))?;
            if args.json {
                print_json(&all)?;
                return Ok(true);
            }
            for f in all.as_array().into_iter().flatten() {
                let sizes: Vec<String> = f["sizes"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|s| format!("{}×{}", s["width"], s["height"]))
                    .collect();
                let templates: Vec<&str> = f["templates"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|t| t["id"].as_str())
                    .collect();
                println!(
                    "{} · {} · sizes {} · templates {}",
                    f["id"].as_str().unwrap_or("?"),
                    f["name"].as_str().unwrap_or(""),
                    sizes.join(", "),
                    templates.join(", ")
                );
            }
            return Ok(true);
        }
        PicCommand::New {
            format,
            template,
            name,
            into: Some(work),
        } => daemon_client::call(
            "picture.add",
            &json!({ "project": project, "work": work, "format": format, "template": template, "name": name }),
        )?,
        PicCommand::New {
            format,
            template,
            name,
            into: None,
        } => daemon_client::call(
            "picture.create",
            &json!({ "project": project, "format": format, "template": template, "name": name }),
        )?,
        PicCommand::Copy { image, name } => {
            let work = image
                .strip_prefix(".mosim/studio/")
                .and_then(|rest| rest.split_once('/'))
                .map(|(work, _)| work.to_owned())
                .ok_or_else(|| anyhow::anyhow!("{image} isn't a picture in Studio"))?;
            daemon_client::call(
                "picture.add",
                &json!({ "project": project, "work": work, "copy": image, "name": name }),
            )?
        }
        PicCommand::AddPicture {
            image,
            file,
            name,
            at,
            width,
        } => {
            let p = Pic::open(&project, &image)?;
            let path = root.resolve(&file)?;
            let s = imagesize::size(&path).with_context(|| format!("can't read {file}"))?;
            #[allow(clippy::cast_precision_loss)]
            let (w, h) = (s.width as f64, s.height as f64);
            let id = p.free_id("l");
            let label = name.unwrap_or_else(|| {
                std::path::Path::new(&file)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Picture")
                    .to_owned()
            });
            let layer = json!({
                "id": id, "name": label, "width": w, "height": h,
                "source": { "kind": "picture", "src": file },
                "transform": placed(&p, w, h, at.as_ref(), width)?,
            });
            p.apply(&json!([{ "op": "addLayer", "layer": layer }]), None)?
        }
        PicCommand::AddGame {
            image,
            shot,
            name,
            at,
            width,
        } => {
            let p = Pic::open(&project, &image)?;
            let path = mosim_engine::thumbs::dir(&root).join(format!("{shot}.png"));
            let s = imagesize::size(&path).with_context(|| {
                format!("no render of {shot} yet: render it in Mosim's UI gallery first")
            })?;
            #[allow(clippy::cast_precision_loss)]
            let (w, h) = (s.width as f64, s.height as f64);
            let layer = json!({
                "id": p.free_id("g"), "name": name.unwrap_or_else(|| shot.clone()),
                "width": w, "height": h,
                "source": { "kind": "game", "shot": shot },
                "transform": placed(&p, w, h, at.as_ref(), width)?,
            });
            p.apply(&json!([{ "op": "addLayer", "layer": layer }]), None)?
        }
        PicCommand::AddText {
            image,
            words,
            at,
            size,
            letters,
            color,
            font,
        } => {
            let p = Pic::open(&project, &image)?;
            let (cw, ch) = p.size();
            let letters = letters.unwrap_or_else(|| (cw.min(ch) / 12.0).round().max(12.0));
            let [w, h] = match &size {
                Some(s) => numbers::<2>(s, "--box")?,
                None => [(cw * 0.6).round().max(40.0), (letters * 1.6).round()],
            };
            let [x, y] = match &at {
                Some(a) => numbers::<2>(a, "--at")?,
                None => [cw / 2.0, ch / 2.0],
            };
            let layer = json!({
                "id": p.free_id("t"), "name": "Text", "width": w.round(), "height": h.round(),
                "source": {
                    "kind": "text", "text": words,
                    "font": font.unwrap_or_else(|| "Inter Variable".to_owned()),
                    "size": letters, "weight": 700,
                    "color": color.unwrap_or_else(|| "#ffffff".to_owned()),
                    "align": "center",
                },
                "transform": { "x": x, "y": y },
            });
            p.apply(&json!([{ "op": "addLayer", "layer": layer }]), None)?
        }
        PicCommand::AddShape {
            image,
            kind,
            area,
            fill,
            stroke,
        } => {
            let p = Pic::open(&project, &image)?;
            let (cw, ch) = p.size();
            let side = cw.min(ch) * 0.3;
            let [x, y, w, h] = match &area {
                Some(a) => numbers::<4>(a, "--box")?,
                None => [cw / 2.0 - side / 2.0, ch / 2.0 - side / 2.0, side, side],
            };
            let mut source = json!({ "kind": "shape", "shape": kind });
            source["fill"] = json!(fill.unwrap_or_else(|| "#ffffff".to_owned()));
            if let Some(s) = stroke {
                source["stroke"] = json!(s);
                source["strokeWidth"] = json!(4);
            }
            let layer = json!({
                "id": p.free_id("s"), "name": kind, "width": w.round().max(1.0), "height": h.round().max(1.0),
                "source": source,
                "transform": { "x": x + w / 2.0, "y": y + h / 2.0 },
            });
            p.apply(&json!([{ "op": "addLayer", "layer": layer }]), None)?
        }
        PicCommand::Set {
            image,
            layer,
            path,
            value,
        } => {
            let p = Pic::open(&project, &image)?;
            let v: Value = serde_json::from_str(&value).unwrap_or(Value::String(value));
            p.apply(
                &json!([{ "op": "set", "layer": layer, "path": path, "value": v }]),
                None,
            )?
        }
        PicCommand::Filter {
            image,
            layer,
            filter,
            params,
        } => {
            let p = Pic::open(&project, &image)?;
            let l = p.doc()["layers"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|l| l["id"] == layer.as_str())
                .cloned()
                .with_context(|| format!("no layer {layer}"))?;
            let mut filters = l["filters"].as_array().cloned().unwrap_or_default();
            let mut values = serde_json::Map::new();
            for kv in &params {
                let (k, v) = kv
                    .split_once('=')
                    .with_context(|| format!("{kv}: name=number"))?;
                let n: f64 = v
                    .trim()
                    .parse()
                    .with_context(|| format!("{kv}: name=number"))?;
                values.insert(k.trim().to_owned(), json!(n));
            }
            let mut n = filters.len() + 1;
            while filters.iter().any(|f| f["id"] == format!("f{n}").as_str()) {
                n += 1;
            }
            filters.push(json!({ "id": format!("f{n}"), "filter": filter, "params": values }));
            p.apply(
                &json!([{ "op": "set", "layer": layer, "path": "filters", "value": filters }]),
                Some(&format!(
                    "Filters on {}",
                    l["name"].as_str().unwrap_or(&layer)
                )),
            )?
        }
        PicCommand::Remove { image, layer } => {
            let p = Pic::open(&project, &image)?;
            p.apply(&json!([{ "op": "removeLayer", "layer": layer }]), None)?
        }
        PicCommand::Ops { image, ops, label } => {
            let p = Pic::open(&project, &image)?;
            let v: Value = serde_json::from_str(&ops).context("ops: a JSON array")?;
            if !v.is_array() {
                bail!("ops: a JSON array");
            }
            p.apply(&v, label.as_deref())?
        }
        PicCommand::Undo { image, redo, steps } => daemon_client::call(
            "picture.undo",
            &json!({ "project": project, "image": image, "redo": redo, "steps": steps }),
        )?,
        PicCommand::Ai {
            image,
            tool,
            prompt,
            layer,
            by,
            count,
            pad,
            area,
            again,
            no_wait,
        } => {
            let pad = pad.map(|p| whole::<4>(&p, "--pad")).transpose()?;
            let area = area.map(|a| whole::<4>(&a, "--area")).transpose()?;
            let job = daemon_client::call(
                "picture.ai",
                &json!({
                    "project": project, "image": image, "tool": tool, "prompt": prompt,
                    "layer": layer, "by": by, "count": count, "pad": pad, "area": area,
                    "again": again, "session": std::env::var("MOSIM_SESSION").ok(),
                }),
            )?;
            let id = job["id"].as_str().unwrap_or_default().to_owned();
            let job = if no_wait {
                job
            } else {
                wait_job(&project, &image, &id, AI_WAIT)?
            };
            return finish_job(args, &image, &job);
        }
        PicCommand::Job { image, id, wait } => {
            let job = if wait {
                wait_job(&project, &image, &id, AI_WAIT)?
            } else {
                daemon_client::call(
                    "picture.aiJob",
                    &json!({ "project": project, "image": image, "id": id }),
                )?
            };
            return finish_job(args, &image, &job);
        }
        PicCommand::Export {
            image,
            sizes,
            scale,
            format,
        } => {
            let sizes: Option<Vec<String>> = sizes.map(|s| {
                s.split(',')
                    .map(|v| v.trim().to_owned())
                    .filter(|v| !v.is_empty())
                    .collect()
            });
            let scales = scale
                .map(|s| {
                    s.split(',')
                        .map(|v| v.trim().parse::<f64>())
                        .collect::<Result<Vec<_>, _>>()
                })
                .transpose()
                .context("--scale: numbers like 1,2,3")?;
            let r = daemon_client::call(
                "picture.render",
                &json!({ "project": project, "image": image, "scales": scales, "format": format, "sizes": sizes }),
            )?;
            if args.json {
                print_json(&r)?;
            } else {
                for f in r["files"].as_array().into_iter().flatten() {
                    println!("wrote {}", f.as_str().unwrap_or("?"));
                }
            }
            return Ok(true);
        }
        PicCommand::Save { image, name } => {
            let r = daemon_client::call(
                "picture.render",
                &json!({ "project": project, "image": image, "save": true, "name": name }),
            )?;
            if args.json {
                print_json(&r)?;
            } else {
                for f in r["files"].as_array().into_iter().flatten() {
                    println!("saved {}", f.as_str().unwrap_or("?"));
                }
            }
            return Ok(true);
        }
    };
    if args.json {
        print_json(&out)?;
    } else {
        print_state(&out);
    }
    Ok(true)
}

/// Prints a job; exit 3 while it still runs, 1 when it failed.
fn finish_job(args: &ProjectArgs, image: &str, job: &Value) -> Result<bool> {
    if args.json {
        print_json(job)?;
    } else {
        println!("{}", job_line(job));
    }
    match job["status"].as_str() {
        Some("running") => {
            if !args.json {
                println!(
                    "still making: `mosim pic job {image} {} --wait`",
                    job["id"].as_str().unwrap_or("?")
                );
            }
            std::process::exit(3);
        }
        Some("failed") => Ok(false),
        _ => Ok(true),
    }
}
