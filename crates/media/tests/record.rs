//! A recording streamed into a fragmented MP4, read back; a cut-off file; the replay buffer.

use std::io::Cursor;

use mosim_media::{Chunk, FragmentWriter, ReplayRing, TrackConfig, TrackKind, probe};

/// A real `avcC` (High profile, level 5.1) with a tiny SPS/PPS.
const AVCC: [u8; 23] = [
    1, 0x64, 0, 0x33, 0xFF, 0xE1, 0, 8, 0x67, 0x64, 0, 0x33, 0xAC, 0xD9, 0x40, 0x78, 1, 0, 4, 0x68,
    0xEB, 0xE3, 0xCB,
];

fn tracks() -> Vec<TrackConfig> {
    vec![
        TrackConfig {
            kind: TrackKind::Video,
            codec: "avc1.640033".into(),
            width: 1920,
            height: 1080,
            sample_rate: 0,
            channels: 0,
            description: AVCC.to_vec(),
        },
        TrackConfig {
            kind: TrackKind::Audio,
            codec: "mp4a.40.2".into(),
            width: 0,
            height: 0,
            sample_rate: 48_000,
            channels: 2,
            description: vec![0x11, 0x90],
        },
    ]
}

/// `secs` of 60 fps video (a key frame each second) and AAC sound, interleaved by time.
fn chunks(secs: i64) -> Vec<Chunk> {
    let mut out = Vec::new();
    let frame = 1_000_000 / 60;
    for f in 0..secs * 60 {
        out.push(Chunk {
            track: 0,
            key: f % 60 == 0,
            ts: 5_000_000 + f * frame,
            dur: u32::try_from(frame).unwrap(),
            data: vec![0, 0, 0, 4, 0x65, 1, 2, 3],
        });
    }
    // AAC frames: 1024 samples at 48 kHz.
    let aac = 1024 * 1_000_000 / 48_000;
    let mut t = 0;
    while t < secs * 1_000_000 {
        out.push(Chunk {
            track: 1,
            key: true,
            ts: 5_000_000 + t,
            dur: u32::try_from(aac).unwrap(),
            data: vec![0x21; 12],
        });
        t += aac;
    }
    out.sort_by_key(|c| c.ts);
    out
}

#[test]
fn writes_a_playable_fragmented_file() {
    let mut w = FragmentWriter::new(Cursor::new(Vec::new()), &tracks()).unwrap();
    // Sound before the first key frame is dropped: the clip starts on a picture.
    w.push(Chunk {
        track: 1,
        key: true,
        ts: 4_000_000,
        dur: 0,
        data: vec![1],
    })
    .unwrap();
    for c in chunks(3) {
        w.push(c).unwrap();
    }
    let (out, len) = w.finish().unwrap();
    assert!((2_990_000..=3_010_000).contains(&len), "{len}");
    let bytes = out.into_inner();
    let p = probe(Cursor::new(&bytes)).unwrap();
    assert!(p.fragmented);
    assert!(p.has_video && p.has_audio);
    assert_eq!((p.width, p.height), (1920, 1080));
    assert_eq!(p.video_codec.as_deref(), Some("avc1"));
    assert!(
        (p.duration_us - 3_000_000).abs() < 30_000,
        "{}",
        p.duration_us
    );
    assert!((p.fps - 60.0).abs() < 0.5, "{}", p.fps);

    // Killed mid-write: everything up to the last whole fragment still reads.
    let cut = &bytes[..bytes.len() - 100];
    let p = probe(Cursor::new(cut)).unwrap();
    assert!(p.duration_us >= 1_900_000, "{}", p.duration_us);
}

#[test]
fn replay_keeps_the_last_seconds_from_a_key_frame() {
    let mut ring = ReplayRing::new(tracks(), 2);
    for c in chunks(6) {
        ring.push(c);
    }
    // At least 2 s, at most 2 s plus one key-frame group.
    assert!(
        (2_000_000..3_000_000).contains(&ring.span_us()),
        "{}",
        ring.span_us()
    );
    assert!(ring.bytes() > 0);
    let (out, len) = ring.save(Cursor::new(Vec::new())).unwrap();
    assert!(len >= 2_000_000);
    let p = probe(Cursor::new(out.into_inner())).unwrap();
    assert!(p.duration_us >= 2_000_000);
}
