//! Unpack an app (`.apk .xapk .apks .aab .ipa .zip` and OBBs inside them) into
//! `raw/extracted/`. Zip entries are checked (`enclosed_name`): nothing lands outside the folder.
//! Inner packages (the APKs of an XAPK, OBB expansion files) are unpacked into the same tree.
//! Files that aren't zips (`.pck`, `.pak`, `.exe`) are read where they are.

use std::io::Read as _;
use std::path::{Path, PathBuf};

/// Most bytes one app may unpack to, and most entries.
const MAX_BYTES: u64 = 24 * 1024 * 1024 * 1024;
const MAX_ENTRIES: usize = 400_000;
/// How deep packages nest (XAPK → APK → nothing).
const MAX_DEPTH: u32 = 2;

#[derive(Debug, Clone, Default)]
pub struct Unpacked {
    /// Where the files are (`raw/extracted/`, or `in/` for a file that isn't a zip).
    pub root: PathBuf,
    pub files: u64,
    pub bytes: u64,
    /// Inner packages unpacked (`base.apk`, `main.obb`).
    pub inner: Vec<String>,
}

fn is_zip(path: &Path) -> bool {
    let mut head = [0u8; 4];
    std::fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut head))
        .is_ok()
        && &head == b"PK\x03\x04"
}

/// Whether an entry is a package to unpack in place.
fn is_inner_package(name: &str) -> bool {
    let e = super::ext(name);
    matches!(e.as_str(), "apk" | "obb" | "apks" | "aab" | "xapk")
}

/// Unpacks `input` into `dest`. A non-zip input stays where it is (`root` = its folder).
pub fn unpack(input: &Path, dest: &Path) -> Result<Unpacked, String> {
    if !is_zip(input) {
        return Ok(Unpacked {
            root: input.parent().unwrap_or(input).to_path_buf(),
            files: 1,
            bytes: std::fs::metadata(input).map_or(0, |m| m.len()),
            inner: Vec::new(),
        });
    }
    if dest.is_dir() {
        std::fs::remove_dir_all(dest).map_err(|e| format!("{}: {e}", dest.display()))?;
    }
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let mut out = Unpacked {
        root: dest.to_path_buf(),
        ..Unpacked::default()
    };
    extract(input, dest, 0, &mut out)?;
    Ok(out)
}

fn extract(zip_path: &Path, dest: &Path, depth: u32, out: &mut Unpacked) -> Result<(), String> {
    let file = std::fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("not a readable zip: {e}"))?;
    let mut inner = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let Some(rel) = entry.enclosed_name() else {
            // `../` or absolute paths: never written.
            continue;
        };
        if entry.encrypted() {
            continue;
        }
        out.files += 1;
        out.bytes += entry.size();
        if out.files > MAX_ENTRIES as u64 || out.bytes > MAX_BYTES {
            return Err(format!(
                "too big to unpack ({} files, {} bytes)",
                out.files, out.bytes
            ));
        }
        let target = dest.join(&rel);
        if let Some(dir) = target.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let mut w = std::fs::File::create(&target).map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut w).map_err(|e| format!("{}: {e}", rel.display()))?;
        let name = rel.to_string_lossy().replace('\\', "/");
        if depth < MAX_DEPTH && is_inner_package(&name) && is_zip(&target) {
            inner.push((name, target));
        }
    }
    drop(archive);
    for (name, path) in inner {
        // An APK of an XAPK, an OBB: its files join the same tree (assets/, lib/, …).
        extract(&path, dest, depth + 1, out)?;
        let _ = std::fs::remove_file(&path);
        out.inner.push(name);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    fn zip_of(path: &Path, files: &[(&str, &[u8])]) {
        let f = std::fs::File::create(path).unwrap();
        let mut z = zip::ZipWriter::new(f);
        for (name, bytes) in files {
            z.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            z.write_all(bytes).unwrap();
        }
        z.finish().unwrap();
    }

    #[test]
    fn an_xapk_unpacks_its_apks_into_one_tree() {
        let dir = tempfile::tempdir().unwrap();
        let apk = dir.path().join("base.apk");
        zip_of(
            &apk,
            &[("assets/data.json", b"[]"), ("lib/libunity.so", b"x")],
        );
        let xapk = dir.path().join("game.xapk");
        let apk_bytes = std::fs::read(&apk).unwrap();
        zip_of(
            &xapk,
            &[
                ("manifest.json", b"{}"),
                ("base.apk", &apk_bytes),
                ("../evil.txt", b"no"),
            ],
        );
        let dest = dir.path().join("out");
        let u = unpack(&xapk, &dest).unwrap();
        assert!(dest.join("assets/data.json").is_file());
        assert!(dest.join("lib/libunity.so").is_file());
        assert!(!dest.join("base.apk").exists());
        assert!(!dir.path().join("evil.txt").exists());
        assert_eq!(u.inner, ["base.apk"]);
    }
}
