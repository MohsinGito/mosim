//! Animation agents and the game (doc 19, A4 and A5) on a throwaway daemon with a fake Claude Code
//! (never a paid CLI): "Give the slime a full monster action set" briefs the agent with the body
//! and the CLI loop, ends with nine moves that pass the move checks, the user retimes one by hand,
//! and Use in game bakes a rig the game plays, re-baked after the retime.
#![cfg(unix)]

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use mosim_core::Config;
use mosim_core::daemon::Daemon;
use mosim_core::rpc::Request;
use serde_json::{Value, json};

async fn call(daemon: &Arc<Daemon>, method: &str, params: Value) -> Result<Value, String> {
    let request: Request =
        serde_json::from_value(json!({ "method": method, "params": params })).unwrap();
    daemon.dispatch(request).await.map_err(|e| e.message)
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

const SET: [&str; 9] = [
    "block", "die", "hit", "idle", "knock_up", "run", "skill_1", "skill_2", "stun",
];

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::too_many_lines)]
async fn a_monster_action_set_passes_the_checks_and_ships() {
    if which::which("node").is_err() {
        eprintln!("skipped: the animation tool needs node");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    // A game on `@mosim/runtime`: Use in game registers it in the content folder.
    std::fs::write(
        root.join("package.json"),
        r#"{ "dependencies": { "@mosim/runtime": "file:.mosim/runtime" } }"#,
    )
    .unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let fake = fixtures.join("fake-claude-anim.sh");
    let mut settings = call(&daemon, "settings.get", json!({})).await.unwrap();
    settings["harnessPaths"] = json!({ "claude-code": fake.display().to_string() });
    call(&daemon, "settings.set", json!({ "settings": settings }))
        .await
        .unwrap();
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Slime Den", "engine": "phaser" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();

    // A slime fitted on the blob template, with its parts (as the Body tab leaves it).
    call(
        &daemon,
        "anim.create",
        json!({ "project": project, "id": "slime", "template": "blob" }),
    )
    .await
    .unwrap();
    copy_dir(
        &fixtures.join("slime"),
        &root.join(".mosim/characters/slime"),
    );

    // The dock's ask: section animation, job set (picked from the words), the character.
    let session = call(
        &daemon,
        "session.start",
        json!({
            "project": project,
            "title": "Give the slime a full monster action set",
            "item": "slime-den|character:slime",
            "request": {
                "section": "animation",
                "job": "set",
                "targets": ["character:slime"],
                "task": "Give the slime a full monster action set",
                "attachments": ["character:slime"],
                "checklist": []
            }
        }),
    )
    .await
    .unwrap();
    assert_eq!(session["section"], "animation");
    let id = session["id"].as_str().unwrap().to_owned();
    let deadline = Instant::now() + Duration::from_secs(120);
    let record = loop {
        let list = daemon
            .snapshot(&format!("project/{project}/sessions"))
            .await
            .unwrap();
        let record = list
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == id.as_str())
            .cloned()
            .unwrap();
        if matches!(
            record["status"].as_str(),
            Some("done" | "waiting" | "failed" | "stopped")
        ) {
            break record;
        }
        assert!(Instant::now() < deadline, "session never settled: {record}");
        tokio::time::sleep(Duration::from_millis(200)).await;
    };
    assert_eq!(record["status"], "done", "{record}");

    // The brief points at the body (the agent reads it) and carries the section's loop.
    let brief = std::fs::read_to_string(root.join(".anim-brief.txt")).unwrap();
    assert!(brief.contains("`mosim anim body slime`"), "{brief}");
    assert!(!brief.contains("slime · blob"), "{brief}");
    assert!(
        brief.contains("Give the slime a full monster action set"),
        "{brief}"
    );

    // Nine moves, every one passing the move checks.
    let project_dir = mosim_project::Project::open(&root).unwrap();
    let state =
        serde_json::to_value(mosim_engine::anim_tool::lint(&project_dir, "slime", None).unwrap())
            .unwrap();
    let findings: Vec<&Value> = state
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["severity"] != "info")
        .collect();
    assert!(findings.is_empty(), "{findings:#?}");
    let anim = daemon
        .snapshot(&format!("project/{project}/anim/slime"))
        .await
        .unwrap();
    let mut names: Vec<String> = anim["moves"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            assert!(m["error"].is_null(), "{m}");
            m["name"].as_str().unwrap().to_owned()
        })
        .collect();
    names.sort();
    assert_eq!(names, SET);

    // A contact sheet the agent (or the tab) looks at.
    let rendered = mosim_engine::anim_tool::render(
        &project_dir,
        "slime",
        "skill_1",
        &mosim_engine::anim_tool::RenderMode::Poses,
        false,
        None,
    )
    .unwrap();
    let render = serde_json::to_value(&rendered).unwrap();
    assert!(
        std::path::Path::new(render["out"].as_str().unwrap()).is_file(),
        "{render}"
    );
    assert_eq!(render["cells"].as_array().unwrap().len(), 5, "{render}");

    // Use in game bakes the rig the game plays.
    call(
        &daemon,
        "character.register",
        json!({ "project": project, "id": "slime" }),
    )
    .await
    .unwrap();
    let rig_path = root.join(".mosim/content/characters/slime.rig.json");
    let rig: Value = serde_json::from_str(&std::fs::read_to_string(&rig_path).unwrap()).unwrap();
    assert_eq!(rig["moves"].as_object().unwrap().len(), 9);
    assert_eq!(rig["moves"]["skill_1"]["events"][0]["string"], "slime-hit");
    let shipped: Value = serde_json::from_str(
        &std::fs::read_to_string(root.join(".mosim/content/characters/slime.character.json"))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(shipped["rig"], "characters/slime.rig.json");
    assert_eq!(shipped["moves"].as_array().unwrap().len(), 9);
    let before = rig["moves"]["hit"]["length"].as_f64().unwrap();

    // The user retimes the hit by hand (the tab's drag saves the move); the rig follows.
    let mut hit = anim["moves"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["name"] == "hit")
        .unwrap()["data"]
        .clone();
    hit["length"] = json!(24);
    hit["poses"][3]["at"] = json!(23);
    call(
        &daemon,
        "anim.move.save",
        json!({ "project": project, "id": "slime", "name": "hit", "data": hit }),
    )
    .await
    .unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let rig: Value =
            serde_json::from_str(&std::fs::read_to_string(&rig_path).unwrap()).unwrap();
        let after = rig["moves"]["hit"]["length"].as_f64().unwrap();
        if (after - 0.8).abs() < 1e-3 {
            assert!(after > before);
            break;
        }
        assert!(
            Instant::now() < deadline,
            "the rig was never re-baked (hit is {after} s)"
        );
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    // The checks report it too (advisory, never errors).
    let checks = call(
        &daemon,
        "checks.run",
        json!({ "project": project, "kinds": ["refs"] }),
    )
    .await;
    if let Ok(reports) = checks {
        let text = reports.to_string();
        assert!(!text.contains("\"code\":\"anim.bake\""), "{text}");
    }
}
