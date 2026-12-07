//! One encoded chunk as a binary link frame: a 16-byte header, then the chunk's bytes.
//!
//! | bytes | what |
//! |---|---|
//! | 0 | `b'M'` (marks a media frame) |
//! | 1 | track (index into the recording's tracks) |
//! | 2 | flags: bit 0 = key frame |
//! | 3 | 0 |
//! | 4..12 | timestamp, microseconds, little-endian `i64` |
//! | 12..16 | duration, microseconds, little-endian `u32` (0 = unknown) |

use crate::{Error, Result};

pub const HEADER_LEN: usize = 16;
const MAGIC: u8 = b'M';

/// One encoded video or audio chunk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chunk {
    pub track: u8,
    pub key: bool,
    /// Microseconds on the recording's clock.
    pub ts: i64,
    /// Microseconds; 0 when the encoder didn't say.
    pub dur: u32,
    pub data: Vec<u8>,
}

impl Chunk {
    /// Reads a binary link frame.
    pub fn parse(frame: &[u8]) -> Result<Self> {
        if frame.len() < HEADER_LEN || frame[0] != MAGIC {
            return Err(Error::Invalid("not a media frame".into()));
        }
        let mut ts = [0u8; 8];
        ts.copy_from_slice(&frame[4..12]);
        let mut dur = [0u8; 4];
        dur.copy_from_slice(&frame[12..16]);
        Ok(Self {
            track: frame[1],
            key: frame[2] & 1 == 1,
            ts: i64::from_le_bytes(ts),
            dur: u32::from_le_bytes(dur),
            data: frame[HEADER_LEN..].to_vec(),
        })
    }

    /// The frame for this chunk (what the game sends; used by tests and tools).
    #[must_use]
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(HEADER_LEN + self.data.len());
        out.extend_from_slice(&[MAGIC, self.track, u8::from(self.key), 0]);
        out.extend_from_slice(&self.ts.to_le_bytes());
        out.extend_from_slice(&self.dur.to_le_bytes());
        out.extend_from_slice(&self.data);
        out
    }
}
