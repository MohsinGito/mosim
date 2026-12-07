//! Mosim media (Studio): pure-Rust work on media files, no codecs.
//!
//! Video is encoded and decoded by the machine's video chip through `WebCodecs` in the game page and
//! the editor; this crate only moves the already-encoded bytes. It holds:
//! - [`chunk`]: the binary link frame a game sends for each encoded chunk,
//! - [`fmp4`]: the fragmented MP4 writer a recording streams into (playable at every fragment),
//! - [`ring`]: the replay buffer (the last N seconds, saved on demand),
//! - [`probe`]: reading an MP4's length, size and tracks back,
//! - [`index`]: where every encoded sample sits in an MP4, for the editor's decoder,
//! - [`mp4`]: the fast-start MP4 writer exports go into,
//! - [`loudness`]: a mix's loudness and true peak (EBU R128),
//! - [`audio`]: sound decoding for analysis (`symphonia`), [`peaks`]: waveform peaks,
//!   [`beats`]: tempo, beat grid and strong onsets, [`webm`]: `WebM` / MKV headers.

pub mod audio;
pub mod beats;
pub mod boxes;
pub mod chunk;
pub mod fmp4;
pub mod index;
pub mod loudness;
pub mod mp4;
pub mod peaks;
pub mod probe;
pub mod ring;
pub mod webm;

pub use chunk::{Chunk, HEADER_LEN};
pub use fmp4::{FragmentWriter, TrackConfig, TrackKind};
pub use index::{IndexKind, MediaIndex, TrackIndex, index};
pub use loudness::{Loudness, Meter as LoudnessMeter, measure as measure_loudness};
pub use mp4::Mp4Writer;
pub use probe::{Probe, probe};
pub use ring::ReplayRing;

/// Something wrong with a recording or a file.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, Error>;
