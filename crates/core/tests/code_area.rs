//! The Code area's file list on a throwaway daemon: every folder shows, what git ignores is
//! marked, `.git` and `.DS_Store` stay out; hand saves land on disk.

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

#[tokio::test(flavor = "multi_thread")]
async fn the_file_list_shows_everything_and_marks_what_git_ignores() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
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
    let project = summary["id"].as_str().unwrap().to_owned();

    for dir in [".git", "src", "dist", "node_modules/phaser"] {
        std::fs::create_dir_all(root.join(dir)).unwrap();
    }
    std::fs::write(root.join(".gitignore"), "dist/\nnode_modules/\n.env\n").unwrap();
    std::fs::write(root.join(".env"), "KEY=1\n").unwrap();
    std::fs::write(root.join(".DS_Store"), "").unwrap();
    std::fs::write(root.join("src/main.ts"), "let a = 1;\n").unwrap();
    std::fs::write(root.join("node_modules/phaser/index.js"), "\n").unwrap();

    let top = call(
        &daemon,
        "code.dir",
        json!({ "project": project, "dir": "" }),
    )
    .await
    .unwrap();
    let entries = top.as_array().unwrap();
    let find = |name: &str| entries.iter().find(|e| e["name"] == name).cloned();
    assert!(find(".git").is_none(), "{top}");
    assert!(find(".DS_Store").is_none(), "{top}");
    assert_eq!(find("src").unwrap()["ignored"], false);
    assert_eq!(find("dist").unwrap()["ignored"], true);
    assert_eq!(find("node_modules").unwrap()["ignored"], true);
    assert_eq!(find(".env").unwrap()["ignored"], true);
    assert_eq!(find(".gitignore").unwrap()["ignored"], false);
    assert_eq!(find(".mosim").unwrap()["isDir"], true);
    // Folders first.
    assert_eq!(entries[0]["isDir"], true);

    let inner = call(
        &daemon,
        "code.dir",
        json!({ "project": project, "dir": "node_modules/phaser" }),
    )
    .await
    .unwrap();
    assert_eq!(inner[0]["path"], "node_modules/phaser/index.js");
    assert!(
        call(
            &daemon,
            "code.dir",
            json!({ "project": project, "dir": "../" })
        )
        .await
        .is_err()
    );

    call(
        &daemon,
        "code.save",
        json!({ "project": project, "path": "src/main.ts", "text": "let a = 2;\n" }),
    )
    .await
    .unwrap();
    assert_eq!(
        std::fs::read_to_string(root.join("src/main.ts")).unwrap(),
        "let a = 2;\n"
    );
    assert!(
        call(
            &daemon,
            "code.save",
            json!({ "project": project, "path": "src/new.ts", "text": "" })
        )
        .await
        .is_err()
    );
}
