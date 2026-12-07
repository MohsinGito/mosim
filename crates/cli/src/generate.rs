//! `mosim gen`: paid generation through the running Mosim, with the service and model picked in
//! Settings · Agent. Mosim holds the keys, makes the call, writes the file and adds what it cost
//! to the agent's session (`MOSIM_SESSION`).

use anyhow::{Result, bail};
use clap::Args;
use serde_json::json;

use crate::agent::{ProjectArgs, open_project, print_json};
use crate::daemon_client;

#[derive(Debug, Args)]
pub struct GenArgs {
    /// `sfx`, `music`, `voice`, `video` or `image`, made by the service Settings · Agent picks
    /// (`--opt provider=<id>` for another).
    pub kind: String,
    /// What to make (for `voice`, the words to say).
    pub prompt: String,
    /// Project-relative output file (the extension is added when missing).
    #[arg(long)]
    pub out: String,
    /// Length in seconds (sfx 0.5–30, music 3–600, video).
    #[arg(long)]
    pub seconds: Option<f64>,
    /// How many to make (`<out>-1`, `<out>-2`…), 1–8.
    #[arg(long)]
    pub count: Option<u32>,
    /// Project-relative first-frame image (video), or the picture to change (image).
    #[arg(long)]
    pub image: Option<String>,
    /// Provider options, repeatable: `voice=<id>`, `model=<id>`, `loop=true`,
    /// `instrumental=true`, `resolution=720p`, `ratio=16:9`, `audio=true` (video sound).
    #[arg(long = "opt", value_name = "KEY=VALUE")]
    pub options: Vec<String>,
}

pub fn cmd_gen(args: &ProjectArgs, gen_args: &GenArgs) -> Result<bool> {
    let project = open_project(args)?;
    let mut options = serde_json::Map::new();
    for o in &gen_args.options {
        let Some((k, v)) = o.split_once('=') else {
            bail!("--opt takes KEY=VALUE, got {o}");
        };
        options.insert(k.trim().to_owned(), json!(v.trim()));
    }
    let id = daemon_client::open_project(project.root())?;
    let result = daemon_client::call_long(
        "gen.run",
        &json!({
            "project": id,
            "kind": gen_args.kind,
            "prompt": gen_args.prompt,
            "out": gen_args.out,
            "seconds": gen_args.seconds,
            "count": gen_args.count,
            "image": gen_args.image,
            "options": options,
            "session": std::env::var("MOSIM_SESSION").ok(),
        }),
    )?;
    if args.json {
        print_json(&result)?;
        return Ok(true);
    }
    let files = result["files"].as_array().cloned().unwrap_or_default();
    let details = result["details"].as_array().cloned().unwrap_or_default();
    for (i, file) in files.iter().enumerate() {
        println!(
            "wrote {} ({})",
            file.as_str().unwrap_or("?"),
            details.get(i).and_then(|d| d.as_str()).unwrap_or("")
        );
    }
    for extra in details.iter().skip(files.len()) {
        println!("{}", extra.as_str().unwrap_or(""));
    }
    println!(
        "cost {}${:.3}",
        if result["estimated"].as_bool() == Some(true) {
            "~"
        } else {
            ""
        },
        result["usd"].as_f64().unwrap_or(0.0)
    );
    Ok(true)
}
