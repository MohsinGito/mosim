//! Plain (not fragmented) MP4 writer for exports, with the `moov` box first ("fast start"), as
//! stores and video sites ask for.
//!
//! Encoded samples arrive while the editor renders, so their bytes go straight into a spool file
//! beside the output and only the sample table stays in memory (a few bytes per sample). Once the
//! last sample is in, [`Mp4Writer::finish`] writes `ftyp` + `moov` (now that every offset is
//! known) and copies the spool after them as the `mdat`. No edit lists.

use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use crate::boxes::{Body, full, group, plain};
use crate::chunk::Chunk;
use crate::fmp4::{TrackConfig, TrackKind, sample_entry};
use crate::{Error, Result};

/// `mvhd` time units per second.
const MOVIE_SCALE: u32 = 1000;

#[derive(Debug, Clone, Copy)]
struct Sample {
    /// Presentation time, µs from the start.
    pts: i64,
    /// µs; 0 = not said.
    dur: u32,
    size: u32,
    key: bool,
    /// Byte offset in the spool.
    off: u64,
}

struct Track {
    cfg: TrackConfig,
    scale: u32,
    /// Decode order (the order they arrived).
    samples: Vec<Sample>,
}

impl Track {
    /// µs → track units, to the nearest.
    fn units(&self, us: i64) -> i64 {
        let x = i128::from(us) * i128::from(self.scale);
        i64::try_from((x + x.signum() * 500_000) / 1_000_000).unwrap_or(i64::MAX)
    }
}

/// Writes one export. Chunks go in through [`push`](Self::push) per track in decode order (tracks
/// may interleave in any way); [`finish`](Self::finish) writes the file.
pub struct Mp4Writer {
    spool: BufWriter<File>,
    spool_path: PathBuf,
    spooled: u64,
    tracks: Vec<Track>,
    /// Spool runs: (track, first sample, count), in spool order. One run = one MP4 chunk.
    runs: Vec<(usize, usize, usize)>,
}

impl Mp4Writer {
    /// Starts an export whose sample bytes wait in `spool` (created, deleted by `finish`).
    pub fn create(spool: &Path, tracks: &[TrackConfig]) -> Result<Self> {
        if tracks.is_empty() || tracks.len() > 8 {
            return Err(Error::Invalid("an export needs 1 to 8 tracks".into()));
        }
        for t in tracks {
            t.check()?;
        }
        let file = File::create(spool)?;
        Ok(Self {
            spool: BufWriter::with_capacity(1 << 20, file),
            spool_path: spool.to_path_buf(),
            spooled: 0,
            tracks: tracks
                .iter()
                .map(|cfg| Track {
                    scale: cfg.scale(),
                    cfg: cfg.clone(),
                    samples: Vec::new(),
                })
                .collect(),
            runs: Vec::new(),
        })
    }

    /// Adds one encoded chunk (`ts` = presentation time in µs from the export's start). Chunks
    /// on an unknown track, before 0, or video before the first key frame are skipped.
    pub fn push(&mut self, chunk: &Chunk) -> Result<()> {
        let i = usize::from(chunk.track);
        let Some(track) = self.tracks.get_mut(i) else {
            return Ok(());
        };
        let video = track.cfg.kind == TrackKind::Video;
        if chunk.ts < 0 || (video && track.samples.is_empty() && !chunk.key) {
            return Ok(());
        }
        let size = u32::try_from(chunk.data.len())
            .map_err(|_| Error::Invalid("a sample is over 4 GB".into()))?;
        self.spool.write_all(&chunk.data)?;
        track.samples.push(Sample {
            pts: chunk.ts,
            dur: chunk.dur,
            size,
            key: chunk.key || !video,
            off: self.spooled,
        });
        self.spooled += u64::from(size);
        let n = track.samples.len() - 1;
        match self.runs.last_mut() {
            Some((t, _, count)) if *t == i => *count += 1,
            _ => self.runs.push((i, n, 1)),
        }
        Ok(())
    }

    /// Media bytes so far.
    #[must_use]
    pub fn bytes(&self) -> u64 {
        self.spooled
    }

    /// Writes the whole file to `out` and deletes the spool. Answers the length in µs.
    pub fn finish<W: Write>(mut self, out: W) -> Result<i64> {
        self.spool.flush()?;
        let result = self.write(out);
        drop(self.spool);
        let _ = std::fs::remove_file(&self.spool_path);
        result
    }

