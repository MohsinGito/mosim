//! Fragmented MP4 writer for recordings.
//!
//! `ftyp` + `moov` go first (with empty sample tables and `mvex`), then one `moof` + `mdat` per
//! fragment (each starting on a video key frame, about half a second long). The file plays at
//! every fragment boundary, so a recording that's cut off keeps everything up to its last
//! fragment, and Stop only writes the last fragment and the total length.

use std::io::{Seek, SeekFrom, Write};

use serde::Deserialize;

use crate::boxes::{Body, full, group, plain};
use crate::chunk::Chunk;
use crate::{Error, Result};

/// A fragment is closed at the first video key frame after this much media.
const FRAGMENT_US: i64 = 500_000;
const VIDEO_SCALE: u32 = 90_000;
/// `mvhd` / `mehd` time units per second.
const MOVIE_SCALE: u32 = 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrackKind {
    Video,
    Audio,
}

/// One track of a recording, as the game's encoder describes it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackConfig {
    pub kind: TrackKind,
    /// `WebCodecs` codec string: `avc1.640033`, `mp4a.40.2`, `opus`.
    pub codec: String,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub sample_rate: u32,
    #[serde(default)]
    pub channels: u16,
    /// The encoder's `decoderConfig.description`: `avcC` for H.264, the `AudioSpecificConfig` for
    /// AAC, `OpusHead` for Opus (optional).
    #[serde(default)]
    pub description: Vec<u8>,
}

impl TrackConfig {
    pub(crate) fn scale(&self) -> u32 {
        match self.kind {
            TrackKind::Video => VIDEO_SCALE,
            TrackKind::Audio if self.is_opus() => 48_000,
            TrackKind::Audio => self.sample_rate.max(1),
        }
    }

    fn is_opus(&self) -> bool {
        self.codec.eq_ignore_ascii_case("opus")
    }

    pub(crate) fn check(&self) -> Result<()> {
        let ok = match self.kind {
            TrackKind::Video => {
                self.codec.starts_with("avc1")
                    && !self.description.is_empty()
                    && self.width > 0
                    && self.height > 0
            }
            TrackKind::Audio => {
                (self.codec.starts_with("mp4a") || self.is_opus())
                    && self.channels > 0
                    && self.sample_rate > 0
            }
        };
        if ok {
            Ok(())
        } else {
            Err(Error::Invalid(format!(
                "can't record a {:?} track as {}",
                self.kind, self.codec
            )))
        }
    }
}

struct Sample {
    /// Decode time in the track's units, from the recording's start.
    dt: u64,
    dur: u32,
    key: bool,
    data: Vec<u8>,
}

struct Track {
    cfg: TrackConfig,
    scale: u32,
    /// Waiting for the next sample to learn its length.
    pending: Option<Sample>,
    /// Ready for the next fragment.
    ready: Vec<Sample>,
    /// The end of the last sample written, in track units.
    end: u64,
    /// Last known sample length, for the final sample.
    last_dur: u32,
}

impl Track {
    fn to_units(&self, us: i64) -> u64 {
        let us = u64::try_from(us.max(0)).unwrap_or(0);
        u64::try_from(u128::from(us) * u128::from(self.scale) / 1_000_000).unwrap_or(u64::MAX)
    }

    /// The pending sample gets its length from `next_dt` and is ready to write.
    fn settle(&mut self, next_dt: Option<u64>) {
        let Some(mut s) = self.pending.take() else {
            return;
        };
        s.dur = match next_dt {
            Some(n) if n > s.dt => u32::try_from(n - s.dt).unwrap_or(u32::MAX),
            _ if s.dur > 0 => s.dur,
            _ => self.last_dur.max(1),
        };
        self.last_dur = s.dur;
        self.ready.push(s);
    }

    fn ready_us(&self) -> i64 {
        let units: u64 = self.ready.iter().map(|s| u64::from(s.dur)).sum();
        i64::try_from(u128::from(units) * 1_000_000 / u128::from(self.scale)).unwrap_or(i64::MAX)
    }
}

/// Writes one recording. Samples go in through [`push`](Self::push) in the order the encoders
/// made them; [`finish`](Self::finish) closes the file.
pub struct FragmentWriter<W: Write + Seek> {
    out: W,
    tracks: Vec<Track>,
    /// Where `mehd`'s duration is, to set it at the end.
    mehd_at: u64,
    seq: u32,
    /// The recording's zero: the first video key frame's timestamp (µs).
    t0: Option<i64>,
    has_video: bool,
    bytes: u64,
}

