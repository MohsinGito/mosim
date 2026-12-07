//! The sample index of an MP4 (plain or fragmented): for every video and sound track, its
//! decoder setup (`WebCodecs` codec string and description) and where each encoded sample sits
//! in the file, with its times. The editor reads exactly those byte ranges and hands them to the
//! machine's decoder; this crate never touches the media itself.

use std::io::{Read, Seek, SeekFrom};

use crate::boxes::{Found, be16, be32, be64, children, find};
use crate::{Error, Result};

/// Video or sound.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IndexKind {
    Video,
    Audio,
}

/// One track's decoder setup and samples (in decode order). Times are microseconds from the
/// file's start (after its edit list); `pts` is when a sample is shown, `dts` when it's decoded.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct TrackIndex {
    pub id: u32,
    pub kind: Option<IndexKind>,
    /// `WebCodecs` codec string (`avc1.640033`, `mp4a.40.2`, `opus`), or the sample entry's name
    /// when Mosim can't describe it (`hvc1`, …).
    pub codec: String,
    /// The decoder's `description`: `avcC` for H.264, the `AudioSpecificConfig` for AAC,
    /// `OpusHead` for Opus.
    pub description: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub sample_rate: u32,
    pub channels: u16,
    pub offset: Vec<u64>,
    pub size: Vec<u32>,
    pub dts: Vec<i64>,
    pub pts: Vec<i64>,
    pub dur: Vec<i64>,
    /// Indexes of key (sync) samples, ascending.
    pub keys: Vec<u32>,
}

/// Every video and sound track of a file.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct MediaIndex {
    pub duration_us: i64,
    pub tracks: Vec<TrackIndex>,
}

/// Per-track state while reading.
#[derive(Default)]
struct Build {
    t: TrackIndex,
    scale: u32,
    /// Subtracted from every presentation time (edit list), in track units.
    shift: i64,
    trex_dur: u32,
    trex_size: u32,
    trex_flags: u32,
    /// Decode time reached by the samples so far (fragmented files without `tfdt`).
    next_dt: u64,
    /// Raw times in track units, converted at the end.
    raw_dts: Vec<u64>,
    raw_cto: Vec<i64>,
    raw_dur: Vec<u32>,
}

