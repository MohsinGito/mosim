//! Our recordings decode in a real player: ffmpeg makes H.264 + AAC, we write them as a
//! recording, ffmpeg decodes every frame back. Skipped when ffmpeg can't make H.264.

use std::process::Command;

use mosim_media::{Chunk, FragmentWriter, TrackConfig, TrackKind};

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

/// One access unit: whether it's a key frame, and its AVCC bytes.
type Unit = (bool, Vec<u8>);

/// Annex-B access units (split on AUD NALs), plus SPS and PPS.
fn access_units(h264: &[u8]) -> (Vec<Unit>, Vec<u8>, Vec<u8>) {
    let mut nals = Vec::new();
    let mut i = 0;
    let mut start = None;
    while i + 3 <= h264.len() {
        if h264[i..i + 3] == [0, 0, 1] {
            if let Some(s) = start {
                let mut end = i;
                if end > s && h264[end - 1] == 0 {
                    end -= 1;
                }
                nals.push(&h264[s..end]);
            }
            i += 3;
            start = Some(i);
        } else {
            i += 1;
        }
    }
    if let Some(s) = start {
        nals.push(&h264[s..]);
    }
    let (mut sps, mut pps) = (Vec::new(), Vec::new());
    let mut units: Vec<Unit> = Vec::new();
    for nal in nals {
        match nal[0] & 0x1F {
            9 => units.push((false, Vec::new())),
            7 => sps = nal.to_vec(),
            8 => pps = nal.to_vec(),
            t => {
                let Some(u) = units.last_mut() else { continue };
                u.0 |= t == 5;
                u.1.extend_from_slice(&u32::try_from(nal.len()).unwrap().to_be_bytes());
                u.1.extend_from_slice(nal);
            }
        }
    }
    units.retain(|u| !u.1.is_empty());
    (units, sps, pps)
}

fn avcc(sps: &[u8], pps: &[u8]) -> Vec<u8> {
    let mut out = vec![1, sps[1], sps[2], sps[3], 0xFF, 0xE1];
    out.extend_from_slice(&u16::try_from(sps.len()).unwrap().to_be_bytes());
    out.extend_from_slice(sps);
    out.push(1);
    out.extend_from_slice(&u16::try_from(pps.len()).unwrap().to_be_bytes());
    out.extend_from_slice(pps);
    out
}

/// ADTS frames without their headers, plus the `AudioSpecificConfig`.
fn adts_frames(aac: &[u8]) -> (Vec<Vec<u8>>, Vec<u8>) {
    let mut out = Vec::new();
    let mut asc = Vec::new();
    let mut i = 0;
    while i + 7 <= aac.len() {
        let len = ((usize::from(aac[i + 3]) & 3) << 11)
            | (usize::from(aac[i + 4]) << 3)
            | (usize::from(aac[i + 5]) >> 5);
        let header = if aac[i + 1] & 1 == 1 { 7 } else { 9 };
        if asc.is_empty() {
            let profile = u16::from((aac[i + 2] >> 6) + 1);
            let freq = u16::from((aac[i + 2] >> 2) & 0xF);
            let ch = u16::from(((aac[i + 2] & 1) << 2) | (aac[i + 3] >> 6));
            asc = ((profile << 11) | (freq << 7) | (ch << 3))
                .to_be_bytes()
                .to_vec();
        }
        out.push(aac[i + header..i + len].to_vec());
        i += len;
    }
    (out, asc)
}

#[test]
#[allow(clippy::too_many_lines)]
fn ffmpeg_decodes_every_frame() {
    let Some(encoder) = h264_encoder() else {
        eprintln!("no ffmpeg with an H.264 encoder: skipped");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let h264 = dir.path().join("v.h264");
    let aac = dir.path().join("a.aac");
    assert!(ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=640x360:rate=60",
        "-t",
        "3",
        "-c:v",
        encoder,
        "-profile:v",
        "high",
        "-bf",
        "0",
        "-g",
        "60",
        "-bsf:v",
        "h264_metadata=aud=insert",
        "-pix_fmt",
        "yuv420p",
        "-f",
        "h264",
        h264.to_str().unwrap(),
    ]));
    assert!(ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000",
        "-t",
        "3",
        "-ac",
        "2",
        "-c:a",
        "aac",
        "-f",
        "adts",
        aac.to_str().unwrap(),
    ]));
    let (units, sps, pps) = access_units(&std::fs::read(&h264).unwrap());
    let (frames, asc) = adts_frames(&std::fs::read(&aac).unwrap());
    assert_eq!(units.len(), 180);
    let tracks = [
        TrackConfig {
            kind: TrackKind::Video,
            codec: "avc1.64001e".into(),
            width: 640,
            height: 360,
            sample_rate: 0,
            channels: 0,
            description: avcc(&sps, &pps),
        },
        TrackConfig {
            kind: TrackKind::Audio,
            codec: "mp4a.40.2".into(),
            width: 0,
            height: 0,
            sample_rate: 48_000,
            channels: 2,
            description: asc,
        },
    ];
    let mut chunks: Vec<Chunk> = units
        .into_iter()
        .enumerate()
        .map(|(n, (key, data))| Chunk {
            track: 0,
            key,
            ts: i64::try_from(n).unwrap() * 1_000_000 / 60,
            dur: 16_667,
            data,
        })
        .collect();
    chunks.extend(frames.into_iter().enumerate().map(|(n, data)| Chunk {
        track: 1,
        key: true,
        ts: i64::try_from(n).unwrap() * 1024 * 1_000_000 / 48_000,
        dur: 21_333,
        data,
    }));
    chunks.sort_by_key(|c| c.ts);
    let out = dir.path().join("clip.mp4");
    let mut w = FragmentWriter::new(std::fs::File::create(&out).unwrap(), &tracks).unwrap();
    for c in chunks {
        w.push(c).unwrap();
    }
    w.finish().unwrap();
    if let Ok(keep) = std::env::var("MOSIM_KEEP_CLIP") {
        std::fs::copy(&out, keep).unwrap();
    }

    let decoded = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-count_frames",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=nb_read_frames,width,height",
            "-of",
            "csv=p=0",
        ])
        .arg(&out)
        .output()
        .unwrap();
    assert!(
        decoded.stderr.is_empty(),
        "{}",
        String::from_utf8_lossy(&decoded.stderr)
    );
    assert_eq!(
        String::from_utf8_lossy(&decoded.stdout).trim(),
        "640,360,180"
    );
    let errors = Command::new("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(&out)
        .args(["-f", "null", "-"])
        .output()
        .unwrap();
    assert!(
        errors.stderr.is_empty(),
        "{}",
        String::from_utf8_lossy(&errors.stderr)
    );
}
