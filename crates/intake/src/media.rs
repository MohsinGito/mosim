//! Media (doc 15, I5), all with tools: contact sheets (16–30 frames for the price of one image),
//! palette samples, scene-change keyframes and timed transitions from videos, YouTube/Twitch via
//! `yt-dlp` (the lowest resolution that is at least 720p; the video is deleted once its frames are
//! out), and store screenshots.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::app::run_tool;

/// One contact sheet: its file and, for videos, the time range it covers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sheet {
    pub file: PathBuf,
    pub frames: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<f64>,
}

/// A keyframe: where scenes change.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub file: PathBuf,
    /// Seconds into the video.
    pub t: f64,
}

/// A quick change between two keyframes (a popup, a reveal, a hit): measured, not judged.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Transition {
    pub start: f64,
    pub end: f64,
    pub ms: f64,
}

/// Whether ffmpeg is here (steps that need it say so instead of failing).
#[must_use]
pub fn has_ffmpeg() -> bool {
    ffmpeg().is_ok()
}

fn ffmpeg() -> Result<PathBuf, String> {
    crate::tools::locate("ffmpeg").ok_or_else(|| "ffmpeg isn't installed".to_owned())
}

/// Tiles images into one sheet (`cols` wide, cells `cell` px square, letterboxed). Each image is
/// first made a flat `cell`-square thumbnail (alpha over the sheet colour): the concat demuxer drops
/// frames whose size or pixel format differ, which mixed sprites always do. Images that ffmpeg
/// can't read are left out.
pub fn contact_sheet(
    images: &[PathBuf],
    out: &Path,
    cols: usize,
    cell: u32,
) -> Result<Sheet, String> {
    if images.is_empty() {
        return Err("no images".to_owned());
    }
    let ff = ffmpeg()?;
    if let Some(d) = out.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let stem = out.file_stem().and_then(|s| s.to_str()).unwrap_or("sheet");
    let tmp = out.with_file_name(format!(".{stem}.cells"));
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let result = tile(&ff, images, &tmp, out, cols, cell);
    let _ = std::fs::remove_dir_all(&tmp);
    let frames = result?;
    Ok(Sheet {
        file: out.to_path_buf(),
        frames,
        from: None,
        to: None,
    })
}

const SHEET_BG: &str = "0x1c1c1c";

fn tile(
    ff: &Path,
    images: &[PathBuf],
    tmp: &Path,
    out: &Path,
    cols: usize,
    cell: u32,
) -> Result<usize, String> {
    let thumb = format!(
        "[0:v]scale={cell}:{cell}:force_original_aspect_ratio=decrease,format=rgba[f];color=c={SHEET_BG}:s={cell}x{cell}[b];[b][f]overlay=(W-w)/2:(H-h)/2:shortest=1,format=rgb24"
    );
    let mut cells = Vec::new();
    for img in images {
        let cell_png = tmp.join(format!("{}.png", cells.len()));
        let made = run_tool(
            Command::new(ff)
                .args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
                .arg(img)
                .args(["-filter_complex", &thumb, "-frames:v", "1", "-update", "1"])
                .arg(&cell_png),
            Duration::from_secs(30),
        );
        if made.is_ok() && cell_png.is_file() {
            cells.push(cell_png);
        } else {
            tracing::debug!(image = %img.display(), "contact sheet: image skipped");
        }
    }
    if cells.is_empty() {
        return Err("none of the images could be read".to_owned());
    }
    let rows = cells.len().div_ceil(cols);
    let list = tmp.join("list.txt");
    let mut body = String::new();
    for c in &cells {
        let p = c.display().to_string().replace('\'', "'\\''");
        let _ = writeln!(body, "file '{p}'\nduration 1");
    }
    std::fs::write(&list, body).map_err(|e| e.to_string())?;
    let filter = format!("tile={cols}x{rows}:padding=4:color={SHEET_BG}");
    run_tool(
        Command::new(ff)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
            ])
            .arg(&list)
            .args([
                "-vf",
                &filter,
                "-frames:v",
                "1",
                "-update",
                "1",
                "-q:v",
                "4",
            ])
            .arg(out),
        Duration::from_secs(120),
    )?;
    Ok(cells.len())
}

/// Sheets of up to `per` images each.
#[must_use]
pub fn sheets(images: &[PathBuf], dir: &Path, stem: &str, per: usize, max: usize) -> Vec<Sheet> {
    images
        .chunks(per)
        .take(max)
        .enumerate()
        .filter_map(|(i, chunk)| {
            contact_sheet(chunk, &dir.join(format!("{stem}-{}.jpg", i + 1)), 6, 200).ok()
        })
        .collect()
}

