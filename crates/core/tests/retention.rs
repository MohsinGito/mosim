//! Retention's daemon side (doc 22) on a throwaway daemon: the `retention` topic folds dev plays
//! into traces, `retention.mode` saves who drives, `retention.clear` forgets plays, and the
//! checks catch a set that doesn't add up and a step marked in code but not listed.

use std::sync::Arc;

use mosim_core::Config;
use mosim_core::daemon::Daemon;
use mosim_core::rpc::Request;
use serde_json::{Value, json};

async fn call(daemon: &Arc<Daemon>, method: &str, params: Value) -> Result<Value, String> {
    let request: Request =
        serde_json::from_value(json!({ "method": method, "params": params })).unwrap();
    daemon.dispatch(request).await.map_err(|e| e.message)
}

#[tokio::test]
#[allow(clippy::too_many_lines)]
async fn retention_topic_plays_mode_and_checks() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    let retention = root.join(".mosim/content/retention");
    std::fs::create_dir_all(retention.join("players")).unwrap();
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(
        root.join("package.json"),
        r#"{ "dependencies": { "@mosim/runtime": "file:.mosim/runtime" } }"#,
    )
    .unwrap();
    std::fs::write(
        retention.join("steps.json"),
        r#"{ "steps": [ { "id": "move", "says": "Moves the hero" } ] }"#,
    )
    .unwrap();
    std::fs::write(
        retention.join("levels.json"),
        r#"{ "levels": [ { "id": "forest-1", "name": "Forest 1" } ] }"#,
    )
    .unwrap();
    std::fs::write(
        retention.join("sets.json"),
        r#"{ "sets": [ { "id": "launch", "mix": { "casual": 0.7, "ghost": 0.6 } } ] }"#,
    )
    .unwrap();
    std::fs::write(retention.join("players/casual.json"), r#"{ "skill": 0.4 }"#).unwrap();
    std::fs::write(
        root.join("src/hero.ts"),
        "const retention = this.mosim.retention;\nretention.step('first-kill');\nretention.level('forest-1').start();\n",
    )
    .unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Wren" }),
    )
    .await
    .unwrap();
    let project_id = summary["id"].as_str().unwrap().to_owned();

    // A game played in Play sent these over the live link.
    let project = mosim_project::Project::open(&root).unwrap();
    let events = [
        json!({ "t": 1000.0, "type": "session", "session": "s1", "playMs": 0 }),
        json!({ "t": 1200.0, "type": "step", "id": "move", "session": "s1", "playMs": 200 }),
        json!({ "t": 1300.0, "type": "level", "id": "forest-1", "outcome": "start", "session": "s1", "playMs": 300 }),
        json!({ "t": 9300.0, "type": "level", "id": "forest-1", "outcome": "fail", "session": "s1", "playMs": 8300 }),
    ];
    assert_eq!(
        mosim_engine::retention::append(&project, "a1b2", &events).unwrap(),
        4
    );
    assert!(mosim_engine::retention::append(&project, "../x", &events).is_err());

    let topic = format!("project/{project_id}/retention");
    let state = daemon.snapshot(&topic).await.unwrap();
    assert_eq!(state["present"], true);
    assert_eq!(state["mode"], "propose");
    assert_eq!(state["files"]["players"][0]["id"], "casual");
    let trace = &state["traces"][0];
    assert_eq!(trace["player"], "a1b2");
    assert_eq!(trace["steps"], json!(["move"]));
    assert_eq!(trace["levels"]["forest-1"]["fails"], 1);
    assert_eq!(trace["levels"]["forest-1"]["attempt_ms"], 8000.0);

    call(
        &daemon,
        "retention.mode",
        json!({ "project": project_id, "mode": "agent", "budget": 50000 }),
    )
    .await
    .unwrap();
    let state = daemon.snapshot(&topic).await.unwrap();
    assert_eq!(
        (state["mode"].clone(), state["budget"].clone()),
        (json!("agent"), json!(50000))
    );
    assert!(
        call(
            &daemon,
            "retention.mode",
            json!({ "project": project_id, "mode": "auto" })
        )
        .await
        .is_err()
    );

    // The checks: a set that doesn't add up, a missing player type, a step not listed.
    let checks = call(
        &daemon,
        "checks.run",
        json!({ "project": project_id, "kinds": ["refs"] }),
    )
    .await
    .unwrap();
    let refs = checks["reports"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["kind"] == "refs")
        .unwrap();
    let issues: Vec<String> = refs["issues"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| {
            format!(
                "{} {}",
                i["code"].as_str().unwrap(),
                i["ref"].as_str().unwrap_or("")
            )
        })
        .collect();
    assert!(issues.contains(&"retention.mix ".to_owned()), "{issues:?}");
    assert!(
        issues.contains(&"ref.missing step:first-kill".to_owned()),
        "{issues:?}"
    );
    assert!(
        issues.contains(&"ref.missing player:ghost".to_owned()),
        "{issues:?}"
    );

    call(&daemon, "retention.clear", json!({ "project": project_id }))
        .await
        .unwrap();
    let state = daemon.snapshot(&topic).await.unwrap();
    assert_eq!(state["traces"], json!([]));
}