    fn write<W: Write>(&self, out: W) -> Result<i64> {
        if self.tracks.iter().all(|t| t.samples.is_empty()) {
            return Err(Error::Invalid("nothing was exported".into()));
        }
        let tables: Vec<Table> = self.tracks.iter().map(Table::of).collect();
        let len_us = tables.iter().map(|t| t.end_us).max().unwrap_or(0);
        let ftyp = ftyp(self.tracks.iter().any(|t| t.cfg.kind == TrackKind::Video));
        // 64-bit offsets only when the file needs them.
        let wide = self.spooled + (64 << 20) > u64::from(u32::MAX);
        let big_mdat = self.spooled + 8 > u64::from(u32::MAX);
        let mdat_head: u64 = if big_mdat { 16 } else { 8 };
        // The moov's size doesn't depend on the offsets in it, so build it once to measure.
        let probe = self.moov(&tables, len_us, 0, wide);
        let base = ftyp.len() as u64 + probe.len() as u64 + mdat_head;
        let moov = self.moov(&tables, len_us, base, wide);
        debug_assert_eq!(moov.len(), probe.len());

        let mut out = BufWriter::with_capacity(1 << 20, out);
        out.write_all(&ftyp)?;
        out.write_all(&moov)?;
        if big_mdat {
            out.write_all(&1u32.to_be_bytes())?;
            out.write_all(b"mdat")?;
            out.write_all(&(self.spooled + 16).to_be_bytes())?;
        } else {
            let size = u32::try_from(self.spooled + 8).unwrap_or(u32::MAX);
            out.write_all(&size.to_be_bytes())?;
            out.write_all(b"mdat")?;
        }
        let mut spool = BufReader::with_capacity(1 << 20, File::open(&self.spool_path)?);
        let copied = std::io::copy(&mut (&mut spool).take(self.spooled), &mut out)?;
        if copied != self.spooled {
            return Err(Error::Invalid("the export's media went missing".into()));
        }
        out.flush()?;
        Ok(len_us)
    }

    fn moov(&self, tables: &[Table], len_us: i64, base: u64, wide: bool) -> Vec<u8> {
        let movie = u32::try_from(len_us * i64::from(MOVIE_SCALE) / 1_000_000).unwrap_or(u32::MAX);
        let mut mvhd = Body::default();
        mvhd.u32(0)
            .u32(0)
            .u32(MOVIE_SCALE)
            .u32(movie)
            .u32(0x0001_0000)
            .u16(0x0100)
            .zeros(10);
        mvhd.matrix().zeros(24);
        mvhd.u32(u32::try_from(self.tracks.len() + 1).unwrap_or(2));
        let mut boxes = vec![full(b"mvhd", 0, 0, &mvhd.0)];
        for (i, (t, table)) in self.tracks.iter().zip(tables).enumerate() {
            if t.samples.is_empty() {
                continue;
            }
            // This track's chunks: the spool runs that belong to it.
            let chunks: Vec<(u64, usize)> = self
                .runs
                .iter()
                .filter(|r| r.0 == i)
                .map(|&(_, first, count)| (base + t.samples[first].off, count))
                .collect();
            let id = u32::try_from(i + 1).unwrap_or(1);
            boxes.push(trak(id, t, table, &chunks, movie, wide));
        }
        group(b"moov", &boxes)
    }
}

/// A track's sample timing in its own units.
struct Table {
    /// Decode-time deltas (`stts`), one per sample.
    deltas: Vec<u32>,
    /// Presentation minus decode time (`ctts`), when frames are reordered.
    offsets: Option<Vec<i32>>,
    /// Length in track units.
    units: u64,
    end_us: i64,
}

impl Table {
    fn of(t: &Track) -> Self {
        let n = t.samples.len();
        if n == 0 {
            return Self {
                deltas: Vec::new(),
                offsets: None,
                units: 0,
                end_us: 0,
            };
        }
        let pts: Vec<i64> = t.samples.iter().map(|s| t.units(s.pts)).collect();
        // Decode times are the presentation times in order: the same when nothing is reordered.
        let mut dts = pts.clone();
        dts.sort_unstable();
        let reordered = dts != pts;
        let last = t.samples[n - 1];
        let last_dur = if last.dur > 0 {
            t.units(i64::from(last.dur))
        } else if n > 1 {
            dts[n - 1] - dts[n - 2]
        } else {
            1
        }
        .max(1);
        let mut deltas = Vec::with_capacity(n);
        for i in 0..n {
            let d = if i + 1 < n {
                dts[i + 1] - dts[i]
            } else {
                last_dur
            };
            deltas.push(u32::try_from(d.max(0)).unwrap_or(u32::MAX));
        }
        let offsets = reordered.then(|| {
            pts.iter()
                .zip(&dts)
                .map(|(p, d)| i32::try_from(p - d).unwrap_or(0))
                .collect()
        });
        let start = dts[0].min(0);
        let units = u64::try_from(dts[n - 1] + last_dur - start).unwrap_or(0);
        let end_us = i64::try_from(u128::from(units) * 1_000_000 / u128::from(t.scale.max(1)))
            .unwrap_or(i64::MAX);
        Self {
            deltas,
            offsets,
            units,
            end_us,
        }
    }
}

