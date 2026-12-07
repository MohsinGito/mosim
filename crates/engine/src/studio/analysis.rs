//! What Studio works out once per media file: waveform peaks, loudness, tempo and beats, strong
//! onsets. Kept in the app cache (`<cache>/Mosim/media/<content key>/`), not in the project, and
//! rebuilt when deleted. The key comes from the file's bytes, so a renamed or copied file reuses it.

use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;

use crate::error::{Error, Result};

/// Bumped when what's stored changes, so old entries are redone.
const VERSION: u32 = 1;

/// A sound's analysis. Times are µs from the file's start.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MediaAnalysis {
    pub version: u32,
    /// Cache key; peaks are at `/studio-cache/<key>/peaks.bin`.
    pub key: String,
    /// `false` when the file has no sound this build can decode.
    pub sound: bool,
    #[ts(type = "number")]
    pub duration: i64,
    pub sample_rate: u32,
    pub channels: u32,
    /// Integrated loudness (LUFS); `None` for silence.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loudness: Option<f64>,
    /// True peak in dBTP; `None` for silence.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub true_peak: Option<f64>,
    /// Beats per minute, 0 when nothing repeats.
    pub bpm: f64,
    #[ts(type = "number[]")]
    pub beats: Vec<i64>,
    /// Strong onsets (hits, drops, impacts).
    #[ts(type = "number[]")]
    pub hits: Vec<i64>,
}

/// Where the app keeps derived media data.
#[must_use]
pub fn cache_root() -> PathBuf {
    std::env::var_os("MOSIM_MEDIA_CACHE")
        .map(PathBuf::from)
        .or_else(|| dirs::cache_dir().map(|d| d.join("Mosim").join("media")))
        .unwrap_or_else(|| std::env::temp_dir().join("mosim-media"))
}

/// A key's cache folder, if `key` is a well-formed key.
#[must_use]
pub fn cache_dir(key: &str) -> Option<PathBuf> {
    (key.len() == 32
        && key
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()))
    .then(|| cache_root().join(key))
}

/// A file's content key: SHA-256 over its length and three 1 MB samples (start, middle, end),
/// so even a long recording is keyed in a few milliseconds.
pub fn content_key(file: &Path) -> Result<String> {
    const SAMPLE: u64 = 1 << 20;
    let mut f = std::fs::File::open(file).map_err(io)?;
    let len = f.metadata().map_err(io)?.len();
    let mut hash = Sha256::new();
    hash.update(len.to_le_bytes());
    if len <= SAMPLE * 3 {
        let mut all = Vec::new();
        f.read_to_end(&mut all).map_err(io)?;
        hash.update(&all);
    } else {
        let mut buf = vec![0u8; 1 << 20];
        for at in [0, len / 2 - SAMPLE / 2, len - SAMPLE] {
            f.seek(SeekFrom::Start(at)).map_err(io)?;
            f.read_exact(&mut buf).map_err(io)?;
            hash.update(&buf);
        }
    }
    let digest = hash.finalize();
    Ok(digest[..16].iter().fold(String::new(), |mut out, b| {
        use std::fmt::Write as _;
        let _ = write!(out, "{b:02x}");
        out
    }))
}

/// Keys being worked on now; a second caller waits for the first instead of redoing it.
fn busy() -> &'static (Mutex<HashSet<String>>, Condvar) {
    static BUSY: OnceLock<(Mutex<HashSet<String>>, Condvar)> = OnceLock::new();
    BUSY.get_or_init(Default::default)
}

/// The analysis of a Studio file's sound, from the cache or worked out now (decoding the sound
/// once for peaks, loudness and beats).
pub fn analyze(project: &Project, path: &str) -> Result<MediaAnalysis> {
    let file = super::studio_file(project, path)?;
    analyze_file(&file)
}

/// A Studio file's media cache key and the index of its proxy or reversed copy, if made.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DerivedView {
    pub key: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index: Option<super::MediaIndexView>,
}

