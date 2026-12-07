//! Rust builder vs TypeScript (doc 19, engine split): the PNG reader and opaque bounds, which both
//! sides still have (the player and the editor read pictures too), give the same answers on every
//! part picture in the test fixtures. The builder jobs that moved to Rust (geometry, meshes,
//! remesh, dangles, style, atlas, scene image work, fit, look sheets, the scene plan) were
//! matched the same way before their TypeScript was deleted. Needs `node`; skipped without it.

use std::path::{Path, PathBuf};

use mosim_engine::anim_tool;
use mosim_engine::rig::{geom, png};
use serde_json::{Value, json};

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn pngs(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut list: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    list.sort();
    for p in list {
        if p.is_dir() {
            pngs(&p, out);
        } else if p.extension().is_some_and(|e| e == "png") {
            out.push(p);
        }
    }
}

/// Every part picture in the fixtures.
fn inputs() -> Vec<PathBuf> {
    let mut out = Vec::new();
    for c in ["cli", "core", "engine"] {
        pngs(
            &root().join("crates").join(c).join("tests/fixtures"),
            &mut out,
        );
    }
    out
}

fn skip() -> bool {
    if anim_tool::available() {
        return false;
    }
    eprintln!("node not on PATH: parity skipped");
    true
}

/// Runs jobs in batches so one node run stays short.
fn ts(jobs: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for batch in jobs.chunks(40) {
        out.extend(anim_tool::parity(batch).unwrap());
    }
    out
}

#[test]
fn png_and_opaque_box_match_typescript() {
    if skip() {
        return;
    }
    let files = inputs();
    assert!(files.len() >= 8, "fixture pictures missing");
    let mut jobs = Vec::new();
    let mut want = Vec::new();
    for f in &files {
        let path = f.to_string_lossy();
        let img = png::read(f).unwrap();
        jobs.push(json!({ "job": "png", "path": path }));
        want.push(
            json!({ "width": img.width, "height": img.height, "hash": png::pixel_hash(&img) }),
        );
        jobs.push(json!({ "job": "opaqueBox", "path": path }));
        want.push(json!(geom::opaque_box(&img, 8)));
        jobs.push(json!({ "job": "opaqueBox", "path": path, "threshold": 128 }));
        want.push(json!(geom::opaque_box(&img, 128)));
    }
    let bad: Vec<String> = ts(&jobs)
        .into_iter()
        .zip(jobs.iter().zip(&want))
        .filter(|(got, (_, w))| got != *w)
        .map(|(got, (job, w))| format!("{} {}: {got}, Rust {w}", job["job"], job["path"]))
        .collect();
    assert!(
        bad.is_empty(),
        "{} differences:\n{}",
        bad.len(),
        bad.join("\n")
    );
    eprintln!("{} pictures match", files.len());
}
