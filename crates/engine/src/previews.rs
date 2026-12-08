//! Small previews of project pictures, for tiles that show many of them small (the art helpers'
//! pictures in the agent dock). A big agent-drawn picture shown in a 40 px tile still costs its
//! whole download and decode; its preview is a few KB. Saved under
//! `.mosim/local/cache/previews/<path>.webp`, remade when the picture is newer, and removed when the
//! picture goes (as it goes, and in a sweep when the project opens).

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use mosim_project::{Project, fsutil};

use crate::error::{Error, Result};
use crate::rig::png::{self, Bitmap};
use crate::sheets::resize;

/// The longest side of a preview, in pixels (a 48 px tile on a 2x screen, with room).
pub const SIZE: u32 = 128;

/// Pictures this small are shown as they are.
const SMALL_FILE: u64 = 48 * 1024;

/// WebP quality of a preview.
const QUALITY: f32 = 82.0;

#[must_use]
pub fn dir(project: &Project) -> PathBuf {
    project.local_dir().join("cache").join("previews")
}

/// Where the preview of the project-relative picture `rel` is kept.
fn preview_path(project: &Project, rel: &str) -> PathBuf {
    dir(project).join(format!("{rel}.webp"))
}

fn modified(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// The longest side of a mockup page's picture: sharp on a board zoomed out, still a few dozen KB.
pub const PAGE_SIZE: u32 = 720;

/// One page is drawn at a time: a board opening with many mockups doesn't start a browser for each.
static DRAWING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The preview of the picture `rel` (at `source`), made now when missing or older than the
/// picture. `None` when the picture is shown as it is: small already, or not a PNG or WebP. A
/// mockup page (`.html` on a board) gets a picture of the page as it first shows.
pub fn ensure(project: &Project, rel: &str, source: &Path) -> Result<Option<PathBuf>> {
    let ext = Path::new(rel)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    if ext.as_deref() == Some("html") {
        return page(project, rel, source).map(Some);
    }
    if !matches!(ext.as_deref(), Some("png" | "webp")) {
        return Ok(None);
    }
    let meta = std::fs::metadata(source).map_err(|e| mosim_project::Error::io(source, e))?;
    if meta.len() <= SMALL_FILE {
        return Ok(None);
    }
    let out = preview_path(project, rel);
    if let (Some(made), Ok(changed)) = (modified(&out), meta.modified())
        && made >= changed
    {
        return Ok(Some(out));
    }
    let bytes = std::fs::read(source).map_err(|e| mosim_project::Error::io(source, e))?;
    let img = if ext.as_deref() == Some("png") {
        png::decode(&bytes)?
    } else {
        decode_webp(&bytes)?
    };
    let longest = img.width.max(img.height);
    if longest <= SIZE {
        return Ok(None);
    }
    // Integer rounding: side * SIZE / longest, at least 1 px; never more than SIZE, so it fits.
    let fit = |side: u32| ((side * SIZE + longest / 2) / longest).max(1);
    let (w, h) = (fit(img.width), fit(img.height));
    let small = resize(&img, w, h);
    let encoded = webp::Encoder::from_rgba(&small.data, small.width, small.height).encode(QUALITY);
    fsutil::write_atomic(&out, &encoded)?;
    Ok(Some(out))
}

/// A picture of the mockup page `rel` at the size its board gives it, made once per change.
fn page(project: &Project, rel: &str, source: &Path) -> Result<PathBuf> {
    let out = preview_path(project, rel);
    let fresh = || {
        let changed = modified(source)?;
        modified(&out).filter(|made| *made >= changed)
    };
    if fresh().is_some() {
        return Ok(out);
    }
    let _one = DRAWING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    // Made while this one waited.
    if fresh().is_some() {
        return Ok(out);
    }
    let size = crate::board::page_size(source);
    let shot = out.with_extension("png");
    if let Some(parent) = shot.parent() {
        std::fs::create_dir_all(parent).map_err(|e| mosim_project::Error::io(parent, e))?;
    }
    crate::show::draw_file(source, size, &shot)?;
    let bytes = std::fs::read(&shot).map_err(|e| mosim_project::Error::io(&shot, e))?;
    let _ = std::fs::remove_file(&shot);
    let img = png::decode(&bytes)?;
    let longest = img.width.max(img.height).max(1);
    let small = if longest > PAGE_SIZE {
        let fit = |side: u32| ((side * PAGE_SIZE + longest / 2) / longest).max(1);
        resize(&img, fit(img.width), fit(img.height))
    } else {
        img
    };
    let encoded = webp::Encoder::from_rgba(&small.data, small.width, small.height).encode(QUALITY);
    fsutil::write_atomic(&out, &encoded)?;
    Ok(out)
}

fn decode_webp(bytes: &[u8]) -> Result<Bitmap> {
    let img = webp::Decoder::new(bytes)
        .decode()
        .ok_or_else(|| Error::Invalid("not a readable WebP".into()))?;
    let (width, height) = (img.width(), img.height());
    let data = if img.is_alpha() {
        img.to_vec()
    } else {
        img.chunks_exact(3)
            .flat_map(|p| [p[0], p[1], p[2], 255])
            .collect()
    };
    Ok(Bitmap {
        width,
        height,
        data,
    })
}

/// Removes the previews of a picture or folder that was deleted (`rel` is project-relative).
pub fn forget(project: &Project, rel: &str) {
    if rel.is_empty() || rel.starts_with(".mosim/local") {
        return;
    }
    let file = preview_path(project, rel);
    if file.is_file() {
        let _ = std::fs::remove_file(&file);
    }
    let folder = dir(project).join(rel);
    if folder.is_dir() {
        let _ = std::fs::remove_dir_all(&folder);
    }
}

/// Removes every preview whose picture is gone (deleted while Mosim was closed), and the folders
/// left empty; the number removed.
#[must_use]
pub fn sweep(project: &Project) -> usize {
    let root = dir(project);
    if !root.is_dir() {
        return 0;
    }
    let mut removed = 0;
    sweep_dir(project, &root, &root, &mut removed);
    removed
}

/// Sweeps one folder; whether it was left empty (and removed).
fn sweep_dir(project: &Project, root: &Path, folder: &Path, removed: &mut usize) -> bool {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return false;
    };
    let mut left = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if !sweep_dir(project, root, &path, removed) {
                left += 1;
            }
            continue;
        }
        let source = fsutil::relative_slash(root, &path)
            .and_then(|rel| rel.strip_suffix(".webp").map(|r| project.root().join(r)));
        // Half-written temp files are left to their write.
        let temp = path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with(".mosim-tmp"));
        if !temp && source.is_none_or(|s| !s.is_file()) {
            if std::fs::remove_file(&path).is_ok() {
                *removed += 1;
            }
            continue;
        }
        left += 1;
    }
    if left == 0 && folder != root {
        return std::fs::remove_dir(folder).is_ok();
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> (tempfile::TempDir, Project) {
        let tmp = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(tmp.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        (tmp, project)
    }

    /// A noisy picture, so it doesn't compress under the small-file size.
    fn big_png(path: &Path) {
        let (w, h) = (400, 300);
        let mut img = Bitmap::blank(w, h);
        let mut seed = 7u32;
        for b in &mut img.data {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            *b = seed.to_be_bytes()[1];
        }
        png::write(path, &img).unwrap();
    }

    #[test]
    fn makes_a_small_preview_and_forgets_it() {
        let (_tmp, project) = project();
        let source = project.root().join("art/gem.png");
        std::fs::create_dir_all(source.parent().unwrap()).unwrap();
        big_png(&source);
        let out = ensure(&project, "art/gem.png", &source).unwrap().unwrap();
        assert!(out.ends_with("previews/art/gem.png.webp"));
        let img = decode_webp(&std::fs::read(&out).unwrap()).unwrap();
        assert_eq!((img.width, img.height), (128, 96));
        assert!(std::fs::metadata(&out).unwrap().len() < std::fs::metadata(&source).unwrap().len());

        std::fs::remove_file(&source).unwrap();
        forget(&project, "art/gem.png");
        assert!(!out.exists());
    }

    #[test]
    fn small_and_other_pictures_show_as_they_are() {
        let (_tmp, project) = project();
        let tiny = project.root().join("a.png");
        png::write(&tiny, &Bitmap::blank(16, 16)).unwrap();
        assert!(ensure(&project, "a.png", &tiny).unwrap().is_none());
        let svg = project.root().join("b.svg");
        std::fs::write(&svg, "<svg/>").unwrap();
        assert!(ensure(&project, "b.svg", &svg).unwrap().is_none());
    }

    #[test]
    fn sweep_removes_previews_of_deleted_pictures() {
        let (_tmp, project) = project();
        let keep = project.root().join("art/keep.png");
        let gone = project.root().join("art/old/gone.png");
        std::fs::create_dir_all(gone.parent().unwrap()).unwrap();
        big_png(&keep);
        big_png(&gone);
        let kept = ensure(&project, "art/keep.png", &keep).unwrap().unwrap();
        let swept = ensure(&project, "art/old/gone.png", &gone)
            .unwrap()
            .unwrap();
        std::fs::remove_dir_all(gone.parent().unwrap()).unwrap();
        assert_eq!(sweep(&project), 1);
        assert!(kept.exists());
        assert!(!swept.exists());
        assert!(!dir(&project).join("art/old").exists());
    }
}
