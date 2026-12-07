//! `mosim ref fetch` end to end with fake tools (doc 21): `toolPaths` in the settings point
//! apkeep and goopdl at scripts, the link's stores are already resolved, so no network and no
//! real store. The mirror has nothing, anonymous Play has the game, iOS asks for its tool.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::process::Command;

use mosim_project::init::{InitOptions, init};

fn script(path: &Path, body: &str) -> PathBuf {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path.to_owned()
}

fn mosim(home: &Path, game: &Path, args: &[&str]) -> (bool, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_mosim"))
        .args(args)
        .arg("--project")
        .arg(game)
        .env("MOSIM_HOME", home)
        .env("MOSIM_DATA_DIR", home)
        .env("MOSIM_KEYCHAIN", "off")
        .output()
        .unwrap();
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    (out.status.success(), text)
}

#[test]
fn fetch_tries_the_ways_and_makes_an_app_source() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let bin = tmp.path().join("bin");
    let game = tmp.path().join("game");
    init(&game, InitOptions::default()).unwrap();
    let apkeep = script(
        &bin.join("apkeep"),
        "echo 'app not found on APKPure' >&2; exit 1",
    );
    let goopdl = script(
        &bin.join("goopdl"),
        r#"out=""; while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done
printf 'PK\003\004base' > "$out/com.example.critters-10402.apk"
printf 'PK\003\004split' > "$out/com.example.critters-10402-config.arm64_v8a.apk""#,
    );
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(
        home.join("settings.json"),
        serde_json::json!({
            "toolPaths": { "apkeep": apkeep, "goopdl": goopdl, "ipatool": "/nonexistent/ipatool" }
        })
        .to_string(),
    )
    .unwrap();
    // A link whose stores were resolved when it was added.
    let link = game.join(".mosim/reference/critters/source.json");
    std::fs::create_dir_all(link.parent().unwrap()).unwrap();
    std::fs::write(
        &link,
        serde_json::json!({
            "id": "critters",
            "kind": "link",
            "name": "appmagic.rocks",
            "origin": "https://appmagic.rocks/iphone/clash-of-critters/6741567125",
            "link": "web",
            "added": 1.0,
            "scanned": true,
            "app": {
                "name": "Clash of Critters",
                "android": "com.example.critters",
                "ios": { "trackId": "6741567125" },
                "matchedBy": "link"
            }
        })
        .to_string(),
    )
    .unwrap();

    let (ok, out) = mosim(&home, &game, &["ref", "fetch", "critters"]);
    assert!(ok, "{out}");
    assert!(
        out.starts_with("Clash of Critters  android com.example.critters  ios 6741567125"),
        "{out}"
    );
    assert!(
        out.contains("android  apkpure       failed: app not found"),
        "{out}"
    );
    assert!(
        out.contains("android  play-anon     ok  v10402  base + 1 split"),
        "{out}"
    );
    assert!(out.contains("→ source clash-of-critters-android"), "{out}");
    assert!(
        out.contains("ios      appstore      needs: ipatool is not installed"),
        "{out}"
    );
    assert!(
        out.contains("decode it: mosim ref decode clash-of-critters-android"),
        "{out}"
    );

    let (ok, out) = mosim(
        &home,
        &game,
        &["ref", "status", "clash-of-critters-android"],
    );
    assert!(ok, "{out}");
    assert!(out.contains("clash-of-critters-android  app"), "{out}");

    // The ways, with their tools and health.
    let (ok, out) = mosim(&home, &game, &["ref", "fetch", "--ways"]);
    assert!(ok, "{out}");
    assert!(out.contains("play-anon"), "{out}");
    assert!(out.contains("goopdl ok"), "{out}");
    assert!(out.contains("ipatool missing"), "{out}");
    assert!(out.contains("ask: Apple ID not set"), "{out}");
    let health = std::fs::read_to_string(home.join("fetch/health.json")).unwrap();
    assert!(health.contains("play-anon"), "{health}");

    let (ok, out) = mosim(
        &home,
        &game,
        &["ref", "fetch", "critters", "--platform", "mars"],
    );
    assert!(!ok);
    assert!(out.contains("android or ios"), "{out}");
}
