use std::io::Cursor;

use mosim_media::{Chunk, FragmentWriter, TrackConfig, TrackKind};

use super::*;

/// A 3-second 1280×720 60 fps recording in Studio's captures.
fn recording(project: &Project, name: &str) -> String {
    let avcc = vec![
        1, 0x64, 0, 0x33, 0xFF, 0xE1, 0, 8, 0x67, 0x64, 0, 0x33, 0xAC, 0xD9, 0x40, 0x78, 1, 0, 4,
        0x68, 0xEB, 0xE3, 0xCB,
    ];
    let tracks = [TrackConfig {
        kind: TrackKind::Video,
        codec: "avc1.640033".into(),
        width: 1280,
        height: 720,
        sample_rate: 0,
        channels: 0,
        description: avcc,
    }];
    let mut w = FragmentWriter::new(Cursor::new(Vec::new()), &tracks).unwrap();
    for f in 0..180i64 {
        w.push(Chunk {
            track: 0,
            key: f % 60 == 0,
            ts: f * 1_000_000 / 60,
            dur: 16_667,
            data: vec![0, 0, 0, 1, 0x65],
        })
        .unwrap();
    }
    let (out, _) = w.finish().unwrap();
    let path = crate::studio::capture_path(project, name, "mp4").unwrap();
    std::fs::write(&path, out.into_inner()).unwrap();
    project.relative(&path).unwrap()
}

#[test]
fn create_apply_undo_redo() {
    let dir = tempfile::tempdir().unwrap();
    let project =
        mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default()).unwrap();
    let clip = recording(&project, "boss run");
    let s = create(
        &project,
        "Launch trailer",
        std::slice::from_ref(&clip),
        None,
    )
    .unwrap();
    assert_eq!(s.id, "launch-trailer");
    assert_eq!((s.doc.settings.width, s.doc.settings.height), (1280, 720));
    assert!((s.doc.settings.fps - 60.0).abs() < f64::EPSILON);
    let c = &s.doc.tracks[0].clips[0];
    assert!((c.out - 3_000_000).abs() < 20_000, "{}", c.out);
    assert!(!s.can_undo);

    // Edits don't show up as a Studio media folder.
    assert!(crate::studio::list(&project).iter().all(|p| p.id != EDITS));
    assert_eq!(list(&project)[0].cover.as_deref(), Some(clip.as_str()));

    let split = EditOp::Split {
        clip: "c1".into(),
        at: 1_000_000,
        new_id: "c2".into(),
    };
    let s = apply_ops(&project, &s.id, &[split]).unwrap();
    assert_eq!(s.doc.tracks[0].clips.len(), 2);
    assert!(s.can_undo && s.rev == 1);
    // The file on disk has it.
    assert_eq!(open(&project, &s.id).unwrap().doc, s.doc);

    // A refused op changes nothing.
    let bad = EditOp::Move {
        clip: "c2".into(),
        start: 0,
        track: None,
    };
    assert!(apply_ops(&project, &s.id, &[bad]).is_err());
    assert_eq!(open(&project, &s.id).unwrap().rev, 1);

    let back = undo(&project, &s.id, false).unwrap();
    assert_eq!(back.doc.tracks[0].clips.len(), 1);
    assert!(back.can_redo && !back.can_undo);
    let fwd = undo(&project, &s.id, true).unwrap();
    assert_eq!(fwd.doc, s.doc);

    // A second edit from the same name gets its own id; delete removes it.
    let other = create(&project, "Launch trailer", &[], None).unwrap();
    // Made for a format: its first shape and its mark.
    let ad = create(&project, "Boss ad", &[], Some("video-ad")).unwrap();
    assert_eq!(
        (ad.doc.settings.width, ad.doc.settings.height),
        (1080, 1920)
    );
    assert_eq!(ad.doc.format.as_deref(), Some("video-ad"));
    assert!(create(&project, "x", &[], Some("image-ad")).is_err());
    // An agent's new edit is work at once, not an edit only opened.
    let changed = |id: &str| list(&project).iter().any(|e| e.id == id && e.changed);
    assert!(!changed(&ad.id));
    keep(&project, &ad.id).unwrap();
    assert!(changed(&ad.id));
    assert_eq!(other.id, "launch-trailer-2");
    delete(&project, &other.id).unwrap();
    assert!(open(&project, &other.id).is_err());
    let left = list(&project);
    assert_eq!(left.len(), 2);
    assert!(left.iter().any(|e| e.format.as_deref() == Some("video-ad")));
}

#[test]
fn refuses_files_outside_studio() {
    let dir = tempfile::tempdir().unwrap();
    let project =
        mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default()).unwrap();
    assert!(create(&project, "x", &["package.json".into()], None).is_err());
    assert!(create(&project, "x", &["../secret.mp4".into()], None).is_err());
}