/// Reads a file's boxes and returns its sample index.
pub fn index<R: Read + Seek>(mut file: R) -> Result<MediaIndex> {
    let len = file.seek(SeekFrom::End(0))?;
    let mut at = 0u64;
    let mut builds: Vec<Build> = Vec::new();
    let mut moov_seen = false;
    while at + 8 <= len {
        file.seek(SeekFrom::Start(at))?;
        let mut head = [0u8; 16];
        let got = read_up_to(&mut file, &mut head)?;
        if got < 8 {
            break;
        }
        let kind = [head[4], head[5], head[6], head[7]];
        let size = match be32(&head, 0) {
            0 => len - at,
            1 if got == 16 => be64(&head, 8),
            1 => break,
            n => u64::from(n),
        };
        if size < 8 || at + size > len {
            break;
        }
        if &kind == b"moov" || (&kind == b"moof" && moov_seen) {
            let n = usize::try_from(size).map_err(|_| Error::Invalid("box too large".into()))?;
            let mut buf = vec![0u8; n];
            file.seek(SeekFrom::Start(at))?;
            file.read_exact(&mut buf)?;
            if &kind == b"moov" {
                builds = read_moov(&buf)?;
                moov_seen = true;
            } else {
                read_moof(&buf, at, &mut builds);
            }
        }
        at += size;
    }
    if !moov_seen {
        return Err(Error::Invalid("not an MP4 file".into()));
    }
    let mut out = MediaIndex::default();
    for b in builds {
        let Some(t) = finish(b) else { continue };
        if let (Some(last), Some(d)) = (t.pts.iter().max(), t.dur.last()) {
            out.duration_us = out.duration_us.max(last + d);
        }
        out.tracks.push(t);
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

fn to_us(units: i64, scale: u32) -> i64 {
    if scale == 0 {
        return 0;
    }
    i64::try_from(i128::from(units) * 1_000_000 / i128::from(scale)).unwrap_or(i64::MAX)
}

/// Converts the raw times, drops tracks that aren't video or sound.
fn finish(mut b: Build) -> Option<TrackIndex> {
    b.t.kind?;
    let n = b.raw_dts.len();
    b.t.dts = Vec::with_capacity(n);
    b.t.pts = Vec::with_capacity(n);
    b.t.dur = Vec::with_capacity(n);
    for i in 0..n {
        let dts = i64::try_from(b.raw_dts[i]).unwrap_or(i64::MAX);
        b.t.dts.push(to_us(dts - b.shift, b.scale));
        b.t.pts.push(to_us(
            dts + b.raw_cto.get(i).copied().unwrap_or(0) - b.shift,
            b.scale,
        ));
        b.t.dur.push(to_us(i64::from(b.raw_dur[i]), b.scale));
    }
    if b.t.keys.is_empty() && n > 0 {
        b.t.keys.push(0);
    }
    Some(b.t)
}

fn read_moov(buf: &[u8]) -> Result<Vec<Build>> {
    let root = (8, buf.len());
    let movie_scale = find(buf, root, b"mvhd").map_or(1000, |m| {
        let b = m.body.0;
        be32(buf, b + if buf[b] == 1 { 20 } else { 12 })
    });
    let trex: Vec<Found> = find(buf, root, b"mvex")
        .map(|m| children(buf, m.body.0, m.body.1))
        .unwrap_or_default()
        .into_iter()
        .filter(|f| &f.kind == b"trex")
        .collect();
    let mut out = Vec::new();
    for trak in children(buf, root.0, root.1)
        .into_iter()
        .filter(|f| &f.kind == b"trak")
    {
        let mut b = Build::default();
        if let Some(tkhd) = find(buf, trak.body, b"tkhd") {
            let at = tkhd.body.0;
            b.t.id = be32(buf, at + if buf[at] == 1 { 20 } else { 12 });
            let wh = tkhd.body.1 - 8;
            b.t.width = be32(buf, wh) >> 16;
            b.t.height = be32(buf, wh + 4) >> 16;
        }
        for x in &trex {
            if be32(buf, x.body.0 + 4) == b.t.id {
                b.trex_dur = be32(buf, x.body.0 + 12);
                b.trex_size = be32(buf, x.body.0 + 16);
                b.trex_flags = be32(buf, x.body.0 + 20);
            }
        }
        let Some(mdia) = find(buf, trak.body, b"mdia") else {
            continue;
        };
        if let Some(mdhd) = find(buf, mdia.body, b"mdhd") {
            let at = mdhd.body.0;
            b.scale = be32(buf, at + if buf[at] == 1 { 20 } else { 12 });
        }
        if let Some(hdlr) = find(buf, mdia.body, b"hdlr") {
            b.t.kind = match &buf[hdlr.body.0 + 8..hdlr.body.0 + 12] {
                b"vide" => Some(IndexKind::Video),
                b"soun" => Some(IndexKind::Audio),
                _ => None,
            };
        }
        b.shift = edit_shift(buf, trak.body, movie_scale, b.scale);
        let Some(stbl) = find(buf, mdia.body, b"minf").and_then(|m| find(buf, m.body, b"stbl"))
        else {
            continue;
        };
        if let Some(stsd) = find(buf, stbl.body, b"stsd")
            && let Some(entry) = children(buf, stsd.body.0 + 8, stsd.body.1).first()
        {
            sample_entry(buf, entry, &mut b.t);
        }
        sample_table(buf, stbl.body, &mut b)?;
        out.push(b);
    }
    Ok(out)
}

/// What the edit list cuts from the start (in track units); an empty first edit delays the
/// track instead (a negative shift).
fn edit_shift(buf: &[u8], trak: (usize, usize), movie_scale: u32, scale: u32) -> i64 {
    let Some(elst) = find(buf, trak, b"edts").and_then(|e| find(buf, e.body, b"elst")) else {
        return 0;
    };
    let at = elst.body.0;
    let v1 = buf[at] == 1;
    let n = be32(buf, at + 4) as usize;
    let mut delay = 0i64;
    for i in 0..n.min(4) {
        let (dur, time) = if v1 {
            let e = at + 8 + i * 20;
            (
                i64::try_from(be64(buf, e)).unwrap_or(0),
                i64::from_be_bytes(be64(buf, e + 8).to_be_bytes()),
            )
        } else {
            let e = at + 8 + i * 12;
            (
                i64::from(be32(buf, e)),
                i64::from(i32::from_be_bytes(be32(buf, e + 4).to_be_bytes())),
            )
        };
        if time == -1 {
            if movie_scale > 0 {
                delay +=
                    i64::try_from(i128::from(dur) * i128::from(scale) / i128::from(movie_scale))
                        .unwrap_or(0);
            }
            continue;
        }
        return time - delay;
    }
    -delay
}

/// The decoder setup from the first sample entry.
#[allow(clippy::many_single_char_names)]
fn sample_entry(buf: &[u8], entry: &Found, t: &mut TrackIndex) {
    let name = String::from_utf8_lossy(&entry.kind).into_owned();
    let b = entry.body.0;
    match t.kind {
        Some(IndexKind::Video) => {
            let (w, h) = (u32::from(be16(buf, b + 24)), u32::from(be16(buf, b + 26)));
            if w > 0 && h > 0 {
                t.width = w;
                t.height = h;
            }
            t.codec.clone_from(&name);
            if name == "avc1" || name == "avc3" {
                if let Some(avcc) = find(buf, (b + 78, entry.body.1), b"avcC") {
                    let d = &buf[avcc.body.0..avcc.body.1];
                    if d.len() >= 4 {
                        t.codec = format!("{name}.{:02x}{:02x}{:02x}", d[1], d[2], d[3]);
                    }
                    t.description = d.to_vec();
                }
            }
        }
        Some(IndexKind::Audio) => {
            t.channels = be16(buf, b + 16);
            t.sample_rate = be32(buf, b + 24) >> 16;
            t.codec.clone_from(&name);
            // QuickTime sound descriptions v1/v2 carry more fields before their children.
            let extra = match be16(buf, b + 8) {
                1 => 16,
                2 => 36,
                _ => 0,
            };
            let kids = (b + 28 + extra, entry.body.1);
            if name == "mp4a" {
                // QuickTime files keep it inside a `wave` box.
                let esds = find(buf, kids, b"esds")
                    .or_else(|| find(buf, kids, b"wave").and_then(|w| find(buf, w.body, b"esds")));
                if let Some(esds) = esds {
                    let (oti, asc) = read_esds(&buf[esds.body.0 + 4..esds.body.1]);
                    if oti == 0x40 && !asc.is_empty() {
                        t.codec = format!("mp4a.40.{}", asc[0] >> 3);
                    } else if oti != 0 {
                        t.codec = format!("mp4a.{oti:02x}");
                    }
                    t.description = asc;
                }
            } else if name == "Opus" {
                t.codec = "opus".into();
                t.sample_rate = 48_000;
                if let Some(d) = find(buf, kids, b"dOps") {
                    t.description = opus_head(&buf[d.body.0..d.body.1]);
                }
            }
        }
        None => {}
    }
}

/// An MPEG-4 descriptor at `at`: (tag, body range).
fn descriptor(d: &[u8], at: usize) -> Option<(u8, usize, usize)> {
    let tag = *d.get(at)?;
    let mut len = 0usize;
    let mut p = at + 1;
    for _ in 0..4 {
        let b = *d.get(p)?;
        p += 1;
        len = (len << 7) | usize::from(b & 0x7F);
        if b & 0x80 == 0 {
            break;
        }
    }
    Some((tag, p, (p + len).min(d.len())))
}

/// The object type and `AudioSpecificConfig` from an `esds` body.
fn read_esds(d: &[u8]) -> (u8, Vec<u8>) {
    let Some((3, es, es_end)) = descriptor(d, 0) else {
        return (0, Vec::new());
    };
    let flags = d.get(es + 2).copied().unwrap_or(0);
    let mut p = es + 3;
    if flags & 0x80 != 0 {
        p += 2;
    }
    if flags & 0x40 != 0 {
        p += 1 + usize::from(d.get(p).copied().unwrap_or(0));
    }
    if flags & 0x20 != 0 {
        p += 2;
    }
    while p < es_end {
        let Some((tag, body, end)) = descriptor(d, p) else {
            break;
        };
        if tag == 4 {
            let oti = d.get(body).copied().unwrap_or(0);
            if let Some((5, s, e)) = descriptor(d, body + 13) {
                return (oti, d[s..e].to_vec());
            }
            return (oti, Vec::new());
        }
        p = end;
    }
    (0, Vec::new())
}

/// `OpusHead` (what `WebCodecs` wants) from a `dOps` body (big-endian → little-endian).
fn opus_head(d: &[u8]) -> Vec<u8> {
    if d.len() < 11 {
        return Vec::new();
    }
    let mut out = b"OpusHead".to_vec();
    out.push(1);
    out.push(d[1]);
    out.extend_from_slice(&[d[3], d[2]]);
    out.extend_from_slice(&[d[7], d[6], d[5], d[4]]);
    out.extend_from_slice(&[d[9], d[8]]);
    out.extend_from_slice(&d[10..]);
    out
}

/// Fills a plain MP4's samples from `stsz`, `stco`/`co64`, `stsc`, `stts`, `ctts`, `stss`.
#[allow(
    clippy::many_single_char_names,
    clippy::similar_names,
    clippy::too_many_lines
)]
fn sample_table(buf: &[u8], stbl: (usize, usize), b: &mut Build) -> Result<()> {
    let Some(stsz) = find(buf, stbl, b"stsz") else {
        return Ok(());
    };
    let at = stsz.body.0;
    let fixed = be32(buf, at + 4);
    let count = be32(buf, at + 8) as usize;
    if count == 0 {
        return Ok(());
    }
    if count > 50_000_000 {
        return Err(Error::Invalid("too many samples".into()));
    }
    let sizes: Vec<u32> = (0..count)
        .map(|i| {
            if fixed > 0 {
                fixed
            } else {
                be32(buf, at + 12 + i * 4)
            }
        })
        .collect();
    let chunks: Vec<u64> = if let Some(stco) = find(buf, stbl, b"stco") {
        let n = be32(buf, stco.body.0 + 4) as usize;
        (0..n)
            .map(|i| u64::from(be32(buf, stco.body.0 + 8 + i * 4)))
            .collect()
    } else if let Some(co64) = find(buf, stbl, b"co64") {
        let n = be32(buf, co64.body.0 + 4) as usize;
        (0..n).map(|i| be64(buf, co64.body.0 + 8 + i * 8)).collect()
    } else {
        Vec::new()
    };
    let stsc: Vec<(u32, u32)> = find(buf, stbl, b"stsc")
        .map(|s| {
            let n = be32(buf, s.body.0 + 4) as usize;
            (0..n)
                .map(|i| {
                    let e = s.body.0 + 8 + i * 12;
                    (be32(buf, e), be32(buf, e + 4))
                })
                .collect()
        })
        .unwrap_or_default();
    // Offsets: walk chunks, each holding the samples `stsc` says.
    let mut offsets = Vec::with_capacity(count);
    let mut s = 0usize;
    for (ci, chunk_at) in chunks.iter().enumerate() {
        let chunk_no = u32::try_from(ci + 1).unwrap_or(u32::MAX);
        let per = stsc
            .iter()
            .rev()
            .find(|(first, _)| *first <= chunk_no)
            .map_or(0, |(_, n)| *n);
        let mut p = *chunk_at;
        for _ in 0..per {
            if s >= count {
                break;
            }
            offsets.push(p);
            p += u64::from(sizes[s]);
            s += 1;
        }
    }
    if offsets.len() < count {
        return Err(Error::Invalid("the sample table is cut short".into()));
    }
    let mut durs = Vec::with_capacity(count);
    if let Some(stts) = find(buf, stbl, b"stts") {
        let n = be32(buf, stts.body.0 + 4) as usize;
        for i in 0..n {
            let e = stts.body.0 + 8 + i * 8;
            let (c, d) = (be32(buf, e) as usize, be32(buf, e + 4));
            durs.extend(std::iter::repeat_n(d, c.min(count - durs.len())));
            if durs.len() >= count {
                break;
            }
        }
    }
    let last = durs.last().copied().unwrap_or(1);
    durs.resize(count, last);
    let mut cto = Vec::new();
    if let Some(ctts) = find(buf, stbl, b"ctts") {
        let v1 = buf[ctts.body.0] == 1;
        let n = be32(buf, ctts.body.0 + 4) as usize;
        for i in 0..n {
            let e = ctts.body.0 + 8 + i * 8;
            let c = be32(buf, e) as usize;
            let raw = be32(buf, e + 4);
            let o = if v1 {
                i64::from(i32::from_be_bytes(raw.to_be_bytes()))
            } else {
                i64::from(raw)
            };
            cto.extend(std::iter::repeat_n(o, c.min(count - cto.len())));
            if cto.len() >= count {
                break;
            }
        }
    }
    cto.resize(count, 0);
    let keys: Option<Vec<u32>> = find(buf, stbl, b"stss").map(|s| {
        let n = be32(buf, s.body.0 + 4) as usize;
        (0..n)
            .map(|i| be32(buf, s.body.0 + 8 + i * 4).saturating_sub(1))
            .filter(|k| (*k as usize) < count)
            .collect()
    });
    let mut dt = 0u64;
    for d in &durs {
        b.raw_dts.push(dt);
        dt += u64::from(*d);
    }
    b.next_dt = dt;
    b.raw_dur = durs;
    b.raw_cto = cto;
    b.t.size = sizes;
    b.t.offset = offsets;
    b.t.keys = keys.unwrap_or_else(|| (0..u32::try_from(count).unwrap_or(0)).collect());
    Ok(())
}

