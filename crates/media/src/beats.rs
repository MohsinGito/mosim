//! Beats in a sound: an onset curve (how much the spectrum jumps each step), the tempo that best
//! repeats in it, and a beat grid that follows the onsets at that tempo (dynamic programming, as in
//! Ellis 2007). Also the strongest single onsets ("hits"), which make good cut points.

use std::f32::consts::PI;

/// FFT size on the reduced-rate sound.
const N: usize = 1024;
/// Step between FFTs.
const HOP: usize = 256;
/// Tempos looked for.
const MIN_BPM: f64 = 60.0;
const MAX_BPM: f64 = 200.0;

/// What [`BeatTracker::finish`] finds.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Beats {
    /// Beats per minute (0 when nothing repeats).
    pub bpm: f64,
    /// Beat times in µs from the start.
    pub beats: Vec<i64>,
    /// Strong onsets in µs, strongest kept first-in-time order.
    pub hits: Vec<i64>,
}

/// Collects a mono, reduced-rate copy of the sound as it's decoded.
#[derive(Debug, Default)]
pub struct BeatTracker {
    rate: u32,
    /// Frames averaged into one reduced sample.
    step: usize,
    acc: f32,
    in_acc: usize,
    mono: Vec<f32>,
}

impl BeatTracker {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// More interleaved samples.
    #[allow(clippy::cast_precision_loss)]
    pub fn push(&mut self, rate: u32, channels: usize, samples: &[f32]) {
        if self.step == 0 {
            // Bring the rate down to about 11–24 kHz: plenty for onsets, 2–4× less work.
            self.step = (rate as usize / 16_000).max(1);
            self.rate = rate;
        }
        let channels = channels.max(1);
        for frame in samples.chunks(channels) {
            self.acc += frame.iter().sum::<f32>() / channels as f32;
            self.in_acc += 1;
            if self.in_acc == self.step {
                self.mono.push(self.acc / self.step as f32);
                self.acc = 0.0;
                self.in_acc = 0;
            }
        }
    }

    /// Tempo, beats and hits.
    #[must_use]
    #[allow(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss
    )]
    pub fn finish(self) -> Beats {
        if self.rate == 0 || self.mono.len() < N * 4 {
            return Beats::default();
        }
        let rate = f64::from(self.rate) / self.step as f64;
        let env = onset_envelope(&self.mono);
        let fps = rate / HOP as f64;
        // A step's time is its window's middle.
        let to_us = |frame: f64| {
            ((frame * HOP as f64 + N as f64 / 2.0) / rate * 1_000_000.0).round() as i64
        };
        let hits = strong_onsets(&env, fps)
            .into_iter()
            .map(|f| to_us(f as f64))
            .collect();
        let Some(period) = tempo(&env, fps) else {
            return Beats {
                hits,
                ..Beats::default()
            };
        };
        let beats = track(&env, period)
            .into_iter()
            .map(|f| to_us(f as f64))
            .collect();
        Beats {
            bpm: (60.0 * fps / period * 10.0).round() / 10.0,
            beats,
            hits,
        }
    }
}

/// In-place radix-2 FFT (`re`, `im` the same power-of-two length).
fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        #[allow(clippy::cast_precision_loss)]
        let ang = -2.0 * PI / len as f32;
        let (wr, wi) = (ang.cos(), ang.sin());
        for start in (0..n).step_by(len) {
            let (mut cr, mut ci) = (1.0f32, 0.0f32);
            for k in 0..len / 2 {
                let (a, b) = (start + k, start + k + len / 2);
                let tr = re[b] * cr - im[b] * ci;
                let ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
                let next = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = next;
            }
        }
        len <<= 1;
    }
}

/// Spectral flux on log magnitudes, with the local average taken off and scaled to unit spread.
#[allow(clippy::cast_precision_loss)]
fn onset_envelope(mono: &[f32]) -> Vec<f32> {
    let window: Vec<f32> = (0..N)
        .map(|i| 0.5 - 0.5 * (2.0 * PI * i as f32 / N as f32).cos())
        .collect();
    let bins = N / 2;
    let mut prev = vec![0.0f32; bins];
    let mut re = vec![0.0f32; N];
    let mut im = vec![0.0f32; N];
    let mut flux = Vec::with_capacity(mono.len() / HOP);
    let mut at = 0;
    while at + N <= mono.len() {
        for i in 0..N {
            re[i] = mono[at + i] * window[i];
            im[i] = 0.0;
        }
        fft(&mut re, &mut im);
        let mut sum = 0.0;
        for k in 1..bins {
            let mag = (re[k] * re[k] + im[k] * im[k]).sqrt();
            let v = (1.0 + 100.0 * mag).ln();
            sum += (v - prev[k]).max(0.0);
            prev[k] = v;
        }
        flux.push(sum);
        at += HOP;
    }
    if let Some(first) = flux.first_mut() {
        *first = 0.0;
    }
    // Take off a moving average (~0.4 s) and keep what rises above it.
    let half = 16usize;
    let mut out = Vec::with_capacity(flux.len());
    for i in 0..flux.len() {
        let (a, b) = (i.saturating_sub(half), (i + half + 1).min(flux.len()));
        let mean = flux[a..b].iter().sum::<f32>() / (b - a) as f32;
        out.push((flux[i] - mean).max(0.0));
    }
    let mean = out.iter().sum::<f32>() / out.len().max(1) as f32;
    let var = out.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / out.len().max(1) as f32;
    let sd = var.sqrt();
    if sd > 1e-6 {
        for v in &mut out {
            *v /= sd;
        }
    }
    out
}

