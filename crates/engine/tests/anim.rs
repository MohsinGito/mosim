//! Rigged characters (doc 19): create from a template, parts, moves, Use in game.

use mosim_engine::{anim, characters};
use mosim_project::{fsutil, schema};
use serde_json::{Value, json};

const PNG: &[u8] = &[137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0];

#[test]
#[allow(clippy::too_many_lines)]
fn rig_character_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    // A game on `@mosim/runtime`: Use in game registers it in the content folder.
    std::fs::write(
        dir.path().join("package.json"),
        r#"{ "dependencies": { "@mosim/runtime": "file:.mosim/runtime" } }"#,
    )
    .unwrap();
    let project =
        mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default()).unwrap();

    let entry = anim::create(&project, "ronin", "humanoid", Some("Ronin"), None).unwrap();
    assert!(entry.error.is_none(), "{:?}", entry.error);
    assert_eq!(entry.data["dim"], "rig");
    assert_eq!(entry.data["use"], "character");
    assert!(anim::create(&project, "ronin", "humanoid", None, None).is_err());
    assert!(anim::create(&project, "other", "no-such-template", None, None).is_err());
    let chest = anim::create(&project, "chest", "prop", None, None).unwrap();
    assert_eq!(chest.data["use"], "prop");
    let badge = anim::create(&project, "badge", "prop", None, Some("ui")).unwrap();
    assert_eq!(badge.data["use"], "ui");
    assert!(anim::create(&project, "odd", "prop", None, Some("nope")).is_err());

    let state = anim::state(&project, "ronin").unwrap();
    assert!(state.body_error.is_none(), "{:?}", state.body_error);
    let joints = state.body["joints"].as_array().unwrap();
    let hip = joints.iter().find(|j| j["name"] == "hip").unwrap();
    // 0.47 body heights above the ground at y 960 on the canvas.
    assert_eq!(hip["at"], json!([512.0, 584.0]));
    assert_eq!(hip["parent"], "root");

    // Parts: names cleaned, looks split, non-PNGs refused.
    let state = anim::add_parts(
        &project,
        "ronin",
        None,
        vec![
            ("Torso.png".into(), PNG.to_vec()),
            ("hand_f--Fist.png".into(), PNG.to_vec()),
        ],
    )
    .unwrap();
    let parts: Vec<_> = state
        .parts
        .iter()
        .map(|p| (p.name.as_str(), p.base.as_str(), p.look.as_deref()))
        .collect();
    assert_eq!(
        parts,
        [
            ("hand_f--fist", "hand_f", Some("fist")),
            ("torso", "torso", None)
        ]
    );
    assert!(
        anim::add_parts(
            &project,
            "ronin",
            None,
            vec![("x.png".into(), b"GIF89a".to_vec())]
        )
        .is_err()
    );

    // Outfit parts go in their own folder and are listed with it.
    let state = anim::add_parts(
        &project,
        "ronin",
        Some("knight"),
        vec![("Torso.png".into(), PNG.to_vec())],
    )
    .unwrap();
    let knight: Vec<_> = state
        .parts
        .iter()
        .filter(|p| p.outfit.is_some())
        .map(|p| (p.path.as_str(), p.outfit.as_deref()))
        .collect();
    assert_eq!(
        knight,
        [(
            ".mosim/characters/ronin/parts/knight/torso.png",
            Some("knight")
        )]
    );
    assert!(anim::add_parts(&project, "ronin", Some("Bad Name"), vec![]).is_err());

    // A body edit is schema-checked.
    let mut body = state.body.clone();
    body["pieces"] = json!([{ "name": "torso", "image": "parts/torso.png", "joint": "chest" }]);
    anim::save_body(&project, "ronin", &body).unwrap();
    body["template"] = json!("robot");
    assert!(anim::save_body(&project, "ronin", &body).is_err());

    // Moves; then Use in game lists them in the shipped file.
    let slash = json!({
        "name": "ignored", "kind": "action", "length": 40,
        "poses": [
            { "at": 0, "role": "ready" },
            { "at": 9, "role": "contact", "spacing": "snap",
              "hand.r": { "to": [72, 38], "in": "chest", "look": "fist" }, "foot.l": { "pin": true } }
        ],
        "beats": [ { "at": 9, "moment": "slash-hit" }, { "at": 9, "signal": "hit" }, { "at": 8, "flash": "#ffffff" } ]
    });
    let state = anim::save_move(&project, "ronin", "slash", &slash, None).unwrap();
    assert_eq!(state.moves.len(), 1);
    assert_eq!(state.moves[0].data["name"], "slash");
    assert!(state.moves[0].error.is_none(), "{:?}", state.moves[0].error);
    assert!(anim::save_move(&project, "ronin", "Bad Name", &slash, None).is_err());
    assert!(anim::save_move(&project, "ronin", "x", &json!({ "kind": "action" }), None).is_err());

    // Curves (fine keys, layers, tangents), colour and draw-order keys, outfits with tints.
    let master = json!({
        "kind": "action", "length": 40, "additive": false,
        "poses": [ { "at": 0 } ],
        "curves": { "elbow.r": { "rotate": [[3, 4], [5, -2, "step"], [7, 1, "smooth"], [9, 0, 0.5, -1]] } },
        "layers": [ { "name": "shake", "weight": 0.5, "mute": false,
                      "curves": { "chest": { "x": [[0, 0], [2, 3]] } } } ],
        "colors": { "*": [[0, "#ffffff"], [3, "#ff4040", "step"], [8, "#ffffffcc"]] },
        "order": [ { "at": 6, "front": ["arm_f"], "above": { "hand_f": "arm_f" } }, { "at": 20 } ]
    });
    let state = anim::save_move(&project, "ronin", "master", &master, None).unwrap();
    let m = state.moves.iter().find(|m| m.name == "master").unwrap();
    assert!(m.error.is_none(), "{:?}", m.error);
    let bad = json!({ "kind": "action", "length": 4, "poses": [ { "at": 0 } ],
                      "curves": { "chest": { "rotate": [[1, 2, "bouncy"]] } } });
    assert!(anim::save_move(&project, "ronin", "bad", &bad, None).is_err());
    anim::delete_move(&project, "ronin", "master").unwrap();
    let mut dressed = anim::state(&project, "ronin").unwrap().body;
    dressed["pieces"][0]["tint"] = json!("parts/torso--tint.png");
    dressed["outfits"] = json!([
        { "name": "knight", "looks": { "torso": "parts/knight/torso.png", "torso--fist": "parts/knight/fist.png" },
          "masks": { "torso": "parts/knight/torso--tint.png" }, "dangles": [] },
        { "name": "blue", "tints": { "*": "#3355cc" } }
    ]);
    anim::save_body(&project, "ronin", &dressed).unwrap();
    dressed["outfits"][1]["tints"] = json!({ "torso": "blue" });
    assert!(anim::save_body(&project, "ronin", &dressed).is_err());

    let registered = characters::register(&project, "ronin").unwrap();
    assert!(registered.registered);
    let shipped_path = project
        .content_dir()
        .join("characters/ronin.character.json");
    let shipped: Value = fsutil::read_json(&shipped_path).unwrap();
    assert_eq!(schema::validate("character", &shipped), Vec::new());
    assert_eq!(
        shipped["moves"],
        json!([{ "name": "slash", "kind": "action", "frames": 40, "fps": 30,
                 "beats": [ { "at": 9, "moment": "slash-hit" }, { "at": 9, "signal": "hit" } ] }])
    );

    // Rename and delete keep the shipped file in step.
    let idle = json!({ "name": "idle", "kind": "loop", "length": 80, "poses": [ { "at": 0 } ] });
    anim::save_move(&project, "ronin", "idle", &idle, None).unwrap();
    let state = anim::save_move(&project, "ronin", "strike", &slash, Some("slash")).unwrap();
    let names: Vec<_> = state.moves.iter().map(|m| m.name.as_str()).collect();
    assert_eq!(names, ["idle", "strike"]);
    assert!(anim::save_move(&project, "ronin", "idle", &slash, Some("strike")).is_err());
    let state = anim::delete_move(&project, "ronin", "idle").unwrap();
    assert_eq!(state.moves.len(), 1);
    let shipped: Value = fsutil::read_json(&shipped_path).unwrap();
    let shipped_names: Vec<_> = shipped["moves"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["name"].as_str().unwrap())
        .collect();
    assert_eq!(shipped_names, ["strike"]);

    // The schema check covers body and move files.
    let move_file = project
        .meta_dir()
        .join("characters/ronin/moves/strike.move.json");
    std::fs::write(
        &move_file,
        r#"{ "name": "other", "kind": "action", "length": 4, "poses": [ { "at": 0 } ] }"#,
    )
    .unwrap();
    let issues = mosim_engine::checks::schema::check_project(&project);
    assert!(
        issues.iter().any(|i| i.code == "schema.id"
            && i.path.as_deref() == Some(".mosim/characters/ronin/moves/strike.move.json")),
        "{issues:?}"
    );
}

/// Fit (the Body tab's button) runs in the Rust builder on the base parts and saves nothing.
#[test]
fn fit_places_the_template_on_the_parts_without_saving() {
    let dir = tempfile::tempdir().unwrap();
    let project =
        mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default()).unwrap();
    anim::create(&project, "wren", "blob", None, None).unwrap();
    let character = dir.path().join(".mosim/characters/wren");
    assert!(anim::fit_body(&project, "wren").is_err(), "no parts yet");
    let fixtures =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../cli/tests/fixtures/wren/parts");
    std::fs::create_dir_all(character.join("parts")).unwrap();
    for name in ["body.png", "face.png"] {
        std::fs::copy(fixtures.join(name), character.join("parts").join(name)).unwrap();
    }
    let before = std::fs::read_to_string(character.join("body.json")).unwrap();
    let body = anim::fit_body(&project, "wren").unwrap();
    let pieces: Vec<&str> = body["pieces"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|p| p["name"].as_str())
        .collect();
    assert_eq!(pieces.len(), 2, "{body}");
    assert!(pieces.contains(&"body") && pieces.contains(&"face"));
    assert_eq!(body["template"], "blob");
    assert_eq!(
        std::fs::read_to_string(character.join("body.json")).unwrap(),
        before
    );
}
