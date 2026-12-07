//! Loudness of a sound mix, as ITU-R BS.1770-4 / EBU R128 measure it: integrated loudness (LUFS,
//! K-weighted, 400 ms blocks with 75% overlap, gated at −70 LUFS and 10 LU below the ungated
//! level) and true peak (dBTP, 4× oversampled). Pure arithmetic on the mixed samples.

use std::f64::consts::PI;

/// What a mix measures.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Loudness {
    /// Integrated loudness in LUFS; `None` when it's all silence (below the −70 gate).
    pub integrated: Option<f64>,
    /// Highest true peak in dBTP (`-inf` for silence).
    pub true_peak: f64,
}

#[derive(Clone, Copy)]
struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
    z: [f64; 2],
}

impl Biquad {
    fn run(&mut self, x: f64) -> f64 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y
    }
}

/// The two K-weighting stages for a sample rate (BS.1770's filters, worked out for any rate).
fn k_weighting(rate: f64) -> [Biquad; 2] {
    // Stage 1: the head's high shelf.
    let (f0, gain, q) = (
        1_681.974_450_955_533,
        3.999_843_853_973_347,
        0.707_175_236_955_419_6,
    );
    let k = (PI * f0 / rate).tan();
    let vh = 10f64.powf(gain / 20.0);
    let vb = vh.powf(0.499_666_774_154_541_6);
    let a0 = 1.0 + k / q + k * k;
    let shelf = Biquad {
        b: [
            (vh + vb * k / q + k * k) / a0,
            2.0 * (k * k - vh) / a0,
            (vh - vb * k / q + k * k) / a0,
        ],
        a: [2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0],
        z: [0.0; 2],
    };
    // Stage 2: the RLB high pass.
    let (f0, q) = (38.135_470_876_024_44, 0.500_327_037_323_877_3);
    let k = (PI * f0 / rate).tan();
    let a0 = 1.0 + k / q + k * k;
    let pass = Biquad {
        b: [1.0, -2.0, 1.0],
        a: [2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0],
        z: [0.0; 2],
    };
    [shelf, pass]
}

/// 4× oversampling taps (windowed sinc), per phase.
const TAPS: usize = 12;

#[allow(clippy::cast_precision_loss)]
fn interpolator() -> [[f64; TAPS]; 4] {
    let mut out = [[0.0; TAPS]; 4];
    let half = (TAPS / 2) as f64;
    for (p, phase) in out.iter_mut().enumerate() {
        let frac = p as f64 / 4.0;
        for (j, tap) in phase.iter_mut().enumerate() {
            // Distance from the wanted point to input sample j (centered).
            let x = j as f64 - (half - 1.0) - frac;
            let sinc = if x.abs() < 1e-12 {
                1.0
            } else {
                (PI * x).sin() / (PI * x)
            };
            // Hann window over the taps' span.
            let w = 0.5 + 0.5 * (PI * x / half).cos();
            *tap = sinc * w.max(0.0);
        }
    }
    out
}

/// Measures a mix as it streams in (memory stays flat: ten numbers a second).
pub struct Meter {
    channels: usize,
    filters: Vec<[Biquad; 2]>,
    history: Vec<[f64; TAPS]>,
    taps: [[f64; TAPS]; 4],
    /// Frames per 100 ms step.
    step: usize,
    acc: f64,
    in_step: usize,
    /// Frame being filled (interleaved input may split anywhere).
    channel: usize,
    /// Mean square per 100 ms step, summed over channels.
    steps: Vec<f64>,
    peak: f64,
}

impl Meter {
    /// Channels after the first two count with the same weight (BS.1770 weighs surrounds
    /// higher, which a stereo mix doesn't have).
    #[must_use]
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn new(channels: usize, rate: u32) -> Self {
        let channels = channels.max(1);
        let rate = f64::from(rate.max(1));
        Self {
            channels,
            filters: (0..channels).map(|_| k_weighting(rate)).collect(),
            history: vec![[0.0; TAPS]; channels],
            taps: interpolator(),
            step: (rate * 0.1).round().max(1.0) as usize,
            acc: 0.0,
            in_step: 0,
            channel: 0,
            steps: Vec::new(),
            peak: 0.0,
        }
    }

