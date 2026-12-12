//! The sample index matches ffprobe's packet list on files ffmpeg makes: a plain MP4 with
//! B-frames, a fragmented one, and a `QuickTime` file. Skipped when ffmpeg can't make H.264.

use std::path::Path;
use std::process::Command;

fn ffmpeg(args: &[&str]) -> bool {
    Command::new("ffmpeg")
        .args(["-v", "error", "-y"])
        .args(args)
        .status()
        .is_ok_and(|s| s.success())
}

/// The H.264 encoder this ffmpeg has: x264, else `OpenH264` (Fedora's ffmpeg; no B-frames).
fn h264_encoder() -> Option<&'static str> {
    let out = Command::new("ffmpeg")
        .args(["-hide_banner", "-encoders"])
        .output()
        .ok()?;
    let list = String::from_utf8_lossy(&out.stdout);
    ["libx264", "libopenh264"]
        .into_iter()
        .find(|e| list.contains(e))
}

/// (pos, size, pts µs, dts µs, key) per packet of one stream, in file order.
fn packets(file: &Path, stream: &str) -> Vec<(u64, u32, i64, i64, bool)> {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            stream,
            "-show_entries",
            "packet=pos,size,pts_time,dts_time,flags",
            "-of",
            "csv=p=0",
        ])
        .arg(file)
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split(',').collect();
            #[allow(clippy::cast_possible_truncation)]
            let us = |s: &str| Some((s.parse::<f64>().ok()? * 1e6).round() as i64);
            Some((
                f.get(3)?.parse().ok()?,
                f.get(2)?.parse().ok()?,
                us(f.first()?)?,
                us(f.get(1)?)?,
                f.get(4)?.starts_with('K'),
            ))
        })
        .collect()
}

fn check(file: &Path) {
    let ix = mosim_media::index(std::fs::File::open(file).unwrap()).unwrap();
    for (n, stream) in [(0, "v:0"), (1, "a:0")] {
        let t = ix
            .tracks
            .iter()
            .find(|t| {
                t.kind
                    == Some(if n == 0 {
                        mosim_media::IndexKind::Video
                    } else {
                        mosim_media::IndexKind::Audio
                    })
            })
            .unwrap();
        let want = packets(file, stream);
        assert_eq!(t.offset.len(), want.len(), "{} {stream}", file.display());
        for (i, (pos, size, pts, dts, key)) in want.iter().enumerate() {
            assert_eq!(t.offset[i], *pos, "{stream} #{i} pos");
            assert_eq!(t.size[i], *size, "{stream} #{i} size");
            assert!(
                (t.pts[i] - pts).abs() <= 1,
                "{stream} #{i} pts {} {pts}",
                t.pts[i]
            );
            assert!(
                (t.dts[i] - dts).abs() <= 1,
                "{stream} #{i} dts {} {dts}",
                t.dts[i]
            );
            if n == 0 {
                assert_eq!(
                    t.keys.contains(&u32::try_from(i).unwrap()),
                    *key,
                    "#{i} key"
                );
            }
        }
    }
    let v = ix
        .tracks
        .iter()
        .find(|t| t.kind == Some(mosim_media::IndexKind::Video))
        .unwrap();
    assert!(v.codec.starts_with("avc1.64"), "{}", v.codec);
    assert_eq!((v.width, v.height), (320, 240));
    let a = ix
        .tracks
        .iter()
        .find(|t| t.kind == Some(mosim_media::IndexKind::Audio))
        .unwrap();
    assert_eq!(a.codec, "mp4a.40.2");
    assert!(a.description.len() >= 2);
    assert_eq!(a.sample_rate, 44_100);
}

#[test]
fn matches_ffprobe() {
    let Some(encoder) = h264_encoder() else {
        eprintln!("no ffmpeg with an H.264 encoder: skipped");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    for (name, flags) in [
        ("plain.mp4", vec!["-movflags", "+faststart"]),
        (
            "frag.mp4",
            vec!["-movflags", "+frag_keyframe+empty_moov+default_base_moof"],
        ),
        ("clip.mov", vec![]),
    ] {
        let out = dir.path().join(name);
        let mut args = vec![
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x240:rate=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=44100",
            "-t",
            "2",
            "-c:v",
            encoder,
            "-profile:v",
            "high",
            "-bf",
            "2",
            "-g",
            "15",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
        ];
        args.extend(flags);
        args.push(out.to_str().unwrap());
        assert!(ffmpeg(&args), "ffmpeg {name}");
        check(&out);
    }
}
