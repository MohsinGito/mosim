use serde_json::json;

use super::*;
use crate::rig::png::{self, Bitmap};

fn project() -> (tempfile::TempDir, Project) {
    let dir = tempfile::tempdir().unwrap();
    let project =
        mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default()).unwrap();
    (dir, project)
}

fn req(what: &str) -> ShowRequest {
    ShowRequest {
        what: what.into(),
        ..ShowRequest::default()
    }
}

#[test]
fn times_are_one_frame_a_strip_or_the_whole_length() {
    assert_eq!(times(&req("scenario:a"), None).unwrap(), None);
    let at = ShowRequest {
        at: Some(2.4),
        ..req("scenario:a")
    };
    assert_eq!(times(&at, None).unwrap(), Some(vec![2.4]));
    // A moment with nothing asked: its whole length, 12 frames.
    let whole = times(&req("moment:hit"), Some(1.1)).unwrap().unwrap();
    assert_eq!(whole.len(), DEFAULT_FRAMES);
    assert!((whole[0] - 0.0).abs() < 1e-9 && (whole[11] - 1.1).abs() < 1e-9);
    let zoom = ShowRequest {
        from: Some(0.3),
        to: Some(0.7),
        frames: Some("5".into()),
        ..req("moment:hit")
    };
    let list = times(&zoom, Some(1.1)).unwrap().unwrap();
    assert_eq!(list.len(), 5);
    assert!((list[1] - 0.4).abs() < 1e-9);
    let backwards = ShowRequest {
        from: Some(2.0),
        to: Some(1.0),
        ..req("scenario:a")
    };
    assert!(times(&backwards, None).is_err());
    let no_end = ShowRequest {
        from: Some(1.0),
        ..req("scenario:a")
    };
    assert!(times(&no_end, None).is_err());
}

#[test]
fn a_moment_is_found_with_its_scenario_and_length() {
    let (_dir, project) = project();
    let feel = project.content_dir().join("feel");
    std::fs::create_dir_all(&feel).unwrap();
    std::fs::write(
        feel.join("fight.hit.feel.json"),
        json!({
            "id": "fight.hit", "see": "fight.win", "duration": 900,
            "layers": [{ "t": 120, "type": "particles", "duration": 900 }]
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        feel.join("pop.feel.json"),
        json!({ "id": "pop", "moment": "chest.open", "layers": [] }).to_string(),
    )
    .unwrap();
    let (see, ms) = moment(&project, "fight.hit").unwrap();
    assert_eq!(see, "fight.win");
    assert!((ms - 1020.0).abs() < 1e-9, "the last layer ends at 1.02 s");
    let err = moment(&project, "chest.open").unwrap_err().to_string();
    assert!(err.contains("no \"see\""), "{err}");
    assert!(moment(&project, "nope").is_err());
}

#[test]
fn staged_refs_get_their_stage_query() {
    let device = capture::device(&project().1, Some("iphone-se")).unwrap();
    let q = stage_query(&"ui:shop@long".parse().unwrap(), &device).unwrap();
    assert!(
        q.starts_with("mosim=layout&id=shop&state=long&device=iphone-se"),
        "{q}"
    );
    let q = stage_query(&"scene:frost-1".parse().unwrap(), &device).unwrap();
    assert!(q.starts_with("mosim=scene&scene=frost-1"), "{q}");
    assert!(stage_query(&"moment:hit".parse().unwrap(), &device).is_err());
}

#[test]
fn a_strip_lays_frames_in_rows_with_room_for_times() {
    let tmp = tempfile::tempdir().unwrap();
    let mut files = Vec::new();
    for (i, shade) in [40u8, 200].iter().enumerate() {
        let mut img = Bitmap::blank(100, 200);
        for px in img.data.chunks_exact_mut(4) {
            px.copy_from_slice(&[*shade, *shade, *shade, 255]);
        }
        let f = tmp.path().join(format!("f{i}.png"));
        png::write(&f, &img).unwrap();
        files.push(f);
    }
    let row: Vec<(&Path, f64)> = files.iter().map(|f| (f.as_path(), 0.5)).collect();
    let out = tmp.path().join("strip.png");
    strip::write(&[row.clone(), row], &out).unwrap();
    let img = png::read(&out).unwrap();
    // Two cells across (each 160 wide at the strip's height), two rows.
    assert_eq!(img.width, 8 + 2 * (160 + 8));
    assert_eq!(img.height, 8 + 2 * (320 + 26 + 8));
}

fn shot(t: f64, x: f64, zoom: f64, scale: f64) -> Shot {
    Shot {
        file: PathBuf::new(),
        t,
        numbers: Some(json!({
            "cameras": [{ "name": "fight", "x": x, "y": 0, "zoom": zoom }],
            "timeScale": scale
        })),
    }
}

#[test]
fn numbers_say_what_played_and_how_the_camera_moved() {
    let played = vec![
        json!({ "t": 0.0, "kind": "moment", "id": "fight.hit" }),
        json!({ "t": 0.0, "kind": "layer", "id": "particles", "label": "bloom", "of": "fight.hit" }),
        json!({ "t": 20.0, "kind": "sound", "id": "hit" }),
    ];
    let frames = vec![
        shot(0.0, 0.0, 1.0, 1.0),
        shot(33.3, 5.0, 1.0, 0.0001),
        shot(66.7, 2.0, 1.0, 0.0001),
        shot(100.0, 0.0, 1.0, 1.0),
    ];
    let lines = numbers::lines(&played, &frames, "px");
    assert_eq!(
        lines,
        vec![
            "played: moment fight.hit 0.00 · particles \"bloom\" 0.00 · sound hit 0.02",
            "camera: moved 5 px at 0.03 s, back by 0.10 s",
            "freeze: 0.03 to 0.07 s",
        ]
    );
}

#[test]
fn numbers_say_what_was_not_measured() {
    let frames = vec![shot(0.0, 0.0, 1.0, 1.0), shot(16.7, 0.0, 1.2, 1.0)];
    let lines = numbers::lines(&[], &frames, "px");
    assert_eq!(lines[0], "camera: didn't move");
    assert_eq!(
        lines[1],
        "camera zoom: 1.00 → 1.20 at 0.02 s, not back by 0.02 s"
    );
    assert_eq!(lines[2], "freeze: none");
    assert!(lines[3].starts_with("not measured: what played"));
    let one = numbers::lines(&[], &[shot(0.0, 0.0, 1.0, 1.0)], "px");
    assert!(one.last().unwrap().contains("fewer than two frames"));
}

#[test]
fn shown_files_land_in_one_folder_per_thing() {
    let (_dir, project) = project();
    let src = project.root().join("phone.png");
    png::write(&src, &Bitmap::blank(4, 4)).unwrap();
    let shown = single(&project, "device:pixel-8", &src).unwrap();
    let dir = project.local_dir().join("show/device-pixel-8");
    assert_eq!(shown.picture, ".mosim/local/show/device-pixel-8/frame.png");
    let saved: Shown = fsutil::read_json(&dir.join("show.json")).unwrap();
    assert_eq!(saved.what, "device:pixel-8");
    assert_eq!(saved.frames.len(), 1);
}

#[test]
fn unknown_kinds_and_devices_say_what_to_do() {
    let (_dir, project) = project();
    let err = render(&project, &req("shop")).unwrap_err().to_string();
    assert!(err.contains("ui:shop"), "{err}");
    let err = render(&project, &req("thing:x")).unwrap_err().to_string();
    assert!(err.contains("can't show thing"), "{err}");
}
