//! The move checks end to end (doc 19, Free checks): the player bakes under node, the builder
//! judges (`rig::lint`). Fixture characters with moves made to trip each check. Matched the
//! TypeScript checks exactly before those were deleted (5 characters, 59 moves, 504 findings).
//! Needs `node`; skipped without it.

use std::path::{Path, PathBuf};

use mosim_engine::anim_tool::{self, AnimIssue};
use serde_json::{Value, json};

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn copy(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            copy(&p, &to.join(e.file_name()));
        } else {
            std::fs::copy(&p, to.join(e.file_name())).unwrap();
        }
    }
}

fn moves() -> Vec<(&'static str, Value)> {
    vec![
        (
            "slam",
            json!({ "kind": "action", "length": 30, "poses": [
                { "at": 0, "role": "ready" },
                { "at": 10, "role": "anticipation", "hip": { "y": -5 } },
                { "at": 20, "role": "contact", "hip": { "y": 10 } },
                { "at": 30, "role": "settle", "hip": { "y": 0 } }
            ] }),
        ),
        (
            "names",
            json!({ "kind": "action", "length": 20, "poses": [
                { "at": 0, "role": "ready" },
                { "at": 8, "role": "contact", "spacing": "snap", "hip": { "y": 4 } },
                { "at": 20, "role": "settle", "spacing": [0.2, 0, 0.4, 1] }
            ],
            "curves": { "elbow.nope": { "rotate": [[5, 3]] } },
            "offsets": { "hair.1": 2 },
            "colors": { "cape": [[0, "#ffffff"]] },
            "follows": { "pair.arm.l": [[0, 1]] },
            "beats": [{ "at": 40, "moment": "x" }, { "at": 8, "fx": "y", "on": "wand.tip" }] }),
        ),
        (
            "pop",
            json!({ "kind": "loop", "length": 20, "poses": [
                { "at": 0, "hip": { "y": 0 } },
                { "at": 10, "hip": { "y": 3 } },
                { "at": 20, "hip": { "y": 0 } }
            ],
            "curves": { "hip": { "y": [[4, 0, "step"], [5, 90, "step"], [6, 0]] } } }),
        ),
        (
            "seam",
            json!({ "kind": "loop", "length": 24, "poses": [
                { "at": 0, "hip": { "x": 0 } },
                { "at": 24, "hip": { "x": 30 } }
            ] }),
        ),
        (
            "skill_9",
            json!({ "kind": "action", "fps": 24, "length": 300, "poses": [{ "at": 0 }, { "at": 299 }] }),
        ),
    ]
}

fn codes(found: &[AnimIssue]) -> Vec<&str> {
    found.iter().map(|i| i.code.as_str()).collect()
}

#[test]
fn judges_baked_moves_against_their_files() {
    if !anim_tool::available() {
        eprintln!("node not on PATH: skipped");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let project =
        mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default()).unwrap();
    let to = project.meta_dir().join("characters/wren");
    copy(&root().join("crates/cli/tests/fixtures/wren"), &to);
    let mut body: Value =
        serde_json::from_str(&std::fs::read_to_string(to.join("body.json")).unwrap()).unwrap();
    body["dangles"] =
        json!([{ "name": "hair", "parent": "chest", "points": [[100, 120], [110, 160]] }]);
    std::fs::write(to.join("body.json"), body.to_string()).unwrap();
    std::fs::create_dir_all(to.join("moves")).unwrap();
    for (name, m) in moves() {
        std::fs::write(to.join(format!("moves/{name}.move.json")), m.to_string()).unwrap();
    }
    let one = |name: &str| anim_tool::lint(&project, "wren", Some(name)).unwrap();

    let slam = one("slam");
    for c in [
        "anim.lockstep",
        "anim.even-spacing",
        "anim.beat",
        "anim.coverage",
    ] {
        assert!(codes(&slam).contains(&c), "{c}: {slam:?}");
    }
    let names = one("names");
    let msgs: Vec<&str> = names.iter().map(|i| i.message.as_str()).collect();
    for m in [
        "curves or offsets name elbow.nope, which the body doesn't have",
        "hair.1 belongs to a dangle (it moves by itself); remove its keys",
        "colour or draw-order keys name cape, which isn't a piece",
        "beat at 40 is outside the move (0–20)",
        "beat at 8 is on wand.tip, which the body doesn't have",
    ] {
        assert!(msgs.contains(&m), "{m}: {msgs:?}");
    }
    assert!(
        msgs.iter()
            .any(|m| m.starts_with("follow keys name pair.arm.l"))
    );
    assert!(codes(&one("pop")).contains(&"anim.pop"));
    assert!(codes(&one("seam")).contains(&"anim.loop-seam"));
    let long = one("skill_9");
    let length = long.iter().find(|i| i.code == "anim.length").unwrap();
    assert_eq!(
        length.message,
        "12.50 s; the reference's skill is about 1.33 s"
    );

    // The whole character: body findings first, every move once.
    let all = anim_tool::lint(&project, "wren", None).unwrap();
    let coverage = all.iter().filter(|i| i.code == "anim.coverage").count();
    assert_eq!(coverage, moves().len());

    // Timing numbers from how the move is keyed.
    let m = anim_tool::measure(&project, "wren", "slam", None).unwrap();
    assert_eq!(m["move"]["medianGap"], json!(10.0));
    assert!(anim_tool::measure(&project, "wren", "nope", None).is_err());
}
