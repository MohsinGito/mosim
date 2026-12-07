//! `mosim art …` and `mosim anim new` without the app: a request with references, its results
//! used into the game (a flat background keyed out), and a redraw that keeps the old version.
//! Starting a drawing needs the running app and is covered in `mosim-core`'s `art_codex`.

use std::path::Path;
use std::process::Command;

use mosim_project::init::{InitOptions, init};

fn mosim(root: &Path, args: &[&str]) -> (bool, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_mosim"))
        .args(args)
        .arg("--project")
        .arg(root)
        .output()
        .unwrap();
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    (out.status.success(), text)
}

#[test]
fn a_request_with_references_is_used_and_redrawn() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    init(root, InitOptions::default()).unwrap();
    // An opaque PNG (the fixture's master is RGBA; any PNG works as a reference).
    let reference =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/wren/parts/body.png");
    let (ok, out) = mosim(
        root,
        &[
            "art",
            "new",
            "icons/gem",
            "--title",
            "Gem icon",
            "--size",
            "256x256",
            "--prompt",
            "A faceted blue gem.\n\nFiles:\n- gem.png: square, transparent.",
            "--ref",
            reference.to_str().unwrap(),
        ],
    );
    assert!(ok, "{out}");
    assert!(
        out.contains("reference .mosim/art/icons/gem/reference/body.png"),
        "{out}"
    );
    assert!(out.contains("mosim art start icons/gem --wait"), "{out}");
    let (ok, out) = mosim(root, &["art", "use", "icons/gem", "--to", "assets/icons"]);
    assert!(!ok && out.contains("no images yet"), "{out}");

    // Codex "drew" it.
    let v1 = root.join(".mosim/art/icons/gem/results/v1");
    std::fs::create_dir_all(&v1).unwrap();
    std::fs::copy(&reference, v1.join("gem.png")).unwrap();
    let (ok, out) = mosim(root, &["art", "use", "icons/gem", "--to", "assets/icons"]);
    assert!(ok, "{out}");
    assert!(out.contains("→ assets/icons/gem.png"), "{out}");
    assert!(root.join("assets/icons/gem.png").is_file());
    let (ok, out) = mosim(root, &["art", "start", "icons/gem"]);
    assert!(!ok && out.contains("already drawn"), "{out}");
    let (ok, out) = mosim(root, &["art", "redraw", "icons/gem", "warmer rim light"]);
    assert!(ok && out.contains("now v2 (v1 kept)"), "{out}");
    assert!(v1.join("gem.png").is_file());

    // A rigged character an agent can start from.
    let (ok, out) = mosim(root, &["anim", "new", "heroine", "--name", "Heroine"]);
    assert!(ok && out.contains("mosim anim parts heroine"), "{out}");
    assert!(root.join(".mosim/characters/heroine/body.json").is_file());
}