/// [`DerivedView`] for a Studio file and a copy kind (`proxy` or `reverse`).
pub fn derived(project: &Project, path: &str, kind: &str) -> Result<DerivedView> {
    if !super::derive::KINDS.contains(&kind) {
        return Err(Error::Invalid(format!("no {kind} copies")));
    }
    let file = super::studio_file(project, path)?;
    let key = content_key(&file)?;
    let index = super::derive::index(&key, kind)?;
    Ok(DerivedView { key, index })
}

/// [`analyze`] for any file on disk.
pub fn analyze_file(file: &Path) -> Result<MediaAnalysis> {
    let key = content_key(file)?;
    let dir = cache_root().join(&key);
    let json = dir.join("analysis.json");
    let read = || {
        fsutil::read_json::<MediaAnalysis>(&json)
            .ok()
            .filter(|a| a.version == VERSION)
    };
    if let Some(hit) = read() {
        return Ok(hit);
    }
    let (lock, cv) = busy();
    {
        let mut b = lock.lock().expect("analysis lock");
        while b.contains(&key) {
            b = cv.wait(b).expect("analysis lock");
        }
        if let Some(hit) = read() {
            return Ok(hit);
        }
        b.insert(key.clone());
    }
    let out = work(file, &key, &dir);
    lock.lock().expect("analysis lock").remove(&key);
    cv.notify_all();
    out
}

fn work(file: &Path, key: &str, dir: &Path) -> Result<MediaAnalysis> {
    let started = std::time::Instant::now();
    let mut peaks = mosim_media::peaks::PeakBuilder::new();
    let mut beats = mosim_media::beats::BeatTracker::new();
    let mut meter: Option<mosim_media::LoudnessMeter> = None;
    let decoded = mosim_media::audio::decode(file, |rate, channels, samples| {
        peaks.push(rate, channels, samples);
        beats.push(rate, channels, samples);
        meter
            .get_or_insert_with(|| mosim_media::LoudnessMeter::new(channels, rate))
            .push(samples);
    });
    std::fs::create_dir_all(dir).map_err(io)?;
    let out = match decoded {
        Ok(info) => {
            let loud = meter.map(|m| m.finish());
            let b = beats.finish();
            fsutil::write_atomic(&dir.join("peaks.bin"), &peaks.finish().to_bytes())?;
            MediaAnalysis {
                version: VERSION,
                key: key.to_owned(),
                sound: true,
                duration: info.duration_us().unwrap_or(0),
                sample_rate: info.rate,
                channels: u32::try_from(info.channels).unwrap_or(0),
                loudness: loud.and_then(|l| l.integrated).map(round1),
                true_peak: loud
                    .map(|l| l.true_peak)
                    .filter(|p| p.is_finite())
                    .map(round1),
                bpm: b.bpm,
                beats: b.beats,
                hits: b.hits,
            }
        }
        Err(e) => {
            tracing::debug!(file = %file.display(), error = %e, "no sound to analyse");
            MediaAnalysis {
                version: VERSION,
                key: key.to_owned(),
                sound: false,
                duration: 0,
                sample_rate: 0,
                channels: 0,
                loudness: None,
                true_peak: None,
                bpm: 0.0,
                beats: Vec::new(),
                hits: Vec::new(),
            }
        }
    };
    fsutil::write_json(&dir.join("analysis.json"), &out)?;
    tracing::info!(
        file = %file.display(),
        ms = started.elapsed().as_millis(),
        sound = out.sound,
        "studio media analysed"
    );
    Ok(out)
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// Starts the analysis of a file in the background (after a recording or an import), so it's
/// ready when the editor asks.
pub fn prepare(file: PathBuf) {
    let video_or_sound = matches!(super::kind_of(&file), Some("video" | "audio"));
    if video_or_sound {
        rayon::spawn(move || {
            if let Err(e) = analyze_file(&file) {
                tracing::debug!(file = %file.display(), error = %e, "studio prep skipped");
            }
        });
    }
}

/// A sound file the browser's decoder can't read straight (MP3, Ogg, FLAC, WAV…) decoded once
/// into the cache as plain 16-bit samples (`sound.pcm`, interleaved, at most two channels).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PcmSound {
    pub key: String,
    pub rate: u32,
    pub channels: u16,
    pub frames: u64,
}