/// Up to 8 dominant colours of an image, as `#rrggbb`.
pub fn palette(image: &Path) -> Result<Vec<String>, String> {
    let ff = ffmpeg()?;
    let mut cmd = Command::new(ff);
    cmd.args(["-hide_banner", "-loglevel", "error", "-i"])
        .arg(image)
        .args([
            "-vf",
            "palettegen=max_colors=8:reserve_transparent=0:stats_mode=full,format=rgb24",
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-",
        ]);
    let out = cmd
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
    }
    let mut colours = Vec::new();
    for px in out.stdout.chunks(3).take(8) {
        if let [r, g, b] = px {
            let hex = format!("#{r:02x}{g:02x}{b:02x}");
            if !colours.contains(&hex) {
                colours.push(hex);
            }
        }
    }
    Ok(colours)
}

/// Dominant colours over many images (each scaled down, no sheet padding), dark and empty
/// (transparent) pixels left out.
pub fn palette_of(images: &[PathBuf]) -> Result<Vec<String>, String> {
    if images.is_empty() {
        return Err("no images".to_owned());
    }
    let ff = ffmpeg()?;
    let list = std::env::temp_dir().join(format!("mosim-palette-{}.txt", std::process::id()));
    let mut body = String::new();
    for img in images {
        let p = img.display().to_string().replace('\'', "'\\''");
        let _ = writeln!(body, "file '{p}'\nduration 1");
    }
    std::fs::write(&list, body).map_err(|e| e.to_string())?;
    let out = Command::new(ff)
        .args(["-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i"])
        .arg(&list)
        .args([
            "-vf",
            "scale=96:96:force_original_aspect_ratio=decrease,format=rgba,palettegen=max_colors=12:reserve_transparent=1:stats_mode=full,format=rgb24",
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-",
        ])
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| e.to_string());
    let _ = std::fs::remove_file(&list);
    let out = out?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
    }
    let mut colours = Vec::new();
    for px in out.stdout.chunks(3).take(12) {
        if let [r, g, b] = *px {
            if r.max(g).max(b) < 0x20 {
                continue;
            }
            let hex = format!("#{r:02x}{g:02x}{b:02x}");
            if !colours.contains(&hex) {
                colours.push(hex);
            }
        }
    }
    colours.truncate(8);
    Ok(colours)
}

/// Length of a video in seconds.
#[must_use]
pub fn duration(video: &Path) -> Option<f64> {
    let probe = crate::tools::find_bin("ffprobe")?;
    let out = Command::new(probe)
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=nw=1:nk=1",
        ])
        .arg(video)
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    String::from_utf8_lossy(&out.stdout).trim().parse().ok()
}

/// Scene-change keyframes (plus the first frame), 480 px wide, with their times.
pub fn keyframes(
    video: &Path,
    dir: &Path,
    threshold: f64,
    max: usize,
) -> Result<Vec<Frame>, String> {
    let ff = ffmpeg()?;
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let filter = format!("select='eq(n\\,0)+gt(scene\\,{threshold})',showinfo,scale=480:-2");
    // `-fps_mode` since ffmpeg 5.1; `-vsync` before (and gone in 7).
    let run = |sync: &str| {
        Command::new(&ff)
            .args(["-hide_banner", "-nostats", "-i"])
            .arg(video)
            .args([
                "-vf",
                &filter,
                sync,
                "vfr",
                "-frames:v",
                &max.to_string(),
                "-q:v",
                "5",
            ])
            .arg(dir.join("%05d.jpg"))
            .stdin(std::process::Stdio::null())
            .output()
    };
    let mut out = run("-fps_mode").map_err(|e| e.to_string())?;
    if !out.status.success() && String::from_utf8_lossy(&out.stderr).contains("fps_mode") {
        out = run("-vsync").map_err(|e| e.to_string())?;
    }
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(crate::sources::clip(
            err.lines().last().unwrap_or("ffmpeg failed"),
            200,
        ));
    }
    let log = String::from_utf8_lossy(&out.stderr);
    let times: Vec<f64> = log
        .lines()
        .filter(|l| l.contains("showinfo") && l.contains("pts_time:"))
        .filter_map(|l| {
            l.split("pts_time:")
                .nth(1)?
                .split_whitespace()
                .next()?
                .parse()
                .ok()
        })
        .collect();
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "jpg"))
        .collect();
    files.sort();
    Ok(files
        .into_iter()
        .zip(times.into_iter().chain(std::iter::repeat(0.0)))
        .map(|(file, t)| Frame { file, t })
        .collect())
}

/// One sheet per ~2 minutes of video, up to 20 frames each.
#[must_use]
pub fn video_sheets(frames: &[Frame], dir: &Path, stem: &str) -> Vec<Sheet> {
    const WINDOW: f64 = 120.0;
    let Some(last) = frames.last() else {
        return Vec::new();
    };
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let windows = (last.t / WINDOW).floor() as usize + 1;
    let mut out = Vec::new();
    for w in 0..windows {
        #[allow(clippy::cast_precision_loss)]
        let (from, to) = (w as f64 * WINDOW, (w + 1) as f64 * WINDOW);
        let inside: Vec<&Frame> = frames.iter().filter(|f| f.t >= from && f.t < to).collect();
        if inside.is_empty() {
            continue;
        }
        let pick: Vec<PathBuf> = if inside.len() <= 20 {
            inside.iter().map(|f| f.file.clone()).collect()
        } else {
            #[allow(
                clippy::cast_precision_loss,
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss
            )]
            (0..20)
                .map(|i| {
                    inside[(f64::from(i) * inside.len() as f64 / 20.0) as usize]
                        .file
                        .clone()
                })
                .collect()
        };
        if let Ok(mut s) =
            contact_sheet(&pick, &dir.join(format!("{stem}-{:02}.jpg", w + 1)), 5, 240)
        {
            s.from = Some(from);
            s.to = Some(to.min(last.t));
            out.push(s);
        }
    }
    out
}

