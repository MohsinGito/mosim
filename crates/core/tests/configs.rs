//! The Configs tab's daemon side (doc 18) on a throwaway daemon: the `configs` topic,
//! presets and "Knobs for this".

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
async fn configs_topic_presets_and_knobs_for() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(root.join(".mosim/content/config")).unwrap();
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(
        root.join(".mosim/content/config/player.json"),
        r#"{ "id": "player", "name": "Player",
             "values": { "jump": { "height": 420 }, "maxHp": 5 },
             "knobs": { "jump.height": { "says": "How high.", "min": 200, "max": 800, "key": true } },
             "presets": { "Easy": { "maxHp": 8 } } }"#,
    )
    .unwrap();
    std::fs::write(
        root.join("src/hero.ts"),
        "const h = this.mosim.config.get('player.jump.height', 400);\n",
    )
    .unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Hop" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();

    let state = daemon
        .snapshot(&format!("project/{project}/configs"))
        .await
        .unwrap();
    let knobs = &state["files"][0]["knobs"];
    assert_eq!(knobs[0]["path"], "jump.height");
    assert_eq!(knobs[0]["key"], true);
    assert_eq!(knobs[1]["needsWords"], true);

    call(
        &daemon,
        "config.preset",
        json!({ "project": project, "config": "player", "name": "Easy" }),
    )
    .await
    .unwrap();
    let doc = call(
        &daemon,
        "content.get",
        json!({ "project": project, "file": "config/player.json" }),
    )
    .await
    .unwrap();
    assert_eq!(doc["value"]["values"]["maxHp"], 8);

    let reads = call(
        &daemon,
        "config.knobsFor",
        json!({ "project": project, "code": "src/hero.ts:1" }),
    )
    .await
    .unwrap();
    assert_eq!(reads["reads"], json!(["player.jump.height"]));
    daemon.shutdown();
}
