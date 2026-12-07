//! Sound decoding for analysis (waveform peaks, loudness, beats), in pure Rust with `symphonia`.
//! Only sound is decoded here; pictures always go through the machine's video chip in the editor.
//! Reads MP4/MOV/M4A (AAC), MP3, WAV, FLAC, Ogg Vorbis and Matroska/WebM sound it has a decoder for.

use std::fs::File;
use std::path::Path;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{CODEC_TYPE_NULL, DecoderOptions};
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::{FormatOptions, FormatReader};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

use crate::{Error, Result};

/// What a sound track holds, from its headers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AudioInfo {
    pub rate: u32,
    pub channels: usize,
    /// Frames (samples per channel); `None` when the file doesn't say (some MP3s).
    pub frames: Option<u64>,
}

impl AudioInfo {
    /// Length in µs, when the frame count is known.
    #[must_use]
    pub fn duration_us(&self) -> Option<i64> {
        let frames = self.frames?;
        (self.rate > 0).then(|| {
            i64::try_from(u128::from(frames) * 1_000_000 / u128::from(self.rate))
                .unwrap_or(i64::MAX)
        })
    }
}

fn bad(e: impl std::fmt::Display) -> Error {
    Error::Invalid(format!("sound: {e}"))
}

fn open(path: &Path) -> Result<(Box<dyn FormatReader>, u32)> {
    let file = File::open(path)?;
    let stream = MediaSourceStream::new(
        Box::new(file),
        symphonia::core::io::MediaSourceStreamOptions::default(),
    );
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(&ext.to_ascii_lowercase());
    }
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            stream,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(bad)?;
    let format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL && t.codec_params.sample_rate.is_some())
        .ok_or_else(|| Error::Invalid("no sound track".into()))?;
    let id = track.id;
    Ok((format, id))
}

/// Reads a file's sound track headers without decoding.
pub fn info(path: &Path) -> Result<AudioInfo> {
    let (format, id) = open(path)?;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.id == id)
        .ok_or_else(|| Error::Invalid("no sound track".into()))?;
    let p = &track.codec_params;
    Ok(AudioInfo {
        rate: p.sample_rate.unwrap_or(0),
        channels: p
            .channels
            .map_or(0, symphonia::core::audio::Channels::count),
        frames: p.n_frames,
    })
}

/// Decodes a file's first sound track, handing each block of interleaved `f32` samples to `each`
/// with the rate and channel count. Damaged packets are skipped. Returns what was decoded.
pub fn decode<F: FnMut(u32, usize, &[f32])>(path: &Path, mut each: F) -> Result<AudioInfo> {
    let (mut format, id) = open(path)?;
    let params = format
        .tracks()
        .iter()
        .find(|t| t.id == id)
        .map(|t| t.codec_params.clone())
        .ok_or_else(|| Error::Invalid("no sound track".into()))?;
    let mut decoder = symphonia::default::get_codecs()
        .make(&params, &DecoderOptions::default())
        .map_err(bad)?;
    let mut out = AudioInfo::default();
    let mut frames = 0u64;
    let mut buf: Option<SampleBuffer<f32>> = None;
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(SymError::ResetRequired) => break,
            Err(e) => return Err(bad(e)),
        };
        if packet.track_id() != id {
            continue;
        }
        let block = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymError::DecodeError(_) | SymError::IoError(_)) => continue,
            Err(e) => return Err(bad(e)),
        };
        let spec = *block.spec();
        let need = block.capacity() as u64;
        if buf.as_ref().is_none_or(|b| {
            b.capacity() < usize::try_from(need).unwrap_or(usize::MAX) * spec.channels.count()
        }) {
            buf = Some(SampleBuffer::new(need, spec));
        }
        let Some(b) = buf.as_mut() else { continue };
        b.copy_interleaved_ref(block);
        let channels = spec.channels.count().max(1);
        out.rate = spec.rate;
        out.channels = channels;
        frames += (b.samples().len() / channels) as u64;
        each(spec.rate, channels, b.samples());
    }
    out.frames = Some(frames);
    Ok(out)
}
