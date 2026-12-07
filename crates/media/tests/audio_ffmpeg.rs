//! Sound decoding, peaks and beats on files ffmpeg makes in the formats Studio takes: a fragmented
//! MP4 (as recordings are), MP3, Ogg Vorbis, FLAC, and a `WebM`'s headers. Skipped without ffmpeg.

use std::path::Path;
use std::process::Command;

fn ffmpeg(args: &[&str]) -> bool {
    Command::new("ffmpeg")
        .args(["-v", "error", "-y"])
        .args(args)
        .status()
        .is_ok_and(|s| s.success())
}

/// Six seconds of clicks at 120 BPM (a short tone burst every 0.5 s).
const CLICKS: &str =
    "aevalsrc='if(lt(mod(t\\,0.5)\\,0.02)\\,0.8*sin(2*PI*1000*t)\\,0)':s=48000:d=6";

fn check(file: &Path) {
    let info = mosim_media::audio::info(file).unwrap();
    assert_eq!(info.rate, 48_000, "{}", file.display());
    let mut peaks = mosim_media::peaks::PeakBuilder::new();
    let mut beats = mosim_media::beats::BeatTracker::new();
    let started = std::time::Instant::now();
    let out = mosim_media::audio::decode(file, |rate, ch, s| {
        peaks.push(rate, ch, s);
        beats.push(rate, ch, s);
    })
    .unwrap();
    let took = started.elapsed();
    let frames = out.frames.unwrap();
    // Encoders pad a little at the ends.
    assert!(
        (288_000..=292_000).contains(&frames),
        "{}: {frames} frames",
        file.display()
    );
    let p = peaks.finish();
    assert!((600..=609).contains(&p.levels[0].len()));
    let loudest = p.levels[0].iter().map(|&(_, hi)| hi).max().unwrap_or(0);
    assert!(loudest > 30, "{}: loudest {loudest}", file.display());
    let b = beats.finish();
    assert!(
        (b.bpm - 120.0).abs() < 3.0,
        "{}: bpm {}",
        file.display(),
        b.bpm
    );
    eprintln!("{}: {:?}, {} beats", file.display(), took, b.beats.len());
}

#[test]
fn decodes_every_sound_format_studio_takes() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    let fmp4 = d.join("rec.mp4");
    if !ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=320x240:r=30:d=6",
        "-f",
        "lavfi",
        "-i",
        CLICKS,
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof",
        fmp4.to_str().unwrap(),
    ]) {
        eprintln!("ffmpeg not installed: skipped");
        return;
    }
    check(&fmp4);
    for (name, codec) in [
        ("a.mp3", "libmp3lame"),
        ("a.ogg", "libvorbis"),
        ("a.flac", "flac"),
        ("a.wav", "pcm_s16le"),
        ("a.m4a", "aac"),
    ] {
        let f = d.join(name);
        // ffmpeg's own Vorbis encoder is "experimental" and wants two channels.
        let extra: &[&str] = if codec == "libvorbis" {
            &["-strict", "-2", "-ac", "2"]
        } else {
            &[]
        };
        let codec = if codec == "libvorbis" {
            "vorbis"
        } else {
            codec
        };
        let args = [
            &["-f", "lavfi", "-i", CLICKS, "-c:a", codec],
            extra,
            &[f.to_str().unwrap()],
        ]
        .concat();
        if ffmpeg(&args) {
            check(&f);
        } else {
            eprintln!("{name}: this ffmpeg can't write {codec}: skipped");
        }
    }
    let webm = d.join("v.webm");
    if ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=640x360:r=30:d=2",
        "-c:v",
        "libvpx-vp9",
        "-b:v",
        "200k",
        webm.to_str().unwrap(),
    ]) {
        let p = mosim_media::webm::probe(std::fs::File::open(&webm).unwrap()).unwrap();
        assert_eq!((p.width, p.height), (640, 360));
        assert!(
            (p.duration_us - 2_000_000).abs() < 50_000,
            "{}",
            p.duration_us
        );
    }
}