/// The beat period in envelope steps (fractional), from autocorrelation weighted toward 120 BPM.
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
fn tempo(env: &[f32], fps: f64) -> Option<f64> {
    let min_lag = (60.0 * fps / MAX_BPM).floor().max(1.0) as usize;
    let max_lag = ((60.0 * fps / MIN_BPM).ceil() as usize).min(env.len() / 2);
    if max_lag <= min_lag + 2 {
        return None;
    }
    let ac: Vec<f64> = (0..=max_lag + 1)
        .map(|lag| {
            env.iter()
                .zip(&env[lag.min(env.len())..])
                .map(|(a, b)| f64::from(*a) * f64::from(*b))
                .sum::<f64>()
        })
        .collect();
    let zero = ac[0].max(1e-9);
    let mut best = (0usize, f64::MIN);
    for (lag, &a) in ac.iter().enumerate().take(max_lag + 1).skip(min_lag) {
        let bpm = 60.0 * fps / lag as f64;
        let w = (-0.5 * ((bpm / 120.0).log2() / 0.9).powi(2)).exp();
        let score = a / zero * w;
        if score > best.1 {
            best = (lag, score);
        }
    }
    if best.1 < 0.01 {
        return None;
    }
    // Refine between neighbouring lags.
    let l = best.0;
    let (a, b, c) = (ac[l - 1], ac[l], ac[l + 1]);
    let denom = a - 2.0 * b + c;
    let shift = if denom.abs() > 1e-12 {
        0.5 * (a - c) / denom
    } else {
        0.0
    };
    Some(l as f64 + shift.clamp(-0.5, 0.5))
}

/// Beat frames that sit on strong onsets while keeping near the period.
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
fn track(env: &[f32], period: f64) -> Vec<usize> {
    const TIGHT: f64 = 100.0;
    let n = env.len();
    let mut score = vec![0.0f64; n];
    let mut back = vec![usize::MAX; n];
    let lo = (period / 2.0).round() as usize;
    let hi = (period * 2.0).round() as usize;
    for t in 0..n {
        let mut best = (f64::MIN, usize::MAX);
        if t >= lo.max(1) {
            let from = t.saturating_sub(hi);
            for (p, &sp) in score.iter().enumerate().take(t - lo.max(1) + 1).skip(from) {
                let d = (t - p) as f64;
                let s = sp - TIGHT * (d / period).ln().powi(2);
                if s > best.0 {
                    best = (s, p);
                }
            }
        }
        if best.1 != usize::MAX && best.0 > 0.0 {
            score[t] = f64::from(env[t]) + best.0;
            back[t] = best.1;
        } else {
            score[t] = f64::from(env[t]);
        }
    }
    // Start from the best score in the last period and walk back.
    let tail = n.saturating_sub(period.round() as usize).min(n - 1);
    let mut t = (tail..n)
        .max_by(|&a, &b| score[a].total_cmp(&score[b]))
        .unwrap_or(n - 1);
    let mut out = vec![t];
    while back[t] != usize::MAX {
        t = back[t];
        out.push(t);
    }
    out.reverse();
    out
}

/// Onset peaks well above the rest, at least 0.25 s apart.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn strong_onsets(env: &[f32], fps: f64) -> Vec<usize> {
    let gap = (fps * 0.25).round().max(1.0) as usize;
    let mut out: Vec<usize> = Vec::new();
    for i in 1..env.len().saturating_sub(1) {
        if env[i] >= 3.0 && env[i] > env[i - 1] && env[i] >= env[i + 1] {
            match out.last() {
                Some(&last) if i - last < gap => {
                    if env[i] > env[last] {
                        *out.last_mut().expect("last") = i;
                    }
                }
                _ => out.push(i),
            }
        }
    }
    out
}

#[cfg(test)]
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
mod tests {
    use super::*;

    /// Clicks every `period` seconds (short noise bursts) over quiet hum.
    fn clicks(rate: u32, seconds: f32, period: f32) -> Vec<f32> {
        let n = (rate as f32 * seconds) as usize;
        let every = (rate as f32 * period) as usize;
        let mut seed = 1u32;
        (0..n)
            .map(|i| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let noise = (seed >> 9) as f32 / (1u32 << 23) as f32 - 0.5;
                let hum = (i as f32 * 0.02).sin() * 0.05;
                if i % every < rate as usize / 100 {
                    noise * 1.6 + hum
                } else {
                    hum
                }
            })
            .collect()
    }

    #[test]
    fn finds_120_bpm_clicks() {
        let rate = 44_100;
        let sound = clicks(rate, 20.0, 0.5);
        let mut t = BeatTracker::new();
        for c in sound.chunks(4096) {
            t.push(rate, 1, c);
        }
        let b = t.finish();
        assert!((b.bpm - 120.0).abs() < 3.0, "bpm {}", b.bpm);
        assert!(b.beats.len() >= 35, "beats {}", b.beats.len());
        // Each beat sits within 30 ms of a click.
        for &us in &b.beats[2..b.beats.len() - 2] {
            let off = us % 500_000;
            let off = off.min(500_000 - off);
            assert!(off < 30_000, "beat {us} is {off} µs off");
        }
        assert!(b.hits.len() >= 30);
    }
}
