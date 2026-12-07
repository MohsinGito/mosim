//! `mosim board` end to end: an agent reads a release's plan board, checks it, adds a picture
//! and places items. (`shot` and `grab` need Chrome and a running game, so they aren't here.)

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
fn board_status_check_add_and_place() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    init(root, InitOptions::default()).unwrap();
    let plan = root.join(".mosim/releases/v0-1/plan");
    std::fs::create_dir_all(plan.join("items")).unwrap();
    std::fs::create_dir_all(plan.join("mockups")).unwrap();

    // An empty board is fine.
    let (ok, out) = mosim(root, &["board", "check", "v0-1"]);
    assert!(ok, "{out}");
    assert!(out.contains("ok"), "{out}");

    // A slip in a field name, and a mockup whose file is missing, fail the check.
    std::fs::write(
        plan.join("items/boss.json"),
        r#"{ "type": "note", "text": "BOSS HERE, huge", "colour": "pink" }"#,
    )
    .unwrap();
    std::fs::write(
        plan.join("items/shop.json"),
        r#"{ "type": "mockup", "title": "Shop", "src": "mockups/shop.html", "by": "agent" }"#,
    )
    .unwrap();
    let (ok, out) = mosim(root, &["board", "check", "v0-1"]);
    assert!(!ok, "{out}");
    assert!(out.contains("items/boss.json"), "{out}");
    assert!(out.contains("shop:"), "{out}");

    // Fixed, the check passes.
    std::fs::write(
        plan.join("items/boss.json"),
        r#"{ "type": "note", "text": "BOSS HERE, huge", "color": "pink" }"#,
    )
    .unwrap();
    std::fs::write(
        plan.join("mockups/shop.html"),
        "<html><body><p>Shop</p></body></html>",
    )
    .unwrap();
    let (ok, out) = mosim(root, &["board", "check", "v0-1"]);
    assert!(ok, "{out}");

    // A picture from a file, then everything placed at once.
    let png = dir.path().join("ref.png");
    std::fs::write(&png, b"\x89PNG\r\n\x1a\n").unwrap();
    let (ok, out) = mosim(
        root,
        &[
            "board",
            "add",
            "v0-1",
            png.to_str().unwrap(),
            "--title",
            "Ref",
        ],
    );
    assert!(ok, "{out}");
    let pic = out.trim().to_owned();
    assert!(pic.starts_with("pic-"), "{pic}");
    let (ok, out) = mosim(
        root,
        &[
            "board",
            "place",
            "v0-1",
            "boss=0,-400",
            "shop=300,-400,360,640",
        ],
    );
    assert!(ok, "{out}");
    let (ok, out) = mosim(root, &["board", "place", "v0-1", "boss=nowhere"]);
    assert!(!ok, "{out}");

    // Status lists every item, as words and as JSON.
    let (ok, out) = mosim(root, &["board", "status", "v0-1", "--no-picture"]);
    assert!(ok, "{out}");
    for id in ["boss", "shop", pic.as_str()] {
        assert!(out.contains(id), "{id}: {out}");
    }
    let (ok, out) = mosim(root, &["board", "--json", "status", "v0-1"]);
    assert!(ok, "{out}");
    let board: serde_json::Value = serde_json::from_str(&out).unwrap();
    assert_eq!(board["items"].as_array().unwrap().len(), 3);
    assert_eq!(board["issues"], serde_json::json!([]));

    // A release that isn't there has no board.
    let (ok, out) = mosim(root, &["board", "status", "v9-9", "--no-picture"]);
    assert!(!ok, "{out}");
}
