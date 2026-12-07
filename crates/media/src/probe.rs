//! Reads what an MP4 (plain or fragmented) holds: length, picture size, frame rate, tracks.
//! Only box headers and sample tables are read, never the media itself.

use std::io::{Read, Seek, SeekFrom};

use crate::boxes::{be16, be32, be64, children, find};
use crate::{Error, Result};

/// What a file holds.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Probe {
    pub duration_us: i64,
    pub width: u32,
    pub height: u32,
    /// Frames per second (video samples over the video length), 0 without video.
    pub fps: f64,
    pub has_video: bool,
    pub has_audio: bool,
    /// The video's sample entry, e.g. `avc1`.
    pub video_codec: Option<String>,
    pub fragmented: bool,
}

#[derive(Default)]
struct TrackInfo {
    id: u32,
    video: bool,
    audio: bool,
    scale: u32,
    /// Total sample time, in `scale` units.
    units: u64,
    samples: u64,
}

/// Reads a file's boxes (skipping `mdat` bodies) and reports what it holds.
pub fn probe<R: Read + Seek>(mut file: R) -> Result<Probe> {
    let len = file.seek(SeekFrom::End(0))?;
    let mut at = 0u64;
    let mut tracks: Vec<TrackInfo> = Vec::new();
    let mut out = Probe::default();
    let mut movie = (0u32, 0u64);
    while at + 8 <= len {
        file.seek(SeekFrom::Start(at))?;
        let mut head = [0u8; 16];
        let got = read_up_to(&mut file, &mut head)?;
        if got < 8 {
            break;
        }
        let size32 = be32(&head, 0);
        let kind = [head[4], head[5], head[6], head[7]];
        let size = match size32 {
            0 => len - at,
            1 if got == 16 => be64(&head, 8),
            1 => break,
            n => u64::from(n),
        };
        if size < 8 || at + size > len {
            break;
        }
        if &kind == b"moov" || &kind == b"moof" {
            let n = usize::try_from(size).map_err(|_| Error::Invalid("box too large".into()))?;
            let mut buf = vec![0u8; n];
            file.seek(SeekFrom::Start(at))?;
            file.read_exact(&mut buf)?;
            if &kind == b"moov" {
                movie = read_moov(&buf, &mut tracks, &mut out);
            } else {
                out.fragmented = true;
                read_moof(&buf, &mut tracks);
            }
        }
        at += size;
    }
    if tracks.is_empty() {
        return Err(Error::Invalid("not an MP4 file".into()));
    }
    for t in &tracks {
        if t.scale == 0 {
            continue;
        }
        let us = i64::try_from(u128::from(t.units) * 1_000_000 / u128::from(t.scale))
            .unwrap_or(i64::MAX);
        out.duration_us = out.duration_us.max(us);
        out.has_video |= t.video;
        out.has_audio |= t.audio;
        if t.video && us > 0 {
            #[allow(clippy::cast_precision_loss)]
            {
                out.fps = (t.samples as f64) * 1_000_000.0 / (us as f64);
            }
        }
    }
    // A cut-off fragment list beats a stale header; the header fills in files with no samples.
    if out.duration_us == 0 && movie.0 > 0 {
        out.duration_us =
            i64::try_from(u128::from(movie.1) * 1_000_000 / u128::from(movie.0)).unwrap_or(0);
    }
    Ok(out)
}

fn read_up_to<R: Read>(file: &mut R, buf: &mut [u8]) -> Result<usize> {
    let mut got = 0;
    while got < buf.len() {
        let n = file.read(&mut buf[got..])?;
        if n == 0 {
            break;
        }
        got += n;
    }
    Ok(got)
}