impl<W: Write + Seek> FragmentWriter<W> {
    /// Starts a file with these tracks (index = the chunk's `track`).
    pub fn new(mut out: W, tracks: &[TrackConfig]) -> Result<Self> {
        if tracks.is_empty() || tracks.len() > 8 {
            return Err(Error::Invalid("a recording needs 1 to 8 tracks".into()));
        }
        for t in tracks {
            t.check()?;
        }
        let has_video = tracks.iter().any(|t| t.kind == TrackKind::Video);
        let ftyp = ftyp(has_video);
        let (moov, mehd_in_moov) = moov(tracks);
        out.write_all(&ftyp)?;
        out.write_all(&moov)?;
        Ok(Self {
            out,
            tracks: tracks
                .iter()
                .map(|cfg| Track {
                    scale: cfg.scale(),
                    cfg: cfg.clone(),
                    pending: None,
                    ready: Vec::new(),
                    end: 0,
                    last_dur: 0,
                })
                .collect(),
            mehd_at: (ftyp.len() + mehd_in_moov) as u64,
            seq: 0,
            t0: None,
            has_video,
            bytes: (ftyp.len() + moov.len()) as u64,
        })
    }

    /// Adds one encoded chunk. Chunks before the first video key frame (or on an unknown track)
    /// are skipped.
    pub fn push(&mut self, chunk: Chunk) -> Result<()> {
        let i = usize::from(chunk.track);
        let Some(track) = self.tracks.get(i) else {
            return Ok(());
        };
        let video = track.cfg.kind == TrackKind::Video;
        let t0 = match self.t0 {
            Some(t) => t,
            None if !self.has_video || (video && chunk.key) => {
                self.t0 = Some(chunk.ts);
                chunk.ts
            }
            None => return Ok(()),
        };
        if chunk.ts < t0 {
            return Ok(());
        }
        let track = &mut self.tracks[i];
        let dt = track.to_units(chunk.ts - t0).max(track.end);
        let dur = u32::try_from(track.to_units(i64::from(chunk.dur))).unwrap_or(0);
        track.settle(Some(dt));
        // A video key frame (or, with no video, enough sound) starts the next fragment.
        let cut = if self.has_video {
            video && chunk.key && self.tracks[i].ready_us() >= FRAGMENT_US
        } else {
            self.tracks[i].ready_us() >= FRAGMENT_US
        };
        if cut {
            self.fragment()?;
        }
        let track = &mut self.tracks[i];
        track.end = dt;
        track.pending = Some(Sample {
            dt,
            dur,
            key: chunk.key,
            data: chunk.data,
        });
        Ok(())
    }

    /// Bytes written so far.
    #[must_use]
    pub fn bytes(&self) -> u64 {
        self.bytes
    }

    /// Writes the samples that are ready as one `moof` + `mdat`.
    fn fragment(&mut self) -> Result<()> {
        if self.tracks.iter().all(|t| t.ready.is_empty()) {
            return Ok(());
        }
        self.seq += 1;
        let mut trafs = Vec::new();
        // Where each traf's `trun` data offset sits inside its traf, and how much data it has.
        let mut patches: Vec<(usize, usize)> = Vec::new();
        for (i, t) in self.tracks.iter().enumerate() {
            if t.ready.is_empty() {
                continue;
            }
            let id = u32::try_from(i + 1).unwrap_or(1);
            let tfhd = full(b"tfhd", 0, 0x02_0000, &id.to_be_bytes());
            let tfdt = full(b"tfdt", 1, 0, &t.ready[0].dt.to_be_bytes());
            let mut trun = Body::default();
            trun.u32(u32::try_from(t.ready.len()).unwrap_or(u32::MAX))
                .u32(0);
            for s in &t.ready {
                let flags = if t.cfg.kind == TrackKind::Audio || s.key {
                    0x0200_0000
                } else {
                    0x0101_0000
                };
                trun.u32(s.dur)
                    .u32(u32::try_from(s.data.len()).unwrap_or(u32::MAX))
                    .u32(flags);
            }
            let trun = full(b"trun", 0, 0x0701, &trun.0);
            // traf header 8 + tfhd + tfdt + trun header 8 + version/flags 4 + count 4.
            let offset_in_traf = 8 + tfhd.len() + tfdt.len() + 16;
            let data: usize = t.ready.iter().map(|s| s.data.len()).sum();
            patches.push((offset_in_traf, data));
            trafs.push(group(b"traf", &[tfhd, tfdt, trun]));
        }
        let mfhd = full(b"mfhd", 0, 0, &self.seq.to_be_bytes());
        let mut moof = mfhd.clone();
        let mut traf_at = Vec::new();
        for traf in &trafs {
            traf_at.push(8 + moof.len());
            moof.extend_from_slice(traf);
        }
        let mut moof = plain(b"moof", &moof);
        let mut data_at = moof.len() + 8;
        for ((at, len), base) in patches.iter().zip(&traf_at) {
            let pos = base + at;
            let off = i32::try_from(data_at).unwrap_or(i32::MAX);
            moof[pos..pos + 4].copy_from_slice(&off.to_be_bytes());
            data_at += len;
        }
        let mdat_len = data_at - moof.len();
        self.out.write_all(&moof)?;
        self.out
            .write_all(&u32::try_from(mdat_len).unwrap_or(u32::MAX).to_be_bytes())?;
        self.out.write_all(b"mdat")?;
        for t in &mut self.tracks {
            for s in t.ready.drain(..) {
                self.out.write_all(&s.data)?;
            }
        }
        self.out.flush()?;
        self.bytes += (moof.len() + mdat_len) as u64;
        Ok(())
    }