/// Quick changes: keyframes closer than 2 s (UI popups, reveals, hits), measured in ms.
#[must_use]
pub fn transitions(frames: &[Frame]) -> Vec<Transition> {
    frames
        .windows(2)
        .filter_map(|w| {
            let ms = (w[1].t - w[0].t) * 1000.0;
            (ms > 0.0 && ms < 2000.0).then(|| Transition {
                start: w[0].t,
                end: w[1].t,
                ms: ms.round(),
            })
        })
        .collect()
}

/// Downloads a video page's video (`yt-dlp`): video only, lowest resolution that is ≥ 720p.
pub fn yt_dlp(url: &str, dir: &Path) -> Result<PathBuf, String> {
    let bin = crate::tools::locate("yt-dlp")
        .ok_or_else(|| "Downloading videos needs yt-dlp.".to_owned())?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    run_tool(
        Command::new(bin)
            .args([
                "--no-playlist",
                "--no-progress",
                "--quiet",
                "--max-filesize",
                "4G",
                "-f",
                "bv*[height>=720]/bv*/b",
                "-S",
                "+res",
                "-o",
            ])
            .arg(dir.join("video.%(ext)s"))
            .arg("--")
            .arg(url),
        Duration::from_secs(3 * 3600),
    )?;
    std::fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| e.path())
        .find(|p| {
            p.file_stem().is_some_and(|s| s == "video")
                && p.extension().is_some_and(|e| e != "part")
        })
        .ok_or_else(|| "yt-dlp saved nothing".to_owned())
}

/// Screenshot and trailer URLs on a store page (Google Play, App Store, Steam, itch.io).
#[must_use]
pub fn store_media(html: &str) -> (Vec<String>, Vec<String>) {
    let img = regex::Regex::new(
        r#"https://(?:play-lh\.googleusercontent\.com/[\w\-./=]+|is\d-ssl\.mzstatic\.com/image/thumb/[^\s"',)]+?\.(?:jpg|png|webp)|[\w.]*steamstatic\.com/[^\s"']*?/ss_[\w.]+?\.(?:jpg|png)|img\.itch\.zone/[^\s"']+?\.(?:png|jpg|gif))"#,
    )
    .expect("regex");
    let video = regex::Regex::new(r#"https://[\w.]*steamstatic\.com/[^\s"']+?\.(?:mp4|webm)"#)
        .expect("regex");
    let mut shots: Vec<String> = Vec::new();
    for m in img.find_iter(html) {
        let mut u = m.as_str().trim_end_matches(['\\', '&']).to_owned();
        // Play: ask for a screen-sized rendition; icons and avatars are tiny squares.
        if u.contains("play-lh.") {
            u = u.split('=').next().unwrap_or(&u).to_owned() + "=w1080";
        }
        let key = u.split(['?', '=']).next().unwrap_or(&u).to_owned();
        if !shots.iter().any(|s| s.starts_with(&key)) {
            shots.push(u);
        }
    }
    let mut trailers: Vec<String> = video
        .find_iter(html)
        .map(|m| m.as_str().to_owned())
        .collect();
    trailers.dedup();
    (shots, trailers)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 3-scene video made by ffmpeg: keyframes, a sheet and a palette come out (skipped when
    /// ffmpeg isn't installed).
    #[test]
    fn video_gives_keyframes_and_a_sheet() {
        let Ok(ff) = which::which("ffmpeg") else {
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let video = dir.path().join("v.mp4");
        let ok = Command::new(ff)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=320x240:d=1",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=320x240:d=1",
                "-f",
                "lavfi",
                "-i",
                "color=c=green:s=320x240:d=1",
                "-filter_complex",
                "[0][1][2]concat=n=3:v=1:a=0",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&video)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        let frames = keyframes(&video, &dir.path().join("frames"), 0.3, 50).unwrap();
        assert_eq!(frames.len(), 3, "{frames:?}");
        assert!((frames[1].t - 1.0).abs() < 0.1);
        let sheets = video_sheets(&frames, &dir.path().join("sheets"), "v");
        assert_eq!(sheets.len(), 1);
        assert!(sheets[0].file.is_file());
        let colours = palette(&frames[0].file).unwrap();
        assert_ne!(colours, [] as [std::string::String; 0]);
    }
}
