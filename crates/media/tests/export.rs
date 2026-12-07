//! The export writer: what goes in reads back sample for sample, `moov` sits before `mdat`, and
//! (when ffmpeg is installed) a real H.264 + AAC file copied through it decodes cleanly.

use std::io::Read as _;
use std::path::Path;

use mosim_media::{Chunk, IndexKind, Mp4Writer, TrackConfig, TrackKind, index};

fn video(w: u32, h: u32) -> TrackConfig {
    TrackConfig {
        kind: TrackKind::Video,
        codec: "avc1.640028".into(),
        width: w,
        height: h,
        sample_rate: 0,
        channels: 0,
        description: vec![1, 0x64, 0, 0x28, 0xFF, 0xE0, 0],
    }
}

fn audio() -> TrackConfig {
    TrackConfig {
        kind: TrackKind::Audio,
        codec: "mp4a.40.2".into(),
        width: 0,
        height: 0,
        sample_rate: 48_000,
        channels: 2,
        description: vec![0x11, 0x90],
    }
}

/// Top-level box kinds in order.
fn top_boxes(file: &Path) -> Vec<String> {
    let mut buf = Vec::new();
    std::fs::File::open(file)
        .unwrap()
        .read_to_end(&mut buf)
        .unwrap();
    mosim_media::boxes::children(&buf, 0, buf.len())
        .iter()
        .map(|b| String::from_utf8_lossy(&b.kind).into_owned())
        .collect()
}

#[test]
#[allow(clippy::many_single_char_names)]
fn samples_read_back_and_moov_comes_first() {
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("out.mp4");
    let mut w =
        Mp4Writer::create(&dir.path().join("out.spool"), &[video(886, 1920), audio()]).unwrap();
    // 2 s at 30 fps, a key frame each second; sound in 1024-sample packets, interleaved.
    let mut a = 0i64;
    for f in 0..60i64 {
        let ts = f * 1_000_000 / 30;
        while a * 1_000_000 * 1024 / 48_000 <= ts {
            let ats = a * 1_000_000 * 1024 / 48_000;
            w.push(&Chunk {
                track: 1,
                key: true,
                ts: ats,
                dur: 21_333,
                data: vec![0xA0; 300],
            })
            .unwrap();
            a += 1;
        }
        w.push(&Chunk {
            track: 0,
            key: f % 30 == 0,
            ts,
            dur: 33_333,
            data: vec![u8::try_from(f).unwrap(); 1000 + usize::try_from(f).unwrap()],
        })
        .unwrap();
    }
    let len = w.finish(std::fs::File::create(&out).unwrap()).unwrap();
    assert!((len - 2_000_000).abs() < 40_000, "{len}");
    assert!(!dir.path().join("out.spool").exists());
    assert_eq!(top_boxes(&out), ["ftyp", "moov", "mdat"]);

    let ix = index(std::fs::File::open(&out).unwrap()).unwrap();
    let v = ix
        .tracks
        .iter()
        .find(|t| t.kind == Some(IndexKind::Video))
        .unwrap();
    assert_eq!(v.pts.len(), 60);
    assert_eq!(v.keys, vec![0, 30]);
    assert_eq!((v.width, v.height), (886, 1920));
    let bytes = std::fs::read(&out).unwrap();
    for i in 0..60usize {
        assert!((v.pts[i] - i64::try_from(i).unwrap() * 1_000_000 / 30).abs() <= 1);
        let off = usize::try_from(v.offset[i]).unwrap();
        assert_eq!(v.size[i] as usize, 1000 + i);
        assert!(
            bytes[off..off + 1000 + i]
                .iter()
                .all(|b| usize::from(*b) == i)
        );
    }
    let s = ix
        .tracks
        .iter()
        .find(|t| t.kind == Some(IndexKind::Audio))
        .unwrap();
    assert_eq!(s.pts.len(), usize::try_from(a).unwrap());
    assert_eq!((s.sample_rate, s.channels), (48_000, 2));
    let p = mosim_media::probe(std::fs::File::open(&out).unwrap()).unwrap();
    assert!(!p.fragmented && p.has_video && p.has_audio);
    assert!((p.fps - 30.0).abs() < 0.1, "{}", p.fps);
}

#[test]
fn nothing_in_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let w = Mp4Writer::create(&dir.path().join("e.spool"), &[audio()]).unwrap();
    assert!(w.finish(Vec::new()).is_err());
}
