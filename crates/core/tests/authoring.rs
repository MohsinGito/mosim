//! Behaviors and "Make it a config" (doc 25 A7) on a throwaway daemon: the inspector reads a
//! behavior's settings from its source and edits the `new Bob(…)` call; a computed value becomes
//! a config knob plus the code that reads it, and one undo takes both back.

use std::path::Path;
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

const BOB: &str = r#"import { Behavior } from "@mosim/runtime/phaser";
export class Bob extends Behavior<Phaser.GameObjects.Image> {
  static settings = {
    height: { type: "number", default: 10, min: 0, max: 100 },
    speed: { type: "number", default: 1, applies: "restart" },
  };
}
"#;

const LEVEL: &str = r#"import { Bob } from "../behaviors/Bob";
export class Level extends Phaser.Scene {
  create() {
    const dino = this.add.image(this.scale.width / 2, 288, "dino");
    new Bob(dino, { height: 12, speed: 2 });
  }
}
"#;

/// A game on `@mosim/runtime` (made before doc 29).
const ON_RUNTIME: &str =
    r#"{ "dependencies": { "phaser": "3", "@mosim/runtime": "file:.mosim/runtime" } }"#;

async fn open(dir: &Path) -> (Arc<Daemon>, String) {
    open_with(dir, ON_RUNTIME).await
}

async fn open_with(dir: &Path, package: &str) -> (Arc<Daemon>, String) {
    let data = dir.join("data");
    let root = dir.join("game");
    std::fs::create_dir_all(root.join("src/scenes")).unwrap();
    std::fs::write(root.join("package.json"), package).unwrap();
    std::fs::create_dir_all(root.join("src/behaviors")).unwrap();
    std::fs::write(root.join("src/behaviors/Bob.ts"), BOB).unwrap();
    std::fs::write(root.join("src/scenes/Level.ts"), LEVEL).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Dino" }),
    )
    .await
    .unwrap();
    (daemon, summary["id"].as_str().unwrap().to_owned())
}

#[tokio::test(flavor = "multi_thread")]
async fn behavior_settings_are_read_and_edited() {
    let dir = tempfile::tempdir().unwrap();
    let (daemon, project) = open(dir.path()).await;
    let root = dir.path().join("game");
    let site = "src/scenes/Level.ts:5:5";
    let res = call(
        &daemon,
        "code.behavior",
        json!({ "project": project, "site": site, "class": "Bob" }),
    )
    .await
    .unwrap();
    assert_eq!(res["defFile"], "src/behaviors/Bob.ts", "{res}");
    assert_eq!(res["def"]["settings"][0]["name"], "height");
    assert_eq!(res["info"]["props"]["height"]["value"], 12);

    let code = json!({ "ctorArg": 0, "ctorKey": "height" });
    // Out of range: refused against Bob's settings, nothing written.
    let out = call(
        &daemon,
        "code.edit",
        json!({ "project": project, "site": site, "behavior": "Bob",
                "changes": [{ "prop": "height", "before": 12, "after": 500, "code": code }] }),
    )
    .await
    .unwrap();
    assert!(
        out["refused"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("at most 100")
    );
    let out = call(
        &daemon,
        "code.edit",
        json!({ "project": project, "site": site, "behavior": "Bob",
                "changes": [{ "prop": "height", "before": 12, "after": 30, "code": code }] }),
    )
    .await
    .unwrap();
    assert_eq!(out["written"], json!(["height"]));
    let text = std::fs::read_to_string(root.join("src/scenes/Level.ts")).unwrap();
    assert!(text.contains("new Bob(dino, { height: 30, speed: 2 })"));
}