/// [`PcmSound`] for a file, from the cache or decoded now.
pub fn pcm_sound(file: &Path) -> Result<PcmSound> {
    pcm_sound_in(&cache_root(), file)
}

fn pcm_sound_in(root: &Path, file: &Path) -> Result<PcmSound> {
    let key = content_key(file)?;
    let dir = root.join(&key);
    let meta = dir.join("sound.json");
    if let Ok(hit) = fsutil::read_json::<PcmSound>(&meta)
        && dir.join("sound.pcm").is_file()
    {
        return Ok(hit);
    }
    std::fs::create_dir_all(&dir).map_err(io)?;
    let part = dir.join("sound.pcm.part");
    let mut out = std::io::BufWriter::new(std::fs::File::create(&part).map_err(io)?);
    let mut failed = None;
    let mut kept = 0u16;
    let info = mosim_media::audio::decode(file, |_, channels, samples| {
        use std::io::Write as _;
        let keep = channels.min(2);
        kept = u16::try_from(keep).unwrap_or(2);
        for frame in samples.chunks(channels.max(1)) {
            for &v in &frame[..keep.min(frame.len())] {
                #[allow(clippy::cast_possible_truncation)]
                let s = (v * 32768.0).round().clamp(-32768.0, 32767.0) as i16;
                if let Err(e) = out.write_all(&s.to_le_bytes()) {
                    failed.get_or_insert(e);
                }
            }
        }
    })
    .map_err(|e| Error::Invalid(e.to_string()))?;
    {
        use std::io::Write as _;
        out.flush().map_err(io)?;
    }
    drop(out);
    if let Some(e) = failed {
        return Err(io(e));
    }
    std::fs::rename(&part, dir.join("sound.pcm")).map_err(io)?;
    let sound = PcmSound {
        key,
        rate: info.rate,
        channels: kept.max(1),
        frames: info.frames.unwrap_or(0),
    };
    fsutil::write_json(&meta, &sound)?;
    Ok(sound)
}

/// A file in a key's cache folder that the editor may read or write: `peaks.bin`, `sound.pcm`, the
/// thumbnail strip (`thumbs.jpg` + `thumbs.json`) the editor makes with the video chip.
#[must_use]
pub fn cache_file(key: &str, name: &str) -> Option<PathBuf> {
    matches!(
        name,
        "peaks.bin"
            | "thumbs.jpg"
            | "thumbs.json"
            | "analysis.json"
            | "sound.pcm"
            | "proxy.mp4"
            | "reverse.mp4"
    )
    .then(|| cache_dir(key).map(|d| d.join(name)))
    .flatten()
}

#[allow(clippy::needless_pass_by_value)]
fn io(e: std::io::Error) -> Error {
    Error::Invalid(e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_follows_the_bytes_not_the_name() {
        let dir = tempfile::tempdir().expect("dir");
        let a = dir.path().join("a.bin");
        let b = dir.path().join("b.bin");
        let c = dir.path().join("c.bin");
        let big: Vec<u8> = (0..5_000_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&a, &big).expect("write");
        std::fs::write(&b, &big).expect("write");
        let mut other = big.clone();
        other[2_500_000] ^= 1;
        std::fs::write(&c, &other).expect("write");
        let ka = content_key(&a).expect("key");
        assert_eq!(ka.len(), 32);
        assert!(cache_dir(&ka).is_some());
        assert_eq!(ka, content_key(&b).expect("key"));
        assert_ne!(ka, content_key(&c).expect("key"));
        assert!(cache_dir("../etc").is_none());
        assert!(cache_file(&ka, "../x").is_none());
    }
}