    /// More interleaved samples.
    #[allow(clippy::cast_precision_loss)]
    pub fn push(&mut self, samples: &[f32]) {
        for &sample in samples {
            let ch = self.channel;
            let x = f64::from(sample);
            let [high_shelf, high_pass] = &mut self.filters[ch];
            let weighted = high_pass.run(high_shelf.run(x));
            self.acc += weighted * weighted;
            // True peak: the sample, then three points between it and its neighbours.
            let hist = &mut self.history[ch];
            hist.copy_within(1.., 0);
            hist[TAPS - 1] = x;
            for phase in &self.taps {
                let v: f64 = phase.iter().zip(hist.iter()).map(|(a, b)| a * b).sum();
                self.peak = self.peak.max(v.abs());
            }
            self.peak = self.peak.max(x.abs());
            self.channel += 1;
            if self.channel == self.channels {
                self.channel = 0;
                self.in_step += 1;
                if self.in_step == self.step {
                    self.steps.push(self.acc / self.step as f64);
                    self.acc = 0.0;
                    self.in_step = 0;
                }
            }
        }
    }

    /// The result so far.
    #[must_use]
    #[allow(clippy::cast_precision_loss)]
    pub fn finish(&self) -> Loudness {
        // 400 ms blocks = four steps, moving one step at a time.
        let blocks: Vec<f64> = self
            .steps
            .windows(4)
            .map(|w| w.iter().sum::<f64>() / 4.0)
            .collect();
        let lufs = |z: f64| -0.691 + 10.0 * z.log10();
        let above: Vec<f64> = blocks
            .iter()
            .copied()
            .filter(|&z| lufs(z) > -70.0)
            .collect();
        let integrated = if above.is_empty() {
            None
        } else {
            let mean = above.iter().sum::<f64>() / above.len() as f64;
            let gate = lufs(mean) - 10.0;
            let kept: Vec<f64> = above.into_iter().filter(|&z| lufs(z) > gate).collect();
            (!kept.is_empty()).then(|| lufs(kept.iter().sum::<f64>() / kept.len() as f64))
        };
        Loudness {
            integrated,
            true_peak: 20.0 * self.peak.log10(),
        }
    }
}

/// Measures interleaved samples (`channels` per frame) in one go.
#[must_use]
pub fn measure(samples: &[f32], channels: usize, rate: u32) -> Loudness {
    let mut m = Meter::new(channels, rate);
    m.push(samples);
    m.finish()
}

#[cfg(test)]
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_lossless
)]
mod tests {
    use super::*;

    fn sine(freq: f64, dbfs: f64, secs: f64, rate: u32, channels: usize) -> Vec<f32> {
        let amp = 10f64.powf(dbfs / 20.0);
        let n = (secs * f64::from(rate)) as usize;
        let mut out = Vec::with_capacity(n * channels);
        for i in 0..n {
            let v = (amp * (2.0 * PI * freq * i as f64 / f64::from(rate)).sin()) as f32;
            for _ in 0..channels {
                out.push(v);
            }
        }
        out
    }

    #[test]
    fn ebu_3341_case_1_reads_minus_23() {
        // EBU Tech 3341 test 1: stereo 1 kHz sine at −23 dBFS reads −23.0 LUFS (±0.1).
        for rate in [44_100, 48_000] {
            let l = measure(&sine(1000.0, -23.0, 20.0, rate, 2), 2, rate);
            let i = l.integrated.unwrap();
            assert!((i + 23.0).abs() < 0.1, "{rate}: {i}");
        }
    }

    #[test]
    fn true_peak_catches_peaks_between_samples() {
        // A sine at a quarter of the rate, sampled 45° off its peaks: samples read −3 dB, the
        // wave itself reaches 0 dB.
        let rate = 48_000u32;
        let n = 4800;
        let s: Vec<f32> = (0..n)
            .map(|i| (2.0 * PI * (i as f64 / 4.0) + PI / 4.0).sin() as f32)
            .collect();
        let sample_peak = s.iter().fold(0f32, |m, v| m.max(v.abs()));
        assert!((20.0 * f64::from(sample_peak).log10() + 3.01).abs() < 0.05);
        let tp = measure(&s, 1, rate).true_peak;
        assert!(tp > -0.6 && tp < 0.3, "{tp}");
    }
}
