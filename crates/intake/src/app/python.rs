//! The Python decoders (`crates/intake/research/`): `UnityPy` has no equal, so Unity steps stay in
//! Python. They run in a managed venv (`~/.mosim/research-venv`, made by `mosim doctor --install`)
//! with `-I`, from a scripts folder of their own (never the source folder), with paths as
//! arguments. The scripts ship inside the binary and are written out on first use.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

/// The venv's interpreter, making the venv first when there is none.
pub fn ensure_venv() -> Result<PathBuf, String> {
    if python().is_none() {
        let sys = system_python().ok_or("Python 3 isn't installed (https://python.org)")?;
        super::run_tool(
            Command::new(sys).arg("-m").arg("venv").arg(venv_dir()),
            Duration::from_secs(300),
        )?;
    }
    python().ok_or_else(|| "the venv has no python".to_owned())
}

/// `(file name, contents)` of every script Mosim runs or offers agents.
pub const SCRIPTS: &[(&str, &str)] = &[
    (
        "unity_scan.py",
        include_str!("../../research/unity_scan.py"),
    ),
    (
        "luban_decode.py",
        include_str!("../../research/study/luban_decode.py"),
    ),
    ("lang.py", include_str!("../../research/study/lang.py")),
    (
        "mono_read.py",
        include_str!("../../research/study/mono_read.py"),
    ),
    (
        "anim_extract.py",
        include_str!("../../research/study/anim_extract.py"),
    ),
    (
        "vfx_extract.py",
        include_str!("../../research/study/vfx_extract.py"),
    ),
    (
        "audio_index.py",
        include_str!("../../research/study/audio_index.py"),
    ),
    (
        "spine38_json.py",
        include_str!("../../research/study/spine38_json.py"),
    ),
    (
        "unity2d_spine.py",
        include_str!("../../research/study/unity2d_spine.py"),
    ),
];

/// `~/.mosim/`.
pub(crate) fn home() -> PathBuf {
    std::env::var_os("MOSIM_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".mosim")))
        .or_else(|| std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join(".mosim")))
        .unwrap_or_else(|| PathBuf::from(".mosim"))
}

/// The research venv.
#[must_use]
pub fn venv_dir() -> PathBuf {
    home().join("research-venv")
}

/// The venv's interpreter (`MOSIM_RESEARCH_PYTHON` overrides it), if it exists.
#[must_use]
pub fn python() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("MOSIM_RESEARCH_PYTHON") {
        return Some(PathBuf::from(p));
    }
    let dir = venv_dir();
    [dir.join("bin/python"), dir.join("Scripts/python.exe")]
        .into_iter()
        .find(|p| p.is_file())
}

/// A plain Python 3 to make the venv with.
#[must_use]
pub fn system_python() -> Option<PathBuf> {
    ["python3", "python"]
        .iter()
        .find_map(|b| which::which(b).ok())
}

/// Whether the venv's Python can import a module.
#[must_use]
pub fn has_module(module: &str) -> bool {
    let Some(py) = python() else { return false };
    Command::new(py)
        .args(["-I", "-c", &format!("import {module}")])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// Writes the scripts out (once per version of them) and returns their folder.
pub fn scripts_dir() -> std::io::Result<PathBuf> {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for (name, body) in SCRIPTS {
        name.hash(&mut h);
        body.hash(&mut h);
    }
    let dir = home().join("research").join(format!("{:016x}", h.finish()));
    if !dir.join(".complete").is_file() {
        std::fs::create_dir_all(&dir)?;
        for (name, body) in SCRIPTS {
            std::fs::write(dir.join(name), body)?;
        }
        std::fs::write(dir.join(".complete"), b"")?;
    }
    Ok(dir)
}

/// Runs a research script with the venv's Python in isolated mode.
pub fn run(script: &str, args: &[&Path], timeout: Duration) -> Result<String, String> {
    let py = python().ok_or_else(|| {
        "The research Python isn't set up. Run `mosim doctor --install` (makes ~/.mosim/research-venv with UnityPy).".to_owned()
    })?;
    let dir = scripts_dir().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(py);
    cmd.arg("-I")
        .arg(dir.join(script))
        .args(args)
        .current_dir(&dir);
    super::run_tool(&mut cmd, timeout)
}

/// Makes the venv and installs what the decoders need (`mosim doctor --install`).
pub fn install() -> Result<String, String> {
    let dir = venv_dir();
    let py = ensure_venv()?;
    super::run_tool(
        Command::new(py).args([
            "-I",
            "-m",
            "pip",
            "install",
            "--upgrade",
            "UnityPy",
            "xxhash",
        ]),
        Duration::from_secs(900),
    )?;
    Ok(format!("{} ready with UnityPy", dir.display()))
}
