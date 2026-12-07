//! Motion takes (doc 20, C5): a video of the move, made anywhere (a phone recording, a clip from
//! any tool), is imported as a take; a pose tracker turns it into keypoints; `anim_tool::track`
//! blocks a move from them. Video is a source only: no pixels from a take reach the game. Takes
//! live in `.mosim/characters/<id>/takes/<move>/`.

use std::path::{Path, PathBuf};
use std::process::Command;

use mosim_project::Project;
use serde_json::Value;

use crate::error::{Error, Result};

/// `.mosim/characters/<id>/takes/<move>/`.
#[must_use]
pub fn takes_dir(project: &Project, id: &str, name: &str) -> PathBuf {
    project
        .meta_dir()
        .join("characters")
        .join(id)
        .join("takes")
        .join(name)
}

fn next_take(dir: &Path, ext: &str) -> PathBuf {
    (1..10_000)
        .map(|n| dir.join(format!("take-{n}.{ext}")))
        .find(|p| !p.exists())
        .unwrap_or_else(|| dir.join(format!("take.{ext}")))
}

fn check_names(id: &str, name: &str) -> Result<()> {
    if !mosim_project::content::is_valid_id(id) {
        return Err(Error::Invalid(format!(
            "{id:?} is not a valid character id"
        )));
    }
    if !crate::anim::is_move_name(name) {
        return Err(Error::Invalid(format!("{name:?} is not a move name")));
    }
    Ok(())
}

/// Copies a video made anywhere (a web UI, a phone) in as the next take.
pub fn import(project: &Project, id: &str, name: &str, file: &Path) -> Result<PathBuf> {
    check_names(id, name)?;
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .filter(|e| ["mp4", "mov", "webm", "mkv"].contains(&e.as_str()))
        .ok_or_else(|| {
            Error::Invalid(format!("{}: not a video (mp4, mov, webm)", file.display()))
        })?;
    let dir = takes_dir(project, id, name);
    std::fs::create_dir_all(&dir).map_err(|e| mosim_project::Error::io(&dir, e))?;
    let path = next_take(&dir, &ext);
    std::fs::copy(file, &path).map_err(|e| mosim_project::Error::io(file, e))?;
    Ok(path)
}

const TRACK_PY: &str = include_str!("track.py");

/// The research venv's Python (`~/.mosim/research-venv`), shared with Intake.
#[must_use]
pub fn venv_python() -> Option<PathBuf> {
    let venv = dirs::home_dir()?.join(".mosim").join("research-venv");
    [
        venv.join("bin").join("python"),
        venv.join("Scripts").join("python.exe"),
    ]
    .into_iter()
    .find(|p| p.is_file())
}

/// Tracks a take into keypoints (`<video>.keypoints.json` beside it) and returns the summary.
pub fn keypoints(video: &Path, mode: &str) -> Result<(PathBuf, Value)> {
    let python = venv_python().ok_or_else(|| {
        Error::NotFound(
            "the research venv (~/.mosim/research-venv): run `mosim setup`, then \
             ~/.mosim/research-venv/bin/pip install rtmlib onnxruntime opencv-python-headless"
                .into(),
        )
    })?;
    let script = std::env::temp_dir().join("mosim-track.py");
    std::fs::write(&script, TRACK_PY).map_err(|e| mosim_project::Error::io(&script, e))?;
    let out = video.with_extension("keypoints.json");
    let run = Command::new(&python)
        .arg("-I")
        .arg(&script)
        .arg(video)
        .arg(&out)
        .arg(mode)
        .output()
        .map_err(|e| Error::Invalid(format!("python: {e}")))?;
    if !run.status.success() {
        let err = String::from_utf8_lossy(&run.stderr);
        let line = err
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("");
        return Err(Error::Invalid(format!(
            "pose tracking failed: {line}{}",
            if run.status.code() == Some(3) {
                " (into ~/.mosim/research-venv)"
            } else {
                ""
            }
        )));
    }
    let summary = serde_json::from_slice(&run.stdout).unwrap_or(Value::Null);
    Ok((out, summary))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_imported_take_is_saved_under_the_move() {
        let tmp = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(tmp.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        let clip = tmp.path().join("clip.MP4");
        std::fs::write(&clip, b"MP4DATA").unwrap();
        let first = import(&project, "hero", "smash", &clip).unwrap();
        let second = import(&project, "hero", "smash", &clip).unwrap();
        assert!(first.ends_with("characters/hero/takes/smash/take-1.mp4"));
        assert!(second.ends_with("characters/hero/takes/smash/take-2.mp4"));
        assert_eq!(std::fs::read(&first).unwrap(), b"MP4DATA");
        let not_video = tmp.path().join("notes.txt");
        std::fs::write(&not_video, b"x").unwrap();
        assert!(import(&project, "hero", "smash", &not_video).is_err());
        assert!(import(&project, "Hero!", "smash", &clip).is_err());
    }
}