    /// Writes what's left, sets the total length, and returns the output and the length in µs.
    pub fn finish(mut self) -> Result<(W, i64)> {
        for t in &mut self.tracks {
            t.settle(None);
        }
        // Length = the longest track, video first.
        let mut len_us = 0i64;
        for t in &self.tracks {
            let end = t
                .ready
                .last()
                .map_or(t.end + u64::from(t.last_dur), |s| s.dt + u64::from(s.dur));
            let us = i64::try_from(u128::from(end) * 1_000_000 / u128::from(t.scale))
                .unwrap_or(i64::MAX);
            len_us = len_us.max(us);
        }
        self.fragment()?;
        let movie = u32::try_from(len_us * i64::from(MOVIE_SCALE) / 1_000_000).unwrap_or(u32::MAX);
        self.out.seek(SeekFrom::Start(self.mehd_at))?;
        self.out.write_all(&movie.to_be_bytes())?;
        self.out.seek(SeekFrom::End(0))?;
        self.out.flush()?;
        Ok((self.out, if self.seq == 0 { 0 } else { len_us }))
    }

    /// The recording clock (µs) the file starts at: its first video key frame.
    #[must_use]
    pub fn start_ts(&self) -> Option<i64> {
        self.t0
    }

    /// Whether any media was written.
    #[must_use]
    pub fn started(&self) -> bool {
        self.t0.is_some()
    }
}

fn ftyp(video: bool) -> Vec<u8> {
    let mut b = Body::default();
    b.bytes(b"isom")
        .u32(0x200)
        .bytes(b"isom")
        .bytes(b"iso6")
        .bytes(b"mp41");
    if video {
        b.bytes(b"avc1");
    }
    plain(b"ftyp", &b.0)
}

/// The `moov` box and where `mehd`'s duration field sits inside it.
fn moov(tracks: &[TrackConfig]) -> (Vec<u8>, usize) {
    let mut mvhd = Body::default();
    mvhd.u32(0)
        .u32(0)
        .u32(MOVIE_SCALE)
        .u32(0)
        .u32(0x0001_0000)
        .u16(0x0100)
        .zeros(10);
    mvhd.matrix().zeros(24);
    mvhd.u32(u32::try_from(tracks.len() + 1).unwrap_or(2));
    let mvhd = full(b"mvhd", 0, 0, &mvhd.0);
    let track_boxes: Vec<Vec<u8>> = tracks
        .iter()
        .enumerate()
        .map(|(i, t)| trak(u32::try_from(i + 1).unwrap_or(1), t))
        .collect();
    let mut mvex = vec![full(b"mehd", 0, 0, &0u32.to_be_bytes())];
    for i in 0..tracks.len() {
        let mut trex = Body::default();
        trex.u32(u32::try_from(i + 1).unwrap_or(1))
            .u32(1)
            .u32(0)
            .u32(0)
            .u32(0);
        mvex.push(full(b"trex", 0, 0, &trex.0));
    }
    let mvex = group(b"mvex", &mvex);
    let mut body = mvhd;
    for t in &track_boxes {
        body.extend_from_slice(t);
    }
    // moov header 8 + everything before mvex + mvex header 8 + mehd header 12.
    let mehd_at = 8 + body.len() + 8 + 12;
    body.extend_from_slice(&mvex);
    (plain(b"moov", &body), mehd_at)
}

