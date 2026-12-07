//! Waveform peaks: the lowest and highest sample per short step, at a few zoom levels, so the
//! timeline draws a sound of any length without touching its samples.
//!
//! File layout (little-endian): `MPK1`, `u32` base steps per second, `u32` level count, then per
//! level `u32` steps merged per value and `u32` value count, followed by that many `(i8 min, i8 max)`
//! pairs (−127..127 = −1..1).

/// Base steps per second (10 ms).
pub const BASE_RATE: u32 = 100;
/// Each level merges this many values of the one below.
const FACTOR: u32 = 4;
/// Levels: 10 ms, 40 ms, 160 ms, 640 ms.
const LEVELS: usize = 4;

/// Builds peaks from interleaved samples as they're decoded.
#[derive(Debug, Default)]
pub struct PeakBuilder {
    rate: u64,
    /// Frames seen so far.
    frames: u64,
    /// Step the current values belong to.
    step: u64,
    lo: f32,
    hi: f32,
    base: Vec<(i8, i8)>,
}

#[allow(clippy::cast_possible_truncation)]
fn quant(v: f32) -> i8 {
    (v.clamp(-1.0, 1.0) * 127.0).round() as i8
}

impl PeakBuilder {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// More interleaved samples (`channels` per frame at `rate`); channels are merged. Steps
    /// are exact to the sample (step `i` covers frames `i·rate/100 .. (i+1)·rate/100`).
    pub fn push(&mut self, rate: u32, channels: usize, samples: &[f32]) {
        if self.rate == 0 {
            self.rate = u64::from(rate.max(1));
            self.lo = f32::INFINITY;
            self.hi = f32::NEG_INFINITY;
        }
        for frame in samples.chunks(channels.max(1)) {
            let step = self.frames * u64::from(BASE_RATE) / self.rate;
            if step != self.step {
                self.flush();
                self.step = step;
            }
            for &s in frame {
                self.lo = self.lo.min(s);
                self.hi = self.hi.max(s);
            }
            self.frames += 1;
        }
    }

    fn flush(&mut self) {
        if self.lo <= self.hi {
            self.base.push((quant(self.lo), quant(self.hi)));
        }
        self.lo = f32::INFINITY;
        self.hi = f32::NEG_INFINITY;
    }

    /// The finished peaks.
    #[must_use]
    pub fn finish(mut self) -> Peaks {
        self.flush();
        let mut levels = vec![self.base];
        for _ in 1..LEVELS {
            let below = levels.last().map(Vec::as_slice).unwrap_or_default();
            let next = below
                .chunks(FACTOR as usize)
                .map(|c| {
                    let lo = c.iter().map(|p| p.0).min().unwrap_or(0);
                    let hi = c.iter().map(|p| p.1).max().unwrap_or(0);
                    (lo, hi)
                })
                .collect();
            levels.push(next);
        }
        Peaks { levels }
    }
}

/// Peaks at every level, finest first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peaks {
    pub levels: Vec<Vec<(i8, i8)>>,
}

impl Peaks {
    /// The binary file (see the module docs).
    #[must_use]
    pub fn to_bytes(&self) -> Vec<u8> {
        let total: usize = self.levels.iter().map(Vec::len).sum();
        let mut out = Vec::with_capacity(12 + self.levels.len() * 8 + total * 2);
        out.extend_from_slice(b"MPK1");
        out.extend_from_slice(&BASE_RATE.to_le_bytes());
        out.extend_from_slice(&u32::try_from(self.levels.len()).unwrap_or(0).to_le_bytes());
        let mut merged = 1u32;
        for level in &self.levels {
            out.extend_from_slice(&merged.to_le_bytes());
            out.extend_from_slice(&u32::try_from(level.len()).unwrap_or(u32::MAX).to_le_bytes());
            for &(lo, hi) in level {
                out.extend_from_slice(&[lo.to_le_bytes()[0], hi.to_le_bytes()[0]]);
            }
            merged *= FACTOR;
        }
        out
    }
}