/// Adds one fragment's samples. `moof_at` is the fragment's offset in the file.
#[allow(clippy::too_many_lines)]
fn read_moof(buf: &[u8], moof_at: u64, builds: &mut [Build]) {
    // Without a base offset or default-base-is-moof, a traf's data follows the previous one's.
    let mut prev_end = moof_at;
    for traf in children(buf, 8, buf.len())
        .into_iter()
        .filter(|f| &f.kind == b"traf")
    {
        let Some(tfhd) = find(buf, traf.body, b"tfhd") else {
            continue;
        };
        let flags = be32(buf, tfhd.body.0) & 0x00FF_FFFF;
        let id = be32(buf, tfhd.body.0 + 4);
        let Some(b) = builds.iter_mut().find(|b| b.t.id == id) else {
            continue;
        };
        let mut p = tfhd.body.0 + 8;
        let mut base = if flags & 0x02_0000 != 0 {
            moof_at
        } else {
            prev_end
        };
        if flags & 0x01 != 0 {
            base = be64(buf, p);
            p += 8;
        }
        if flags & 0x02 != 0 {
            p += 4;
        }
        let def_dur = if flags & 0x08 != 0 {
            let v = be32(buf, p);
            p += 4;
            v
        } else {
            b.trex_dur
        };
        let def_size = if flags & 0x10 != 0 {
            let v = be32(buf, p);
            p += 4;
            v
        } else {
            b.trex_size
        };
        let def_flags = if flags & 0x20 != 0 {
            be32(buf, p)
        } else {
            b.trex_flags
        };
        if let Some(tfdt) = find(buf, traf.body, b"tfdt") {
            let at = tfdt.body.0;
            b.next_dt = if buf[at] == 1 {
                be64(buf, at + 4)
            } else {
                u64::from(be32(buf, at + 4))
            };
        }
        let mut data = base;
        for trun in children(buf, traf.body.0, traf.body.1)
            .into_iter()
            .filter(|f| &f.kind == b"trun")
        {
            let at = trun.body.0;
            let v1 = buf[at] == 1;
            let tf = be32(buf, at) & 0x00FF_FFFF;
            let count = be32(buf, at + 4) as usize;
            let mut q = at + 8;
            if tf & 0x01 != 0 {
                let off = i64::from(i32::from_be_bytes(be32(buf, q).to_be_bytes()));
                data = u64::try_from(i64::try_from(base).unwrap_or(0) + off).unwrap_or(0);
                q += 4;
            }
            let first_flags = if tf & 0x04 != 0 {
                let v = be32(buf, q);
                q += 4;
                Some(v)
            } else {
                None
            };
            for i in 0..count {
                if q > trun.body.1 {
                    break;
                }
                let mut take = |on: bool, def: u32| {
                    if on {
                        let v = be32(buf, q);
                        q += 4;
                        v
                    } else {
                        def
                    }
                };
                let dur = take(tf & 0x100 != 0, def_dur);
                let size = take(tf & 0x200 != 0, def_size);
                let sflags = take(tf & 0x400 != 0, def_flags);
                let sflags = if i == 0 {
                    first_flags.unwrap_or(sflags)
                } else {
                    sflags
                };
                let cto = if tf & 0x800 != 0 {
                    let raw = be32(buf, q);
                    q += 4;
                    if v1 {
                        i64::from(i32::from_be_bytes(raw.to_be_bytes()))
                    } else {
                        i64::from(raw)
                    }
                } else {
                    0
                };
                let n = u32::try_from(b.t.offset.len()).unwrap_or(u32::MAX);
                let key = b.t.kind == Some(IndexKind::Audio) || sflags & 0x0001_0000 == 0;
                if key {
                    b.t.keys.push(n);
                }
                b.t.offset.push(data);
                b.t.size.push(size);
                b.raw_dts.push(b.next_dt);
                b.raw_cto.push(cto);
                b.raw_dur.push(dur);
                b.next_dt += u64::from(dur);
                data += u64::from(size);
            }
        }
        prev_end = data;
    }
}