fn ftyp(video: bool) -> Vec<u8> {
    let mut b = Body::default();
    b.bytes(b"isom")
        .u32(0x200)
        .bytes(b"isom")
        .bytes(b"iso2")
        .bytes(b"mp41");
    if video {
        b.bytes(b"avc1");
    }
    plain(b"ftyp", &b.0)
}

/// Run-length pairs of equal values: `(count, value)`.
fn runs<T: Copy + PartialEq>(values: &[T]) -> Vec<(u32, T)> {
    let mut out: Vec<(u32, T)> = Vec::new();
    for &v in values {
        match out.last_mut() {
            Some((n, last)) if *last == v => *n += 1,
            _ => out.push((1, v)),
        }
    }
    out
}

#[allow(clippy::too_many_lines)]
fn trak(
    id: u32,
    t: &Track,
    table: &Table,
    chunks: &[(u64, usize)],
    movie: u32,
    wide: bool,
) -> Vec<u8> {
    let video = t.cfg.kind == TrackKind::Video;
    let mut tkhd = Body::default();
    tkhd.u32(0)
        .u32(0)
        .u32(id)
        .u32(0)
        .u32(movie)
        .zeros(8)
        .u16(0)
        .u16(0);
    tkhd.u16(if video { 0 } else { 0x0100 }).u16(0).matrix();
    tkhd.u32(t.cfg.width << 16).u32(t.cfg.height << 16);
    let tkhd = full(b"tkhd", 0, 7, &tkhd.0);

    let mut mdhd = Body::default();
    mdhd.u32(0)
        .u32(0)
        .u32(t.scale)
        .u32(u32::try_from(table.units).unwrap_or(u32::MAX))
        .u16(0x55C4)
        .u16(0);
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

    let mut stbl = vec![full(
        b"stsd",
        0,
        0,
        &[1u32.to_be_bytes().to_vec(), sample_entry(&t.cfg)].concat(),
    )];
    let deltas = runs(&table.deltas);
    let mut stts = Body::default();
    stts.u32(u32::try_from(deltas.len()).unwrap_or(0));
    for (n, d) in deltas {
        stts.u32(n).u32(d);
    }
    stbl.push(full(b"stts", 0, 0, &stts.0));
    if let Some(offsets) = &table.offsets {
        let offs = runs(offsets);
        let mut ctts = Body::default();
        ctts.u32(u32::try_from(offs.len()).unwrap_or(0));
        for (n, o) in offs {
            ctts.u32(n).u32(u32::from_be_bytes(o.to_be_bytes()));
        }
        // Version 1: offsets may be below zero.
        stbl.push(full(b"ctts", 1, 0, &ctts.0));
    }
    if video && t.samples.iter().any(|s| !s.key) {
        let keys: Vec<u32> = t
            .samples
            .iter()
            .enumerate()
            .filter(|(_, s)| s.key)
            .map(|(i, _)| u32::try_from(i + 1).unwrap_or(u32::MAX))
            .collect();
        let mut sync = Body::default();
        sync.u32(u32::try_from(keys.len()).unwrap_or(0));
        for k in keys {
            sync.u32(k);
        }
        stbl.push(full(b"stss", 0, 0, &sync.0));
    }
    // Samples per chunk: one entry each time the count changes.
    let mut stsc = Body::default();
    let mut entries: Vec<(u32, u32)> = Vec::new();
    for (i, &(_, count)) in chunks.iter().enumerate() {
        let count = u32::try_from(count).unwrap_or(u32::MAX);
        if entries.last().is_none_or(|e| e.1 != count) {
            entries.push((u32::try_from(i + 1).unwrap_or(u32::MAX), count));
        }
    }
    stsc.u32(u32::try_from(entries.len()).unwrap_or(0));
    for (first, count) in entries {
        stsc.u32(first).u32(count).u32(1);
    }
    stbl.push(full(b"stsc", 0, 0, &stsc.0));
    let mut sizes = Body::default();
    sizes
        .u32(0)
        .u32(u32::try_from(t.samples.len()).unwrap_or(u32::MAX));
    for s in &t.samples {
        sizes.u32(s.size);
    }
    stbl.push(full(b"stsz", 0, 0, &sizes.0));
    let mut co = Body::default();
    co.u32(u32::try_from(chunks.len()).unwrap_or(u32::MAX));
    for &(off, _) in chunks {
        if wide {
            co.u64(off);
        } else {
            co.u32(u32::try_from(off).unwrap_or(u32::MAX));
        }
    }
    stbl.push(full(if wide { b"co64" } else { b"stco" }, 0, 0, &co.0));

    let minf = group(b"minf", &[media_header, dinf, group(b"stbl", &stbl)]);
    let mdia = group(b"mdia", &[mdhd, hdlr, minf]);
    group(b"trak", &[tkhd, mdia])
}
