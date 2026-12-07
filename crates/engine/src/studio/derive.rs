//! Copies of a video the editor makes once with the machine's video chip and keeps in the media
//! cache next to the file's analysis: a small **proxy** (540p, a key frame every 0.5 s) for smooth
//! scrubbing of big clips, and a **reversed** copy for clips that play backwards. The editor
//! encodes; the chunks stream here and are muxed into a fast-start MP4.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use mosim_media::{Chunk, Mp4Writer};

use super::analysis::{cache_dir, cache_root};
use super::export::ExportTrack;
use crate::error::{Error, Result};

/// The copies there are.
pub const KINDS: [&str; 2] = ["proxy", "reverse"];

fn bad(msg: impl Into<String>) -> Error {
    Error::Invalid(msg.into())
}

/// Where a copy goes, if `key` and `kind` are well formed.
#[must_use]
pub fn derived_file(key: &str, kind: &str) -> Option<PathBuf> {
    KINDS
        .contains(&kind)
        .then(|| cache_dir(key).map(|d| d.join(format!("{kind}.mp4"))))
        .flatten()
}

type Open = HashMap<(String, String), Mp4Writer>;

fn open() -> &'static Mutex<Open> {
    static OPEN: OnceLock<Mutex<Open>> = OnceLock::new();
    OPEN.get_or_init(Default::default)
}

/// Starts (or restarts) making a copy with these encoder tracks.
pub fn start(key: &str, kind: &str, tracks: &[ExportTrack]) -> Result<()> {
    let file = derived_file(key, kind).ok_or_else(|| bad("not a media copy"))?;
    let dir = file.parent().unwrap_or(&cache_root()).to_path_buf();
    std::fs::create_dir_all(&dir).map_err(|e| bad(e.to_string()))?;
    let configs: Vec<_> = tracks.iter().map(ExportTrack::config).collect();
    let writer = Mp4Writer::create(&dir.join(format!("{kind}.spool")), &configs)
        .map_err(|e| bad(e.to_string()))?;
    open()
        .lock()
        .expect("derive lock")
        .insert((key.to_owned(), kind.to_owned()), writer);
    Ok(())
}

/// More encoded chunks: a batch of `u32` little-endian length + chunk frame, as exports send.
pub fn push(key: &str, kind: &str, body: &[u8]) -> Result<()> {
    let mut all = open().lock().expect("derive lock");
    let writer = all
        .get_mut(&(key.to_owned(), kind.to_owned()))
        .ok_or_else(|| bad("that copy wasn't started"))?;
    let mut at = 0;
    while at + 4 <= body.len() {
        let n = u32::from_le_bytes([body[at], body[at + 1], body[at + 2], body[at + 3]]) as usize;
        let end = at + 4 + n;
        if end > body.len() {
            return Err(bad("a chunk was cut off"));
        }
        let chunk = Chunk::parse(&body[at + 4..end]).map_err(|e| bad(e.to_string()))?;
        writer.push(&chunk).map_err(|e| bad(e.to_string()))?;
        at = end;
    }
    Ok(())
}

/// Writes the copy (atomically: it appears whole or not at all).
pub fn finish(key: &str, kind: &str) -> Result<()> {
    let file = derived_file(key, kind).ok_or_else(|| bad("not a media copy"))?;
    let writer = open()
        .lock()
        .expect("derive lock")
        .remove(&(key.to_owned(), kind.to_owned()))
        .ok_or_else(|| bad("that copy wasn't started"))?;
    let part = file.with_extension("mp4.part");
    let out = std::fs::File::create(&part).map_err(|e| bad(e.to_string()))?;
    writer
        .finish(std::io::BufWriter::new(out))
        .map_err(|e| bad(e.to_string()))?;
    std::fs::rename(&part, &file).map_err(|e| bad(e.to_string()))?;
    Ok(())
}

/// Drops a copy being made (the editor gave up).
pub fn cancel(key: &str, kind: &str) {
    open()
        .lock()
        .expect("derive lock")
        .remove(&(key.to_owned(), kind.to_owned()));
}

/// The sample index of a finished copy, if there is one.
pub fn index(key: &str, kind: &str) -> Result<Option<super::MediaIndexView>> {
    let Some(file) = derived_file(key, kind).filter(|f| f.is_file()) else {
        return Ok(None);
    };
    let f = std::fs::File::open(&file).map_err(|e| bad(e.to_string()))?;
    let ix = mosim_media::index(std::io::BufReader::new(f)).map_err(|e| bad(e.to_string()))?;
    let mut view = super::index_view(ix);
    view.cached = Some(format!("{key}/{kind}.mp4"));
    Ok(Some(view))
}
