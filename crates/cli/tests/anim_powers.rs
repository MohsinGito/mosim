//! The building powers through the CLI (doc 19, engine split): handles (live aim), follows,
//! points, hit shapes, masks, shape keys, slant, dark tints and mix times all reach the shipped
//! rig; a broken move file is not baked; the lint warns about a bendy piece without a mesh.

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

fn write_move(character: &Path, name: &str, data: &Value) {
    std::fs::write(
        character.join("moves").join(format!("{name}.move.json")),
        serde_json::to_string_pretty(data).unwrap(),
    )
    .unwrap();
}

#[test]
#[allow(clippy::too_many_lines)]
fn every_building_power_reaches_the_shipped_rig() {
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
    std::fs::create_dir_all(character.join("moves")).unwrap();

    // Phase 0: a body rewritten without its bendy piece's mesh; the lint says so.
    let body_path = character.join("body.json");
    let mut body: Value =
        serde_json::from_str(&std::fs::read_to_string(&body_path).unwrap()).unwrap();
    body["pieces"][0].as_object_mut().unwrap().remove("mesh");
    std::fs::write(&body_path, serde_json::to_string_pretty(&body).unwrap()).unwrap();
    let (_, out) = mosim(root, &["anim", "lint", "wren"]);
    assert!(out.contains("bendy piece without mesh: body"), "{out}");

    let ok = |args: &[&str]| {
        let (ok, out) = mosim(root, args);
        assert!(ok, "{args:?}: {out}");
        out
    };
    let out = ok(&[
        "anim", "handle", "wren", "add", "gaze", "--joint", "head", "--aim", "--live",
    ]);
    assert!(out.contains("joint gaze.aim"), "{out}");
    ok(&[
        "anim",
        "follow",
        "wren",
        "add",
        "sway",
        "--joints",
        "head",
        "--target",
        "chest",
        "--local",
        "--relative",
        "--mix",
        "rotate=0.5",
    ]);
    ok(&[
        "anim", "point", "wren", "add", "spark", "--joint", "head", "--at", "82,111",
    ]);
    let out = ok(&[
        "anim",
        "hitbox",
        "wren",
        "add",
        "hurt",
        "--from",
        "body,face",
    ]);
    assert!(out.contains("points around body, face"), "{out}");
    ok(&[
        "anim",
        "mask",
        "wren",
        "add",
        "window",
        "--joint",
        "root",
        "--polygon",
        "50,80,150,80,150,180,50,180",
        "--from",
        "face",
    ]);
    let out = ok(&[
        "anim", "path", "wren", "add", "spine", "--along", "body", "--count", "3",
    ]);
    assert!(out.contains("spine.1, spine.2, spine.3"), "{out}");
    // A handle whose chain isn't the joint's parents is reported.
    let (ok_bad, out) = mosim(
        root,
        &[
            "anim", "handle", "wren", "add", "bad", "--joint", "head", "--chain", "hip",
        ],
    );
    assert!(
        !ok_bad && out.contains("hip is not the parent of head"),
        "{out}"
    );
    mosim(root, &["anim", "handle", "wren", "remove", "bad"]);

    // The body gets its mesh (the bake remeshes bendy pieces), then a shape key on it.
    write_move(
        &character,
        "idle",
        &json!({ "name": "idle", "kind": "loop", "length": 30, "poses": [
            { "at": 0, "role": "ready" },
            { "at": 15, "role": "breakdown", "chest": { "shear": 8 } }
        ]}),
    );
    ok(&["anim", "bake", "wren"]);
    let out = ok(&[
        "anim",
        "shape",
        "wren",
        "body",
        "add",
        "puff",
        "--bulge",
        "100,140,40,6",
    ]);
    assert!(
        out.contains("shape body.puff: moves") && !out.contains("moves 0 vertices"),
        "{out}"
    );
    write_move(
        &character,
        "hop",
        &json!({ "name": "hop", "kind": "action", "length": 20, "poses": [
            { "at": 0, "role": "ready" },
            { "at": 10, "role": "contact", "hip": { "y": 10 } },
            { "at": 20, "role": "settle" }
        ],
        "shapes": { "body.puff": [[0, 0], [10, 1], [20, 0]] },
        "paths": { "spine": [[0, 0], [20, 0.5]] },
        "colors": { "body": [[0, "#ffffff", "#000000"], [10, "#ff8080", "#401020"], [20, "#ffffff", "#000000"]] },
        "beats": [{ "at": 10, "moment": "hop" }]
        }),
    );
    ok(&["anim", "mix", "wren", "idle", "hop", "0.2"]);
    // A move that doesn't match the schema is left out, and the bake says why.
    write_move(
        &character,
        "broken",
        &json!({ "name": "broken", "kind": "sideways" }),
    );

    let (_, out) = mosim(root, &["anim", "bake", "wren"]);
    assert!(
        out.contains("failed broken: not baked, the file doesn't match the move schema"),
        "{out}"
    );
    let rig: Value = serde_json::from_str(
        &std::fs::read_to_string(root.join("src/characters/wren.rig.json")).unwrap(),
    )
    .unwrap();
    assert!(rig["moves"].get("broken").is_none());
    let reach = &rig["reaches"][0];
    assert_eq!(reach["name"], "gaze");
    assert_eq!(reach["target"], "gaze.aim");
    assert_eq!(reach["mix"], 0.0);
    assert_eq!(rig["follows"][0]["name"], "sway");
    assert_eq!(rig["follows"][0]["joints"], json!(["head"]));
    assert_eq!(
        rig["mixes"],
        json!([{ "from": "idle", "to": "hop", "duration": 0.2 }])
    );
    let looks = &rig["outfits"][0]["looks"];
    assert_eq!(looks["spark"]["spark"]["type"], "point");
    assert_eq!(looks["hurt"]["hurt"]["type"], "box");
    assert_eq!(looks["window"]["window"]["type"], "clip");
    assert!(
        rig["moves"]["idle"]["joints"]["chest"]["shear"].is_object(),
        "{}",
        rig["moves"]["idle"]
    );
    let hop = &rig["moves"]["hop"];
    assert_eq!(hop["deforms"][0]["piece"], "body");
    assert!(hop["paths"]["spine"]["position"].is_object(), "{hop}");
    assert_eq!(
        rig["paths"][0]["joints"],
        json!(["spine.1", "spine.2", "spine.3"])
    );
    assert!(hop["deforms"][0]["keys"]["n"].as_u64().unwrap() > 0);
    assert_eq!(hop["darks"]["body"]["n"], 3, "{hop}");
    let body_piece = rig["pieces"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "body")
        .unwrap();
    assert_eq!(body_piece["dark"], json!([0, 0, 0]));

    // The x-ray draws over the render.
    let out = ok(&["show", "move:wren/hop", "--sheet", "--xray"]);
    assert!(
        out.starts_with(".mosim/local/show/move-wren-hop/strip.png"),
        "{out}"
    );
    let sheet = root.join(".mosim/local/show/move-wren-hop/strip.png");
    assert!(std::fs::read(&sheet).unwrap().starts_with(b"\x89PNG"));
    if let Ok(keep) = std::env::var("MOSIM_KEEP_RENDER") {
        std::fs::copy(sheet, keep).unwrap();
    }
}
