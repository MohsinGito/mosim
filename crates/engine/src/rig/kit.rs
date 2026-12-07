//! The rig kit (doc 27): the image tools that turn one painting into a rig an agent can animate.
//! Cut along the art's own lines, ask the art agent for parts drawn whole and put them back, stack the
//! pieces in the order the painting shows, build joints, weighted meshes and wave moves, film a
//! move at 1:1 and review it in close-ups that follow each part. The image work is Python (`numpy`,
//! `scipy`, `OpenCV`, `scikit-image`) run in the research venv; the files are built into the core and
//! written to a private temp folder on first use. Everything they make lives in the character's
//! `rig/` folder; `build` hands the Spine rig to the player's converter (`anim_tool::import_rig`).

use std::path::{Path, PathBuf};
use std::process::Command;

use mosim_project::Project;

use crate::error::{Error, Result};

const FILES: &[(&str, &str)] = &[
    ("kit.py", include_str!("kit/kit.py")),
    ("common.py", include_str!("kit/common.py")),
    ("regions.py", include_str!("kit/regions.py")),
    ("cut.py", include_str!("kit/cut.py")),
    ("spikes.py", include_str!("kit/spikes.py")),
    ("ask.py", include_str!("kit/ask.py")),
    ("fit.py", include_str!("kit/fit.py")),
    ("compose.py", include_str!("kit/compose.py")),
    ("build.py", include_str!("kit/build.py")),
    ("audit.py", include_str!("kit/audit.py")),
    ("inventory.py", include_str!("kit/inventory.py")),
    ("compare.py", include_str!("kit/compare.py")),
];

/// The Python packages the kit needs in the research venv.
pub const PACKAGES: &[&str] = &[
    "numpy",
    "scipy",
    "pillow",
    "scikit-image",
    "opencv-python-headless",
];

/// The kit's commands, as `mosim rig <command>` runs them.
pub const COMMANDS: &[&str] = &[
    "regions",
    "cut",
    "spikes",
    "ask",
    "fit",
    "compose",
    "build",
    "audit",
    "inventory",
    "compare",
];

fn fnv1a(parts: &[(&str, &str)]) -> u64 {
    parts
        .iter()
        .flat_map(|(n, s)| n.bytes().chain(s.bytes()))
        .fold(0xcbf2_9ce4_8422_2325, |h, b| {
            (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
        })
}

/// Writes the kit once per version and returns its folder.
fn kit_dir() -> Result<PathBuf> {
    let dir = std::env::temp_dir().join(format!("mosim-rigkit-{:016x}", fnv1a(FILES)));
    if FILES
        .iter()
        .all(|(n, s)| std::fs::read_to_string(dir.join(n)).is_ok_and(|t| t == *s))
    {
        return Ok(dir);
    }
    let tmp = dir.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::create_dir_all(&tmp).map_err(|e| mosim_project::Error::io(&tmp, e))?;
    for (n, s) in FILES {
        std::fs::write(tmp.join(n), s).map_err(|e| mosim_project::Error::io(tmp.join(n), e))?;
    }
    if std::fs::rename(&tmp, &dir).is_err() {
        // another run wrote it first
        let _ = std::fs::remove_dir_all(&tmp);
    }
    Ok(dir)
}

/// The character folder, checked.
pub fn character_dir(project: &Project, id: &str) -> Result<PathBuf> {
    if !mosim_project::content::is_valid_id(id) {
        return Err(Error::Invalid(format!(
            "{id:?} is not a valid character id"
        )));
    }
    let dir = project.meta_dir().join("characters").join(id);
    if !dir.is_dir() {
        return Err(Error::NotFound(format!(
            "character {id} (no .mosim/characters/{id}/; `mosim anim new {id}` makes one)"
        )));
    }
    Ok(dir)
}

fn install_hint() -> String {
    format!(
        "the rig kit needs the research venv (`mosim doctor --install`) with its image packages: \
         ~/.mosim/research-venv/bin/pip install {}",
        PACKAGES.join(" ")
    )
}

/// Runs one kit command in `dir` (a character folder, or any folder for `inventory`) and returns
/// what it printed.
pub fn run(dir: &Path, command: &str, args: &[String]) -> Result<String> {
    if !COMMANDS.contains(&command) {
        return Err(Error::Invalid(format!(
            "no rig command {command:?} (one of {})",
            COMMANDS.join(", ")
        )));
    }
    let python = crate::video::venv_python().ok_or_else(|| Error::NotFound(install_hint()))?;
    let kit = kit_dir()?;
    let out = Command::new(&python)
        .arg("-I")
        .arg(kit.join("kit.py"))
        .arg(command)
        .args(args)
        .current_dir(dir)
        .output()
        .map_err(|e| Error::Invalid(format!("python: {e}")))?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let why = err
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("failed")
            .to_owned();
        return Err(Error::Invalid(match out.status.code() {
            Some(3) => install_hint(),
            Some(2) => why,
            _ => format!("rig {command}: {why}\n{}", err.trim_end()),
        }));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_kit_compiles_when_python_is_here() {
        let Ok(python) = which::which("python3") else {
            return;
        };
        let dir = kit_dir().unwrap();
        let out = Command::new(python)
            .arg("-m")
            .arg("py_compile")
            .args(FILES.iter().map(|(n, _)| dir.join(n)))
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
}