/// Fills `tracks` from `moov`; returns the movie's (timescale, duration) from `mvhd`/`mehd`.
fn read_moov(buf: &[u8], tracks: &mut Vec<TrackInfo>, out: &mut Probe) -> (u32, u64) {
    let root = (8, buf.len());
    let mut movie = (0, 0);
    if let Some(mvhd) = find(buf, root, b"mvhd") {
        let b = mvhd.body.0;
        movie = if buf[b] == 1 {
            (be32(buf, b + 20), be64(buf, b + 24))
        } else {
            (be32(buf, b + 12), u64::from(be32(buf, b + 16)))
        };
    }
    if let Some(mehd) = find(buf, root, b"mvex").and_then(|m| find(buf, m.body, b"mehd")) {
        let b = mehd.body.0;
        let d = if buf[b] == 1 {
            be64(buf, b + 4)
        } else {
            u64::from(be32(buf, b + 4))
        };
        if d > 0 {
            movie.1 = d;
        }
    }
    for trak in children(buf, root.0, root.1)
        .into_iter()
        .filter(|f| &f.kind == b"trak")
    {
        let mut t = TrackInfo::default();
        if let Some(tkhd) = find(buf, trak.body, b"tkhd") {
            let b = tkhd.body.0;
            let v1 = buf[b] == 1;
            t.id = be32(buf, b + if v1 { 20 } else { 12 });
            let wh = tkhd.body.1 - 8;
            let (w, h) = (be32(buf, wh) >> 16, be32(buf, wh + 4) >> 16);
            if w > 0 && h > 0 && out.width == 0 {
                out.width = w;
                out.height = h;
            }
        }
        let Some(mdia) = find(buf, trak.body, b"mdia") else {
            continue;
        };
        if let Some(mdhd) = find(buf, mdia.body, b"mdhd") {
            let b = mdhd.body.0;
            t.scale = be32(buf, b + if buf[b] == 1 { 20 } else { 12 });
        }
        if let Some(hdlr) = find(buf, mdia.body, b"hdlr") {
            let kind = &buf[hdlr.body.0 + 8..hdlr.body.0 + 12];
            t.video = kind == b"vide";
            t.audio = kind == b"soun";
        }
        let stbl = find(buf, mdia.body, b"minf").and_then(|m| find(buf, m.body, b"stbl"));
        if let Some(stbl) = stbl {
            if t.video
                && let Some(stsd) = find(buf, stbl.body, b"stsd")
                && let Some(entry) = children(buf, stsd.body.0 + 8, stsd.body.1).first()
            {
                out.video_codec = Some(String::from_utf8_lossy(&entry.kind).into_owned());
                if out.width == 0 {
                    out.width = u32::from(be16(buf, entry.body.0 + 24));
                    out.height = u32::from(be16(buf, entry.body.0 + 26));
                }
            }
            if let Some(stts) = find(buf, stbl.body, b"stts") {
                let b = stts.body.0;
                let n = be32(buf, b + 4) as usize;
                for i in 0..n {
                    let at = b + 8 + i * 8;
                    let count = u64::from(be32(buf, at));
                    t.samples += count;
                    t.units += count * u64::from(be32(buf, at + 4));
                }
            }
        }
        tracks.push(t);
    }
    movie
}

fn read_moof(buf: &[u8], tracks: &mut [TrackInfo]) {
    for traf in children(buf, 8, buf.len())
        .into_iter()
        .filter(|f| &f.kind == b"traf")
    {
        let Some(tfhd) = find(buf, traf.body, b"tfhd") else {
            continue;
        };
        let flags = be32(buf, tfhd.body.0) & 0x00FF_FFFF;
        let id = be32(buf, tfhd.body.0 + 4);
        let mut at = tfhd.body.0 + 8;
        if flags & 0x01 != 0 {
            at += 8;
        }
        if flags & 0x02 != 0 {
            at += 4;
        }
        let default_dur = if flags & 0x08 != 0 { be32(buf, at) } else { 0 };
        let Some(t) = tracks.iter_mut().find(|t| t.id == id) else {
            continue;
        };
        for trun in children(buf, traf.body.0, traf.body.1)
            .into_iter()
            .filter(|f| &f.kind == b"trun")
        {
            let b = trun.body.0;
            let flags = be32(buf, b) & 0x00FF_FFFF;
            let count = be32(buf, b + 4) as usize;
            let mut p = b + 8;
            if flags & 0x01 != 0 {
                p += 4;
            }
            if flags & 0x04 != 0 {
                p += 4;
            }
            let per = [0x100, 0x200, 0x400, 0x800]
                .iter()
                .filter(|f| flags & **f != 0)
                .count()
                * 4;
            for i in 0..count {
                let d = if flags & 0x100 != 0 {
                    be32(buf, p + i * per)
                } else {
                    default_dur
                };
                t.units += u64::from(d);
            }
            t.samples += count as u64;
        }
    }
}
