//! Where an exported video goes (plan `studio-video`, Phase 5). Each destination is a plugin: one
//! file describing the place's rules (sizes, frame rate, length, file size, sound) and the quality
//! Mosim exports it at, plus one line in [`all`]. Rules a place publishes carry its page in
//! `source`; settings that are Mosim's own choice say so in their doc comments.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

mod app_store;
mod google_play;
mod master;
mod square;
mod steam;
mod vertical;
mod youtube;

/// Every destination, in the order the export screen lists them.
#[must_use]
pub fn all() -> Vec<Destination> {
    vec![
        app_store::destination(),
        google_play::destination(),
        steam::destination(),
        youtube::destination(),
        vertical::destination(),
        square::destination(),
        master::destination(),
    ]
}

/// One destination by id.
#[must_use]
pub fn get(id: &str) -> Option<Destination> {
    all().into_iter().find(|d| d.id == id)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Destination {
    pub id: String,
    pub name: String,
    /// `stores`, `social` or `files`.
    pub group: String,
    /// One line under the name.
    pub summary: String,
    /// Sizes it takes (width, height). Empty = any: the edit's own size.
    pub sizes: Vec<[u32; 2]>,
    pub max_fps: Option<f64>,
    #[ts(type = "number | null")]
    pub min_us: Option<i64>,
    #[ts(type = "number | null")]
    pub max_us: Option<i64>,
    #[ts(type = "number | null")]
    pub max_bytes: Option<u64>,
    /// Sound sample rates it takes; empty = any.
    pub sample_rates: Vec<u32>,
    /// Picture bit rates by size: the first row whose `lines` fits the picture's short side.
    pub bitrates: Vec<Bitrate>,
    /// Sound bit rate (AAC).
    pub audio_bitrate: u32,
    /// Loudness the mix is evened to (LUFS); `None` leaves the mix as it is.
    pub loudness: Option<f64>,
    /// Where the rules come from.
    pub source: Option<String>,
    /// Something to know (shown under the checks).
    pub note: Option<String>,
}

/// Bit rates for pictures at least `lines` tall (short side).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Bitrate {
    pub lines: u32,
    /// Up to 30 frames a second.
    pub standard: u32,
    /// Above 30 frames a second.
    pub high: u32,
}

/// The loudness Mosim evens social and store videos to. Mosim's own setting (it is the level the
/// big video sites play at), not a rule any of them publishes as a requirement.
pub const EVEN_LOUDNESS: f64 = -14.0;

/// YouTube's recommended SDR upload bit rates (support.google.com/youtube/answer/1722171).
#[must_use]
pub fn youtube_bitrates() -> Vec<Bitrate> {
    let row = |lines, standard, high| Bitrate {
        lines,
        standard,
        high,
    };
    vec![
        row(2160, 40_000_000, 60_000_000),
        row(1440, 16_000_000, 24_000_000),
        row(1080, 8_000_000, 12_000_000),
        row(0, 5_000_000, 7_500_000),
    ]
}

impl Destination {
    /// The output size for an edit of `w`×`h`: the first size it takes with the edit's
    /// orientation (sizes are listed most wanted first), else the one closest to its shape, or
    /// the edit's own size when it takes any.
    #[must_use]
    pub fn size_for(&self, w: u32, h: u32) -> [u32; 2] {
        let turn = |a: u32, b: u32| a.cmp(&b);
        if let Some(s) = self.sizes.iter().find(|s| turn(s[0], s[1]) == turn(w, h)) {
            return *s;
        }
        let aspect = |s: [u32; 2]| f64::from(s[0]) / f64::from(s[1].max(1));
        let want = aspect([w, h]);
        self.sizes
            .iter()
            .copied()
            .min_by(|a, b| {
                let da = (aspect(*a).ln() - want.ln()).abs();
                let db = (aspect(*b).ln() - want.ln()).abs();
                da.total_cmp(&db)
            })
            .unwrap_or([w, h])
    }

    /// Whether it takes this size.
    #[must_use]
    pub fn takes(&self, w: u32, h: u32) -> bool {
        self.sizes.is_empty() || self.sizes.contains(&[w, h])
    }

    /// Frames a second to export an edit of `fps` at.
    #[must_use]
    pub fn fps_for(&self, fps: f64) -> f64 {
        self.max_fps.map_or(fps, |m| fps.min(m))
    }

    /// Picture bit rate for a size and frame rate.
    #[must_use]
    pub fn bitrate(&self, w: u32, h: u32, fps: f64) -> u32 {
        let short = w.min(h);
        let row = self
            .bitrates
            .iter()
            .find(|r| short >= r.lines)
            .or(self.bitrates.last());
        row.map_or(8_000_000, |r| if fps > 30.5 { r.high } else { r.standard })
    }
}

