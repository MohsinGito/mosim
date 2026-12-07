//! Step stamps (doc 15, "Tools, not tokens"): `raw/.steps/<step>.json` records the input
//! fingerprint and tool version a step last ran with. A step whose stamp still matches is
//! skipped, so a re-scan only redoes what changed and hand curation in `overrides.json` survives.

use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

use mosim_project::fsutil;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Stamp {
    pub step: String,
    pub version: String,
    pub inputs: u64,
    pub ok: bool,
    #[serde(default)]
    pub detail: String,
    pub at: f64,
}

fn path(raw: &Path, step: &str) -> PathBuf {
    raw.join(".steps")
        .join(format!("{}.json", step.replace(['/', ' '], "-")))
}

/// A fingerprint of some files and folders: names, sizes and modification times (not contents:
/// inputs run to gigabytes). Folders are walked.
#[must_use]
pub fn fingerprint(inputs: &[PathBuf]) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for input in inputs {
        let mut files: Vec<PathBuf> = if input.is_dir() {
            walk(input)
        } else {
            vec![input.clone()]
        };
        files.sort();
        for f in files {
            f.hash(&mut h);
            if let Ok(meta) = std::fs::metadata(&f) {
                meta.len().hash(&mut h);
                if let Ok(t) = meta.modified()
                    && let Ok(d) = t.duration_since(std::time::UNIX_EPOCH)
                {
                    d.as_secs().hash(&mut h);
                }
            }
        }
    }
    h.finish()
}

/// Every file under a folder (no symlinks followed).
#[must_use]
pub fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else {
            continue;
        };
        for e in entries.flatten() {
            let Ok(kind) = e.file_type() else { continue };
            if kind.is_dir() {
                if e.file_name() != ".steps" {
                    stack.push(e.path());
                }
            } else if kind.is_file() {
                out.push(e.path());
            }
        }
    }
    out
}

/// The stamp of a step when it still matches these inputs and version.
#[must_use]
pub fn current(raw: &Path, step: &str, version: &str, inputs: u64) -> Option<Stamp> {
    let stamp: Stamp = fsutil::read_json(&path(raw, step)).ok()?;
    (stamp.version == version && stamp.inputs == inputs && stamp.ok).then_some(stamp)
}

pub fn write(raw: &Path, stamp: &Stamp) {
    let _ = fsutil::write_json(&path(raw, &stamp.step), stamp);
}

/// Runs `f` unless a matching stamp says it already ran; stamps the result either way.
/// Returns `(ok, detail, skipped)`.
pub fn run(
    raw: &Path,
    step: &str,
    version: &str,
    inputs: &[PathBuf],
    f: impl FnOnce() -> std::result::Result<String, String>,
) -> (bool, String, bool) {
    let print = fingerprint(inputs);
    if let Some(s) = current(raw, step, version, print) {
        return (true, s.detail, true);
    }
    let (ok, detail) = match f() {
        Ok(d) => (true, d),
        Err(e) => (false, e),
    };
    write(
        raw,
        &Stamp {
            step: step.to_owned(),
            version: version.to_owned(),
            inputs: print,
            ok,
            detail: detail.clone(),
            at: mosim_engine::sessions::now(),
        },
    );
    (ok, detail, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stamped_step_is_skipped_until_its_input_changes() {
        let dir = tempfile::tempdir().unwrap();
        let raw = dir.path().join("raw");
        let input = dir.path().join("in.txt");
        std::fs::write(&input, "a").unwrap();
        let mut runs = 0;
        let mut go = || {
            run(&raw, "decode", "1", std::slice::from_ref(&input), || {
                runs += 1;
                Ok("3 tables".to_owned())
            })
        };
        assert_eq!(go(), (true, "3 tables".to_owned(), false));
        assert_eq!(go(), (true, "3 tables".to_owned(), true));
        std::fs::write(&input, "abc").unwrap();
        assert!(!go().2);
        assert_eq!(runs, 2);
    }
}
