//! The character pipeline through the CLI (doc 20): style card, look sheet guide and cut, dangles
//! by shape, genre profile in the lint, skill tables, motion from a keypoint track and an
//! imported take. Paid calls (image models) are not made here.

use std::path::Path;
use std::process::Command;

use mosim_project::init::{InitOptions, init};
use serde_json::{Value, json};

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

fn has_node() -> bool {
    std::env::var_os("PATH")
        .is_some_and(|paths| std::env::split_paths(&paths).any(|p| p.join("node").is_file()))
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap().flatten() {
        let target = to.join(e.file_name());
        if e.path().is_dir() {
            copy_dir(&e.path(), &target);
        } else {
            std::fs::copy(e.path(), target).unwrap();
        }
    }
}

#[test]
#[allow(clippy::too_many_lines)]
fn the_pipeline_commands_work_on_a_character() {
    if !has_node() {
        eprintln!("skipped: the animation tool needs node");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let project = init(root, InitOptions::default()).unwrap();
    mosim_engine::anim::create(&project, "wren", "blob", Some("Wren"), None).unwrap();
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let character = root.join(".mosim/characters/wren");
    copy_dir(&fixtures.join("wren"), &character);
    std::fs::copy(
        character.join("parts/body.png"),
        character.join("master.png"),
    )
    .unwrap();
    std::fs::create_dir_all(character.join("moves")).unwrap();
    std::fs::write(
        character.join("moves/skill_1.move.json"),
        json!({
            "name": "skill_1", "kind": "action", "fps": 30, "length": 40,
            "poses": [
                { "at": 0, "role": "ready" },
                { "at": 7, "role": "anticipation", "spacing": "smooth", "hip": { "scale": [1.2, 0.8] } },
                { "at": 10, "role": "contact", "spacing": "snap", "hip": { "y": 8, "scale": [0.86, 1.18] } },
                { "at": 28, "role": "settle", "spacing": "smooth", "hip": { "y": 0, "scale": [1, 1] } }
            ]
        })
        .to_string(),
    )
    .unwrap();

    // C1: the style card from the master, and drift.
    let (ok, out) = mosim(root, &["anim", "style", "wren"]);
    assert!(ok, "{out}");
    assert!(out.contains("style.json · palette #"), "{out}");
    assert!(character.join("style.json").is_file());
    let (_, out) = mosim(root, &["anim", "drift", "wren", "master.png"]);
    assert!(out.starts_with("ok colour ΔE"), "{out}");

    // C2: a look sheet guide for the faces family, then a cut of an empty sheet.
    let (ok, out) = mosim(root, &["anim", "looks", "wren", "faces"]);
    assert!(ok, "{out}");
    assert!(
        out.contains("looks-faces.png") && out.contains("cell 1"),
        "{out}"
    );
    assert!(out.contains("mosim anim cut wren faces"), "{out}");
    let guide = root.join(".mosim/local/anim/wren/looks-faces.png");
    assert!(guide.is_file());
    let layout: Value =
        serde_json::from_str(&std::fs::read_to_string(guide.with_extension("json")).unwrap())
            .unwrap();
    assert_ne!(layout["cells"], json!([]));
    // The guide itself has nothing drawn: every cell is reported, nothing registered.
    let (ok, out) = mosim(
        root,
        &["anim", "cut", "wren", "faces", guide.to_str().unwrap()],
    );
    assert!(!ok, "{out}");
    assert!(out.contains("redraw: nothing drawn"), "{out}");
    let (ok, out) = mosim(
        root,
        &["anim", "key", "wren", "master.png", "--out", "master.png"],
    );
    assert!(!ok && out.contains("never overwritten"), "{out}");

    // C4: dangles by shape (the blob has none).
    let (ok, out) = mosim(root, &["anim", "dangles", "wren"]);
    assert!(ok, "{out}");
    assert!(out.contains("no long, thin pieces"), "{out}");

    // C7: a genre profile shows up in the lint.
    let (ok, out) = mosim(root, &["anim", "profile", "--list"]);
    assert!(
        ok && out.contains("action-rpg") && out.contains("platformer"),
        "{out}"
    );
    let (ok, out) = mosim(root, &["anim", "profile", "casual"]);
    assert!(ok && out.contains("Casual / idle"), "{out}");
    let (_, out) = mosim(root, &["anim", "lint", "wren"]);
    assert!(
        out.contains("anim.profile") && out.contains("wants idle"),
        "{out}"
    );

    // C6: a skill table on the character's own move.
    let table = root.join("skills.json");
    std::fs::write(
        &table,
        json!({ "skills": [
            { "name": "skill_2", "from": "skill_1", "windup": 9, "strike": 2, "hold": 3, "hits": 2, "flash": "#ffffff" },
            { "name": "skill_3", "from": "nope" }
        ]})
        .to_string(),
    )
    .unwrap();
    let (ok, out) = mosim(root, &["anim", "skills", "wren", table.to_str().unwrap()]);
    assert!(ok, "{out}");
    assert!(
        out.contains("wrote 1 moves: skill_2") && out.contains("skipped skill_3"),
        "{out}"
    );
    let skill: Value = serde_json::from_str(
        &std::fs::read_to_string(character.join("moves/skill_2.move.json")).unwrap(),
    )
    .unwrap();
    let beats = skill["beats"].as_array().unwrap();
    assert!(
        beats
            .iter()
            .any(|b| b["moment"] == "skill_2.hit" && b["at"] == 11),
        "{skill}"
    );

    // C5: a keypoint track (a bounce) blocks a move; a video imports as a take.
    let frames: Vec<Value> = (0..=30)
        .map(|f| {
            let y = 300.0 - 40.0 * (f64::from(f) / 30.0 * std::f64::consts::PI).sin();
            json!({ "points": {
                "left_hip": [190.0, y, 0.9], "right_hip": [210.0, y, 0.9],
                "left_shoulder": [188.0, y - 60.0, 0.9], "right_shoulder": [212.0, y - 60.0, 0.9],
                "nose": [200.0, y - 90.0, 0.9]
            }})
        })
        .collect();
    let track = root.join("bounce.keypoints.json");
    std::fs::write(&track, json!({ "fps": 30, "frames": frames }).to_string()).unwrap();
    let (ok, out) = mosim(
        root,
        &[
            "anim",
            "track",
            "wren",
            track.to_str().unwrap(),
            "--as",
            "bounce",
        ],
    );
    assert!(ok, "{out}");
    assert!(
        out.contains("wrote moves/bounce.move.json") && out.contains("ready"),
        "{out}"
    );
    assert!(character.join("moves/bounce.move.json").is_file());
    let video = root.join("clip.mp4");
    std::fs::write(&video, b"fake").unwrap();
    let (ok, out) = mosim(
        root,
        &[
            "anim",
            "take",
            "wren",
            "bounce",
            "--file",
            video.to_str().unwrap(),
        ],
    );
    assert!(ok, "{out}");
    assert!(out.contains("takes/bounce/take-1.mp4"), "{out}");
}