fn trak(id: u32, t: &TrackConfig) -> Vec<u8> {
    let video = t.kind == TrackKind::Video;
    let mut tkhd = Body::default();
    tkhd.u32(0)
        .u32(0)
        .u32(id)
        .u32(0)
        .u32(0)
        .zeros(8)
        .u16(0)
        .u16(0);
    tkhd.u16(if video { 0 } else { 0x0100 }).u16(0).matrix();
    tkhd.u32(t.width << 16).u32(t.height << 16);
    let tkhd = full(b"tkhd", 0, 7, &tkhd.0);

    let mut mdhd = Body::default();
    mdhd.u32(0).u32(0).u32(t.scale()).u32(0).u16(0x55C4).u16(0);
    let mdhd = full(b"mdhd", 0, 0, &mdhd.0);
    let (handler, name): (&[u8; 4], &[u8]) = if video {
        (b"vide", b"Mosim video\0")
    } else {
        (b"soun", b"Mosim sound\0")
    };
    let mut hdlr = Body::default();
    hdlr.u32(0).bytes(handler).zeros(12).bytes(name);
    let hdlr = full(b"hdlr", 0, 0, &hdlr.0);

    let media_header = if video {
        full(b"vmhd", 0, 1, &[0; 8])
    } else {
        full(b"smhd", 0, 0, &[0; 4])
    };
    let dref = full(
        b"dref",
        0,
        0,
        &[1u32.to_be_bytes().to_vec(), full(b"url ", 0, 1, &[])].concat(),
    );
    let dinf = group(b"dinf", &[dref]);
    let stsd = full(
        b"stsd",
        0,
        0,
        &[1u32.to_be_bytes().to_vec(), sample_entry(t)].concat(),
    );
    let empty = |k: &[u8; 4]| full(k, 0, 0, &0u32.to_be_bytes());
    let stbl = group(
        b"stbl",
        &[
            stsd,
            empty(b"stts"),
            empty(b"stsc"),
            full(b"stsz", 0, 0, &[0u8; 8]),
            empty(b"stco"),
        ],
    );
    let minf = group(b"minf", &[media_header, dinf, stbl]);
    let mdia = group(b"mdia", &[mdhd, hdlr, minf]);
    group(b"trak", &[tkhd, mdia])
}

pub(crate) fn sample_entry(t: &TrackConfig) -> Vec<u8> {
    let mut b = Body::default();
    b.zeros(6).u16(1);
    if t.kind == TrackKind::Video {
        b.zeros(16)
            .u16(u16::try_from(t.width).unwrap_or(u16::MAX))
            .u16(u16::try_from(t.height).unwrap_or(u16::MAX))
            .u32(0x0048_0000)
            .u32(0x0048_0000)
            .u32(0)
            .u16(1)
            .zeros(32)
            .u16(0x0018)
            .u16(0xFFFF)
            .bytes(&plain(b"avcC", &t.description));
        return plain(b"avc1", &b.0);
    }
    let rate = if t.is_opus() { 48_000 } else { t.sample_rate };
    b.zeros(8)
        .u16(t.channels)
        .u16(16)
        .u32(0)
        .u32(if rate > 0xFFFF { 0 } else { rate << 16 });
    if t.is_opus() {
        b.bytes(&dops(t));
        plain(b"Opus", &b.0)
    } else {
        b.bytes(&esds(t));
        plain(b"mp4a", &b.0)
    }
}

/// MPEG-4 descriptor: tag, length, body.
fn descriptor(tag: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    let len = u32::try_from(body.len()).unwrap_or(0);
    // Four length bytes, 7 bits each.
    out.extend_from_slice(&[
        0x80 | ((len >> 21) & 0x7F) as u8,
        0x80 | ((len >> 14) & 0x7F) as u8,
        0x80 | ((len >> 7) & 0x7F) as u8,
        (len & 0x7F) as u8,
    ]);
    out.extend_from_slice(body);
    out
}

fn esds(t: &TrackConfig) -> Vec<u8> {
    let asc = if t.description.is_empty() {
        audio_specific_config(t.sample_rate, t.channels)
    } else {
        t.description.clone()
    };
    let mut dc = Body::default();
    dc.u8(0x40).u8(0x15).zeros(3).u32(0).u32(0);
    dc.bytes(&descriptor(5, &asc));
    let mut es = Body::default();
    es.u16(0).u8(0);
    es.bytes(&descriptor(4, &dc.0)).bytes(&descriptor(6, &[2]));
    full(b"esds", 0, 0, &descriptor(3, &es.0))
}

/// AAC-LC config for a rate and channel count.
fn audio_specific_config(rate: u32, channels: u16) -> Vec<u8> {
    const RATES: [u32; 13] = [
        96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
    ];
    let fi = RATES
        .iter()
        .position(|r| *r == rate)
        .and_then(|i| u16::try_from(i).ok())
        .unwrap_or(4);
    let v = (2u16 << 11) | (fi << 7) | ((channels & 0xF) << 3);
    v.to_be_bytes().to_vec()
}

fn dops(t: &TrackConfig) -> Vec<u8> {
    // OpusHead: "OpusHead", version, channels, pre-skip (LE), rate (LE), gain (LE), family.
    let head = &t.description;
    let pre_skip = if head.len() >= 12 && &head[..8] == b"OpusHead" {
        u16::from_le_bytes([head[10], head[11]])
    } else {
        312
    };
    let mut b = Body::default();
    b.u8(0)
        .u8(u8::try_from(t.channels).unwrap_or(2))
        .u16(pre_skip)
        .u32(t.sample_rate)
        .u16(0)
        .u8(0);
    plain(b"dOps", &b.0)
}