/// What an exported (or about to be exported) video is, for the checks.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Facts {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration_us: i64,
    /// `None` = not known yet (before the export).
    pub sound: Option<(u32, u16)>,
    pub bytes: Option<u64>,
}

/// One rule and whether the video keeps it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExportCheck {
    pub label: String,
    pub ok: bool,
}

fn secs(us: i64) -> String {
    #[allow(clippy::cast_precision_loss)]
    let s = us as f64 / 1e6;
    if (s - s.round()).abs() < 0.05 {
        format!("{s:.0} s")
    } else {
        format!("{s:.1} s")
    }
}

/// The destination's rules against a video. Only rules the destination has are listed.
#[must_use]
pub fn check(d: &Destination, f: &Facts) -> Vec<ExportCheck> {
    let mut out = Vec::new();
    let mut add = |ok: bool, label: String| out.push(ExportCheck { label, ok });
    if !d.sizes.is_empty() {
        let ok = d.takes(f.width, f.height);
        add(
            ok,
            if ok {
                format!("{}×{} is a size {} takes", f.width, f.height, d.name)
            } else {
                format!("{}×{} isn't a size {} takes", f.width, f.height, d.name)
            },
        );
    }
    if let Some(max) = d.max_fps {
        add(
            f.fps <= max + 0.01,
            format!("{} frames a second (up to {max:.0})", fmt_fps(f.fps)),
        );
    }
    match (d.min_us, d.max_us) {
        (Some(min), Some(max)) => add(
            f.duration_us >= min && f.duration_us <= max + 50_000,
            format!(
                "Length {} ({}–{} allowed)",
                secs(f.duration_us),
                secs(min).trim_end_matches(" s"),
                secs(max)
            ),
        ),
        (None, Some(max)) => add(
            f.duration_us <= max + 50_000,
            format!("Length {} (up to {})", secs(f.duration_us), secs(max)),
        ),
        (Some(min), None) => add(
            f.duration_us >= min,
            format!("Length {} (at least {})", secs(f.duration_us), secs(min)),
        ),
        (None, None) => {}
    }
    if let Some((rate, channels)) = f.sound
        && !d.sample_rates.is_empty()
    {
        let ok = channels == 2 && d.sample_rates.contains(&rate);
        let khz = f64::from(rate) / 1000.0;
        add(
            ok,
            format!(
                "Sound is {}, {khz} kHz",
                if channels == 2 {
                    "stereo"
                } else {
                    "not stereo"
                }
            ),
        );
    }
    if let (Some(max), Some(bytes)) = (d.max_bytes, f.bytes) {
        add(
            bytes <= max,
            format!("File {} (up to {})", mb(bytes), mb(max)),
        );
    }
    out
}

fn fmt_fps(fps: f64) -> String {
    if (fps - fps.round()).abs() < 0.01 {
        format!("{fps:.0}")
    } else {
        format!("{fps:.2}")
    }
}

fn mb(bytes: u64) -> String {
    #[allow(clippy::cast_precision_loss)]
    let m = bytes as f64 / 1e6;
    if m >= 10.0 {
        format!("{m:.0} MB")
    } else {
        format!("{m:.1} MB")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_store_picks_the_shape_and_checks_the_rules() {
        let d = get("app-store").unwrap();
        assert_eq!(d.size_for(1920, 1080), [1920, 886]);
        let [w, h] = d.size_for(1000, 1000);
        assert!(d.takes(w, h) && (w == 1200 || h == 1200));
        assert_eq!(d.size_for(1080, 1920), [886, 1920]);
        assert_eq!(d.size_for(1179, 2556), [886, 1920]);
        assert_eq!(d.fps_for(60.0), 30.0);
        let good = Facts {
            width: 886,
            height: 1920,
            fps: 30.0,
            duration_us: 30_000_000,
            sound: Some((48_000, 2)),
            bytes: Some(40_000_000),
        };
        assert!(
            check(&d, &good).iter().all(|c| c.ok),
            "{:?}",
            check(&d, &good)
        );
        let short = Facts {
            duration_us: 9_000_000,
            ..good.clone()
        };
        let c = check(&d, &short);
        assert!(c.iter().any(|c| !c.ok && c.label.starts_with("Length 9 s")));
        let wrong = Facts {
            width: 1000,
            fps: 60.0,
            ..good
        };
        assert_eq!(check(&d, &wrong).iter().filter(|c| !c.ok).count(), 2);
    }
}
