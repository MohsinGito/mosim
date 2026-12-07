//! The replay buffer: the last N seconds of encoded chunks, kept in memory and dropped a whole
//! key-frame group at a time so the oldest chunk is always a place playback can start.

use std::collections::VecDeque;
use std::io::{Seek, Write};

use crate::Result;
use crate::chunk::Chunk;
use crate::fmp4::{FragmentWriter, TrackConfig, TrackKind};

pub struct ReplayRing {
    keep_us: i64,
    tracks: Vec<TrackConfig>,
    chunks: VecDeque<Chunk>,
    bytes: usize,
}

impl ReplayRing {
    #[must_use]
    pub fn new(tracks: Vec<TrackConfig>, seconds: u32) -> Self {
        Self {
            keep_us: i64::from(seconds) * 1_000_000,
            tracks,
            chunks: VecDeque::new(),
            bytes: 0,
        }
    }

    fn video(&self, c: &Chunk) -> bool {
        self.tracks
            .get(usize::from(c.track))
            .is_some_and(|t| t.kind == TrackKind::Video)
    }

    fn has_video(&self) -> bool {
        self.tracks.iter().any(|t| t.kind == TrackKind::Video)
    }

    pub fn push(&mut self, chunk: Chunk) {
        // Wait for a start point: with video, the first chunk kept is a key frame.
        if self.chunks.is_empty() && self.has_video() && !(chunk.key && self.video(&chunk)) {
            return;
        }
        self.bytes += chunk.data.len();
        let newest = chunk.ts;
        self.chunks.push_back(chunk);
        self.trim(newest);
    }

    fn trim(&mut self, newest: i64) {
        if !self.has_video() {
            while self
                .chunks
                .front()
                .is_some_and(|c| newest - c.ts > self.keep_us)
            {
                let c = self.chunks.pop_front();
                self.bytes -= c.map_or(0, |c| c.data.len());
            }
            return;
        }
        // Drop the oldest key-frame group while what's after it still covers the length.
        loop {
            let next_key = self
                .chunks
                .iter()
                .enumerate()
                .skip(1)
                .find(|(_, c)| c.key && self.video(c))
                .map(|(i, c)| (i, c.ts));
            let Some((i, ts)) = next_key else {
                return;
            };
            if newest - ts < self.keep_us {
                return;
            }
            for c in self.chunks.drain(..i) {
                self.bytes -= c.data.len();
            }
        }
    }

    /// Memory held, in bytes.
    #[must_use]
    pub fn bytes(&self) -> usize {
        self.bytes
    }

    /// Seconds held (µs).
    #[must_use]
    pub fn span_us(&self) -> i64 {
        match (self.chunks.front(), self.chunks.back()) {
            (Some(a), Some(b)) => b.ts - a.ts,
            _ => 0,
        }
    }

    /// Writes what's held as one recording; returns its length in µs (0 when empty).
    pub fn save<W: Write + Seek>(&self, out: W) -> Result<(W, i64)> {
        let mut w = FragmentWriter::new(out, &self.tracks)?;
        for c in &self.chunks {
            w.push(c.clone())?;
        }
        w.finish()
    }
}
