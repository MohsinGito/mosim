//! A game's recording over the live link: encoded chunks arrive as binary frames and the clip is
//! a playable MP4 the moment the game says it ended; "Save last…" writes the replay buffer.
#![cfg(unix)]

use std::sync::Arc;
use std::time::Duration;

use futures_util::SinkExt as _;
use mosim_core::Config;
use mosim_core::daemon::Daemon;
use mosim_core::rpc::Request;
use mosim_media::Chunk;
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::Message;

async fn call(daemon: &Arc<Daemon>, method: &str, params: Value) -> Result<Value, String> {
    let request: Request =
        serde_json::from_value(json!({ "method": method, "params": params })).unwrap();
    daemon.dispatch(request).await.map_err(|e| e.message)
}

const AVCC: [u8; 23] = [
    1, 0x64, 0, 0x33, 0xFF, 0xE1, 0, 8, 0x67, 0x64, 0, 0x33, 0xAC, 0xD9, 0x40, 0x78, 1, 0, 4, 0x68,
    0xEB, 0xE3, 0xCB,
];

fn config(replay: u32) -> Message {
    Message::text(
        json!({
            "type": "rec-config",
            "replaySeconds": replay,
            "tracks": [{
                "kind": "video", "codec": "avc1.640033", "width": 1280, "height": 720,
                "description": AVCC.to_vec()
            }]
        })
        .to_string(),
    )
}

/// `secs` seconds of 60 fps video chunks starting at `from` µs, a key frame each second.
fn frames(from: i64, secs: i64) -> Vec<Message> {
    (0..secs * 60)
        .map(|f| {
            Message::binary(
                Chunk {
                    track: 0,
                    key: f % 60 == 0,
                    ts: from + f * 16_667,
                    dur: 16_667,
                    data: vec![0, 0, 0, 2, 0x65, 0],
                }
                .encode(),
            )
        })
        .collect()
}

async fn wait_for(path: &std::path::Path) {
    for _ in 0..100 {
        if path.is_file() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{} never appeared", path.display());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_is_ready_when_it_ends() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let root = dir.path().join("game");
    std::fs::create_dir_all(&root).unwrap();
    let config_env =
        Config::from_lookup(|k| (k == "MOSIM_DATA_DIR").then(|| data.display().to_string()))
            .unwrap();
    let daemon = Daemon::new(config_env);
    let summary = call(
        &daemon,
        "project.init",
        json!({ "path": root.display().to_string(), "name": "Rec" }),
    )
    .await
    .unwrap();
    let project = summary["id"].as_str().unwrap().to_owned();

    let app = mosim_core::server::router(
        daemon.clone(),
        &mosim_core::server::ServerOptions::default(),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let url = format!("ws://{addr}/link?project={project}&session=game");
    let (mut ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();

    // Nothing kept yet: saving the replay says why.
    ws.send(config(2)).await.unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let early = call(
        &daemon,
        "studio.saveReplay",
        json!({ "project": project, "session": "game", "name": "early" }),
    )
    .await;
    assert!(early.unwrap_err().contains("nothing kept"));

    // A clip: start, 3 s of frames, a mark, end.
    ws.send(Message::text(
        json!({ "type": "rec-clip", "name": "Boss run" }).to_string(),
    ))
    .await
    .unwrap();
    for m in frames(10_000_000, 3) {
        ws.send(m).await.unwrap();
    }
    ws.send(Message::text(
        json!({ "type": "rec-mark", "ts": 11_500_000, "label": "Boss enters" }).to_string(),
    ))
    .await
    .unwrap();
    let stopped = std::time::Instant::now();
    ws.send(Message::text(json!({ "type": "rec-end" }).to_string()))
        .await
        .unwrap();

    let captures = root.join(".mosim/studio/captures");
    let marks = captures.join("boss-run.marks.json");
    wait_for(&marks).await;
    // Stop → clip ready (plan budget: under 300 ms).
    eprintln!("stop to ready: {:?}", stopped.elapsed());
    let clip = captures.join("boss-run.mp4");
    let p = mosim_media::probe(std::fs::File::open(&clip).unwrap()).unwrap();
    assert!(
        (p.duration_us - 3_000_000).abs() < 50_000,
        "{}",
        p.duration_us
    );
    assert_eq!((p.width, p.height), (1280, 720));
    let m: Value = serde_json::from_str(&std::fs::read_to_string(&marks).unwrap()).unwrap();
    assert_eq!(m["marks"][0]["label"], "Boss enters");
    assert!((m["marks"][0]["t"].as_f64().unwrap() - 1.5).abs() < 0.01);

    // The replay buffer kept the last 2 s (whole key-frame groups) of the same frames.
    let saved = call(
        &daemon,
        "studio.saveReplay",
        json!({ "project": project, "session": "game", "name": "Last moment" }),
    )
    .await
    .unwrap();
    assert_eq!(saved, ".mosim/studio/captures/last-moment.mp4");
    let p = mosim_media::probe(std::fs::File::open(root.join(saved.as_str().unwrap())).unwrap())
        .unwrap();
    assert!(p.duration_us >= 1_900_000, "{}", p.duration_us);

    // Settings round-trip, with unknown values put back to defaults.
    let s = call(
        &daemon,
        "studio.setRecordSettings",
        json!({ "project": project, "settings": { "fps": 120, "quality": "huge", "replaySeconds": 30 } }),
    )
    .await
    .unwrap();
    assert_eq!(s["fps"], 120);
    assert_eq!(s["quality"], "good");
    let back = call(
        &daemon,
        "studio.recordSettings",
        json!({ "project": project }),
    )
    .await
    .unwrap();
    assert_eq!(back, s);
}
