//! The game's own content files (doc 30) on a throwaway daemon: a screen in the game's source is
//! listed, a hand edit is saved to that file (not Mosim's folder), and undo restores it.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use mosim_core::Config;
use mosim_core::daemon::Daemon;
use mosim_core::rpc::Request;
use serde_json::{Value, json};

async fn call(daemon: &Arc<Daemon>, method: &str, params: Value) -> Result<Value, String> {
    let request: Request =
        serde_json::from_value(json!({ "method": method, "params": params })).unwrap();
    daemon.dispatch(request).await.map_err(|e| e.message)
}

const SHOP: &str = r#"{
  "states": { "default": { "coins": 120 }, "broke": { "coins": 0 } },
  "root": {
    "name": "Shop",
    "type": "group",
    "children": [
      { "name": "Buy", "actor": "button", "bind": "buy", "rect": { "anchor": "bottom", "offset": [0, -40] } }
    ]
  }
}
"#;

const BUTTON: &str =
    r#"{ "root": { "name": "Button", "type": "shape", "rect": { "size": [260, 84] } } }"#;

const GAME: &str = r#"import { content } from "./content-loader";
export class Game extends Phaser.Scene {
  create() {
    content.screen(this, "shop", { coins: 120 }).on("buy", () => content.feel(this, "crit"));
  }
}
"#;

async fn open(dir: &Path) -> (Arc<Daemon>, String, std::path::PathBuf) {
    let data = dir.join("data");
    let root = dir.join("game");
    std::fs::create_dir_all(root.join("src/ui")).unwrap();
    std::fs::write(root.join("src/ui/shop.screen.json"), SHOP).unwrap();
    std::fs::write(root.join("src/ui/button.actor.json"), BUTTON).unwrap();
    std::fs::write(root.join("src/crit.feel.json"), r#"{ "layers": [] }"#).unwrap();
    std::fs::write(root.join("src/Game.ts"), GAME).unwrap();
    let config =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config);
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Shop" }),
    )
    .await
    .unwrap();
    (daemon, summary["id"].as_str().unwrap().to_owned(), root)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_screen_in_the_games_source_is_listed_edited_saved_and_undone() {
    let dir = tempfile::tempdir().unwrap();
    let (daemon, project, root) = open(dir.path()).await;
    let file = "/src/ui/shop.screen.json";
    let on_disk = root.join("src/ui/shop.screen.json");

    // Listed with the kinds Play's lists show, the states the file carries, and code's uses.
    let uses = call(
        &daemon,
        "index.uses",
        json!({ "project": project, "ref": "ui:shop" }),
    )
    .await
    .unwrap();
    assert!(uses.to_string().contains("src/Game.ts"), "{uses}");
    let button = call(
        &daemon,
        "index.uses",
        json!({ "project": project, "ref": "actor:button" }),
    )
    .await
    .unwrap();
    assert!(button.to_string().contains("shop.screen.json"), "{button}");
    let feel = call(
        &daemon,
        "index.uses",
        json!({ "project": project, "ref": "moment:crit" }),
    )
    .await
    .unwrap();
    assert!(feel.to_string().contains("src/Game.ts"), "{feel}");

    // A drag in Scene view: the patch is applied and the game's own file is written.
    let pointer = "/root/children/0/rect/offset";
    let doc = call(
        &daemon,
        "content.patch",
        json!({ "project": project, "file": file, "label": "Move",
                "ops": [{ "op": "replace", "path": pointer, "value": [10, -80] }] }),
    )
    .await
    .unwrap();
    assert_eq!(doc["value"].pointer(pointer), Some(&json!([10, -80])));
    let saved =
        || -> Value { serde_json::from_str(&std::fs::read_to_string(&on_disk).unwrap()).unwrap() };
    let mut waited = 0;
    while saved().pointer(pointer) != Some(&json!([10, -80])) {
        assert!(waited < 40, "the file was never written");
        tokio::time::sleep(Duration::from_millis(50)).await;
        waited += 1;
    }
    assert!(!root.join(".mosim/content/src").exists());

    // Undo puts the value back, in memory and in the file.
    call(&daemon, "content.undo", json!({ "project": project }))
        .await
        .unwrap();
    let doc = call(
        &daemon,
        "content.get",
        json!({ "project": project, "file": file }),
    )
    .await
    .unwrap();
    assert_eq!(doc["value"].pointer(pointer), Some(&json!([0, -40])));
    let mut waited = 0;
    while saved().pointer(pointer) != Some(&json!([0, -40])) {
        assert!(waited < 40, "undo was never written");
        tokio::time::sleep(Duration::from_millis(50)).await;
        waited += 1;
    }

    // The rest of the game's source stays out of reach.
    let err = call(
        &daemon,
        "content.patch",
        json!({ "project": project, "file": "/package.json", "ops": [] }),
    )
    .await
    .unwrap_err();
    assert!(err.contains("not an editable content file"), "{err}");
}
