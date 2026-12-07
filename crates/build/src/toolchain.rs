//! Toolchains (doc 16): find what a platform needs, install it when Mosim can, and always show the
//! path. Detection order: `~/.mosim/toolchains.json` (a tool the user located, or one Mosim
//! installed) → the platform's own places (env vars, the usual folders) → `PATH`. Platforms say
//! which tools they need and how to install them ([`InstallPlan`]); this module runs the plans:
//! downloads with resume and checksums into `~/.mosim/toolchains/`, archives, and commands.

use std::collections::{BTreeMap, HashMap};
use std::io::{Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::target::PlatformId;
use crate::{Error, Result};

/// Detected tools are re-probed after this long (the Ready card refreshes often).
const CACHE_TTL: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ToolFound {
    /// The binary name: `node`, `bun`.
    pub id: String,
    pub found: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
}

static CACHE: Mutex<Option<HashMap<String, (Instant, ToolFound)>>> = Mutex::new(None);

/// Finds `bin` on `PATH` and asks it for `--version` (cached for 30 s).
#[must_use]
pub fn detect(bin: &str) -> ToolFound {
    {
        let cache = CACHE.lock().expect("toolchain cache poisoned");
        if let Some((at, found)) = cache.as_ref().and_then(|c| c.get(bin)) {
            if at.elapsed() < CACHE_TTL {
                return found.clone();
            }
        }
    }
    let found = probe(bin);
    CACHE
        .lock()
        .expect("toolchain cache poisoned")
        .get_or_insert_with(HashMap::new)
        .insert(bin.to_owned(), (Instant::now(), found.clone()));
    found
}

/// Forgets every detected tool (after an install, a locate or a repair).
pub fn clear_cache() {
    *CACHE.lock().expect("toolchain cache poisoned") = None;
    *PROBES.lock().expect("toolchain cache poisoned") = None;
}

fn probe(bin: &str) -> ToolFound {
    let Ok(path) = which::which(bin) else {
        return ToolFound {
            id: bin.to_owned(),
            found: false,
            version: None,
            path: None,
        };
    };
    ToolFound {
        id: bin.to_owned(),
        found: true,
        version: version_of(&path),
        path: Some(path.display().to_string()),
    }
}

fn version_of(path: &Path) -> Option<String> {
    let out = Command::new(path)
        .arg("--version")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    first_version(&String::from_utf8_lossy(&out.stdout))
}

/// The first version-looking token: `v22.11.0` → `22.11.0`, `openjdk 21.0.5 2024-10-15` → `21.0.5`.
#[must_use]
pub fn first_version(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        line.split(|c: char| c.is_whitespace() || c == '"')
            .map(|w| w.trim_start_matches('v'))
            .find(|w| w.starts_with(|c: char| c.is_ascii_digit()) && w.contains('.'))
            .map(|w| w.trim_end_matches([',', ';']).to_owned())
    })
}

/// The leading number of a version: `21.0.5` → 21, `1.8.0_392` → 1.
#[must_use]
pub fn major(version: &str) -> Option<u32> {
    version.split(['.', '_', '-', '+']).next()?.parse().ok()
}

/// Runs `f` at most every 30 s per key: platform probes that start processes (`java -version`).
pub fn cached<T>(key: &str, f: impl FnOnce() -> T) -> T
where
    T: Serialize + serde::de::DeserializeOwned,
{
    {
        let probes = PROBES.lock().expect("toolchain cache poisoned");
        if let Some((at, value)) = probes.as_ref().and_then(|c| c.get(key)) {
            if at.elapsed() < CACHE_TTL {
                if let Ok(v) = serde_json::from_value(value.clone()) {
                    return v;
                }
            }
        }
    }
    let value = f();
    if let Ok(json) = serde_json::to_value(&value) {
        PROBES
            .lock()
            .expect("toolchain cache poisoned")
            .get_or_insert_with(HashMap::new)
            .insert(key.to_owned(), (Instant::now(), json));
    }
    value
}

static PROBES: Mutex<Option<HashMap<String, (Instant, serde_json::Value)>>> = Mutex::new(None);

// ---------------------------------------------------------------------------------------------
// Where tools are

/// `~/.mosim` (or `MOSIM_DATA_DIR`, like the daemon).
#[must_use]
pub fn home() -> PathBuf {
    match std::env::var_os("MOSIM_DATA_DIR").filter(|v| !v.is_empty()) {
        Some(dir) => PathBuf::from(dir),
        None => dirs::home_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join(".mosim"),
    }
}

/// `~/.mosim/toolchains/`: managed installs shared by every project.
#[must_use]
pub fn managed_dir() -> PathBuf {
    home().join("toolchains")
}

/// Where a tool came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ToolSource {
    /// Mosim installed it into `~/.mosim/toolchains/`.
    Managed,
    /// Found where the OS or another app put it.
    System,
    /// A folder the user picked.
    User,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Located {
    pub path: PathBuf,
    pub source: ToolSource,
}

/// `~/.mosim/toolchains.json`: `{ "tools": { "<id>": { "path", "source" } } }`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct ToolchainsFile {
    #[serde(default)]
    tools: BTreeMap<String, Located>,
}

fn toolchains_file() -> PathBuf {
    home().join("toolchains.json")
}

fn read_file() -> ToolchainsFile {
    fsutil::read_json(&toolchains_file()).unwrap_or_default()
}

/// The path remembered for a tool, when it still exists.
#[must_use]
pub fn remembered(id: &str) -> Option<Located> {
    read_file().tools.remove(id).filter(|l| l.path.exists())
}

/// Remembers where a tool is (`None` forgets it, back to detection).
pub fn remember(id: &str, located: Option<Located>) -> Result<()> {
    let mut file = read_file();
    match located {
        Some(l) => file.tools.insert(id.to_owned(), l),
        None => file.tools.remove(id),
    };
    fsutil::write_json(&toolchains_file(), &file)?;
    clear_cache();
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// What the Toolchains page shows

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ToolState {
    Ok,
    Missing,
    /// Found, but outside the version range.
    Old,
    /// Found, but its licence isn't accepted yet.
    Licence,
}

/// How a missing tool gets onto the machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum InstallKind {
    /// Mosim installs it (Install button).
    Managed,
    /// The user installs it from a page Mosim opens (Xcode, Node).
    Manual,
}

/// One row of the Toolchains list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ToolStatus {
    /// `jdk`, `android-sdk`, `android-platform`, `scrcpy`…
    pub id: String,
    pub platform: PlatformId,
    pub label: String,
    pub state: ToolState,
    /// Builds don't need it (an emulator image, the mirror tool).
    pub optional: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<ToolSource>,
    /// The range it needs: `21 or newer`.
    pub needs: String,
    /// One line: what was found or what to do.
    pub detail: String,
    pub install: InstallKind,
    /// Download size, said before the user commits: `~190 MB`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub size: Option<String>,
    /// For manual installs: where to get it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub url: Option<String>,
    /// Other tools that must be there first (`jdk` before the SDK's tools).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub after: Vec<String>,
}

impl ToolStatus {
    #[must_use]
    pub fn ok(&self) -> bool {
        self.state == ToolState::Ok
    }
}

/// A licence the user must accept before Mosim installs what it covers. Shown in full, accepted
/// by a click, never silently.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Licence {
    pub id: String,
    pub platform: PlatformId,
    pub text: String,
}

// ---------------------------------------------------------------------------------------------
// Installing

/// A checksum to verify a download with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Checksum {
    Sha256(String),
    Sha1(String),
    None,
}

/// One step of an install.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallStep {
    /// Downloads `url` to `to` (resumes a `.part` left by an earlier try), then checks it.
    Download {
        url: String,
        checksum: Checksum,
        size: Option<u64>,
        to: PathBuf,
    },
    /// Unpacks a `.zip` or `.tar.gz` into `into` (replacing it). `strip` drops a single top
    /// folder; `under` puts the contents in a sub-folder of `into` instead.
    Extract {
        archive: PathBuf,
        into: PathBuf,
        strip: bool,
        under: Option<String>,
    },
    /// Runs a program; `stdin` is written to it (for prompts already agreed to, e.g. "no custom
    /// hardware profile").
    Run {
        label: String,
        program: PathBuf,
        args: Vec<String>,
        env: Vec<(String, String)>,
        stdin: Option<String>,
    },
    /// Records the tool in `toolchains.json` as managed.
    Remember { tool: String, path: PathBuf },
    /// Deletes a file or folder (a downloaded archive, a broken cache).
    Remove { path: PathBuf },
}

/// What installing one tool takes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallPlan {
    pub tool: String,
    pub label: String,
    pub steps: Vec<InstallStep>,
}

/// How an install reports progress: a line for the log, and bytes for the bar.
pub struct Progress<'a> {
    pub on_line: &'a mut dyn FnMut(&str),
    pub on_bytes: &'a mut dyn FnMut(u64, Option<u64>),
    pub on_pid: &'a mut dyn FnMut(Option<u32>),
    pub cancelled: &'a AtomicBool,
}

/// Runs an install plan (blocking).
pub fn install(plan: &InstallPlan, progress: &mut Progress<'_>) -> Result<()> {
    for step in &plan.steps {
        if progress.cancelled.load(Ordering::SeqCst) {
            return Err(Error::Invalid("cancelled".into()));
        }
        match step {
            InstallStep::Download {
                url,
                checksum,
                size,
                to,
            } => {
                (progress.on_line)(&format!("Downloading {url}"));
                download(url, to, checksum, *size, progress)?;
            }
            InstallStep::Extract {
                archive,
                into,
                strip,
                under,
            } => {
                (progress.on_line)(&format!("Unpacking into {}", into.display()));
                extract(archive, into, *strip, under.as_deref())?;
            }
            InstallStep::Run {
                label,
                program,
                args,
                env,
                stdin,
            } => {
                (progress.on_line)(&format!(
                    "{label}: {} {}",
                    program.display(),
                    args.join(" ")
                ));
                run_program(program, args, env, stdin.as_deref(), progress)?;
            }
            InstallStep::Remember { tool, path } => remember(
                tool,
                Some(Located {
                    path: path.clone(),
                    source: ToolSource::Managed,
                }),
            )?,
            InstallStep::Remove { path } => {
                if path.is_dir() {
                    let _ = std::fs::remove_dir_all(path);
                } else {
                    let _ = std::fs::remove_file(path);
                }
            }
        }
    }
    clear_cache();
    Ok(())
}

fn io(p: &Path, e: std::io::Error) -> Error {
    Error::io(p.display().to_string(), e)
}

/// Downloads with `curl` (on every desktop OS), resuming `<to>.part`, then verifies.
fn download(
    url: &str,
    to: &Path,
    checksum: &Checksum,
    size: Option<u64>,
    progress: &mut Progress<'_>,
) -> Result<()> {
    if to.is_file() && verify(to, checksum).is_ok() {
        return Ok(());
    }
    let part = to.with_extension(format!(
        "{}.part",
        to.extension().and_then(|e| e.to_str()).unwrap_or("")
    ));
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir).map_err(|e| io(dir, e))?;
    }
    let curl = which::which("curl").map_err(|_| {
        Error::Invalid("curl isn't installed: Mosim downloads tools with it".into())
    })?;
    let mut child = Command::new(curl)
        .args(["-L", "--fail", "--silent", "--show-error", "-C", "-", "-o"])
        .arg(&part)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| io(&part, e))?;
    (progress.on_pid)(Some(child.id()));
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| io(&part, e))? {
            break status;
        }
        let done = std::fs::metadata(&part).map_or(0, |m| m.len());
        (progress.on_bytes)(done, size);
        std::thread::sleep(Duration::from_millis(250));
    };
    (progress.on_pid)(None);
    if !status.success() {
        let mut err = String::new();
        if let Some(mut stderr) = child.stderr.take() {
            let _ = stderr.read_to_string(&mut err);
        }
        // A finished `.part` makes curl fail with "range not satisfiable": verify it anyway.
        if verify(&part, checksum).is_err() {
            if progress.cancelled.load(Ordering::SeqCst) {
                return Err(Error::Invalid("cancelled".into()));
            }
            return Err(Error::Invalid(format!(
                "download failed: {}",
                err.trim().lines().last().unwrap_or("curl failed")
            )));
        }
    }
    if let Err(e) = verify(&part, checksum) {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    std::fs::rename(&part, to).map_err(|e| io(to, e))?;
    if let Some(total) = size {
        (progress.on_bytes)(total, size);
    }
    Ok(())
}

/// Checks a file against its checksum.
pub fn verify(path: &Path, checksum: &Checksum) -> Result<()> {
    use sha1::Digest as _;
    let hex = |bytes: &[u8]| {
        use std::fmt::Write as _;
        bytes.iter().fold(String::new(), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        })
    };
    let expected = match checksum {
        Checksum::None => return Ok(()),
        Checksum::Sha256(h) | Checksum::Sha1(h) => h.to_ascii_lowercase(),
    };
    let mut file = std::fs::File::open(path).map_err(|e| io(path, e))?;
    let mut buf = vec![0u8; 1 << 16];
    let actual = match checksum {
        Checksum::Sha256(_) => {
            let mut h = sha2::Sha256::new();
            loop {
                let n = file.read(&mut buf).map_err(|e| io(path, e))?;
                if n == 0 {
                    break;
                }
                h.update(&buf[..n]);
            }
            hex(&h.finalize())
        }
        Checksum::Sha1(_) => {
            let mut h = sha1::Sha1::new();
            loop {
                let n = file.read(&mut buf).map_err(|e| io(path, e))?;
                if n == 0 {
                    break;
                }
                h.update(&buf[..n]);
            }
            hex(&h.finalize())
        }
        Checksum::None => unreachable!(),
    };
    if actual == expected {
        Ok(())
    } else {
        Err(Error::Invalid(format!(
            "{} failed its checksum (expected {expected}, got {actual}); Mosim deleted it, try again",
            path.file_name()
                .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
        )))
    }
}

/// Unpacks an archive into `into` (replaced), through a temporary folder so a failed unpack
/// leaves nothing half-done.
pub fn extract(archive: &Path, into: &Path, strip: bool, under: Option<&str>) -> Result<()> {
    let parent = into
        .parent()
        .ok_or_else(|| Error::Invalid(format!("{} has no parent", into.display())))?;
    std::fs::create_dir_all(parent).map_err(|e| io(parent, e))?;
    let tmp = parent.join(format!(
        ".unpack-{}",
        into.file_name()
            .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
    ));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| io(&tmp, e))?;
    let name = archive.to_string_lossy().to_ascii_lowercase();
    if std::path::Path::new(&name)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("zip"))
    {
        let file = std::fs::File::open(archive).map_err(|e| io(archive, e))?;
        let mut zip =
            zip::ZipArchive::new(file).map_err(|e| Error::Invalid(format!("zip: {e}")))?;
        zip.extract(&tmp)
            .map_err(|e| Error::Invalid(format!("unzip: {e}")))?;
    } else {
        let status = Command::new("tar")
            .arg("-xzf")
            .arg(archive)
            .arg("-C")
            .arg(&tmp)
            .status()
            .map_err(|e| io(archive, e))?;
        if !status.success() {
            return Err(Error::Invalid(format!(
                "could not unpack {}",
                archive.display()
            )));
        }
    }
    let mut root = tmp.clone();
    if strip {
        let children: Vec<PathBuf> = std::fs::read_dir(&tmp)
            .map_err(|e| io(&tmp, e))?
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                !p.file_name()
                    .is_some_and(|n| n.to_string_lossy().starts_with('.'))
            })
            .collect();
        if let [only] = children.as_slice() {
            if only.is_dir() {
                root.clone_from(only);
            }
        }
    }
    let dest = match under {
        Some(sub) => into.join(sub),
        None => into.to_owned(),
    };
    if dest.exists() {
        std::fs::remove_dir_all(&dest).map_err(|e| io(&dest, e))?;
    }
    if let Some(p) = dest.parent() {
        std::fs::create_dir_all(p).map_err(|e| io(p, e))?;
    }
    std::fs::rename(&root, &dest).map_err(|e| io(&dest, e))?;
    let _ = std::fs::remove_dir_all(&tmp);
    Ok(())
}

fn run_program(
    program: &Path,
    args: &[String],
    env: &[(String, String)],
    stdin: Option<&str>,
    progress: &mut Progress<'_>,
) -> Result<()> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in env {
        cmd.env(k, v);
    }
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    let mut child = cmd.spawn().map_err(|e| io(program, e))?;
    (progress.on_pid)(Some(child.id()));
    if let (Some(text), Some(mut pipe)) = (stdin, child.stdin.take()) {
        let _ = pipe.write_all(text.as_bytes());
    }
    let lines = crate::run::read_lines(&mut child);
    let mut last = Vec::new();
    for line in lines {
        // sdkmanager draws a progress bar with carriage returns: keep the last frame.
        let line = line.rsplit('\r').next().unwrap_or("").trim().to_owned();
        if line.is_empty() {
            continue;
        }
        (progress.on_line)(&line);
        last.push(line);
        if last.len() > 8 {
            last.remove(0);
        }
    }
    let status = child.wait().map_err(|e| io(program, e))?;
    (progress.on_pid)(None);
    if status.success() {
        Ok(())
    } else if progress.cancelled.load(Ordering::SeqCst) {
        Err(Error::Invalid("cancelled".into()))
    } else {
        Err(Error::Invalid(format!(
            "{} failed: {}",
            program
                .file_name()
                .map_or_else(String::new, |n| n.to_string_lossy().into_owned()),
            last.last().map_or("no output", String::as_str)
        )))
    }
}

/// `x86_64` or `arm64`, as download pages name them.
#[must_use]
pub fn arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x86_64"
    }
}

/// Node.js, which the wrappers' CLIs (Capacitor, Electron, Tauri) run on. Mosim can't install it.
#[must_use]
pub fn node_row(platform: PlatformId, needs: &str) -> ToolStatus {
    let mut node = ToolStatus {
        id: "node".into(),
        platform,
        label: "Node.js".into(),
        state: ToolState::Missing,
        optional: false,
        version: None,
        path: None,
        source: None,
        needs: needs.to_owned(),
        detail: "Install Node.js from nodejs.org (Mosim can't install it)".into(),
        install: InstallKind::Manual,
        size: None,
        url: Some("https://nodejs.org".into()),
        after: Vec::new(),
    };
    let found = detect("node");
    if found.found {
        node.state = ToolState::Ok;
        node.version = found.version;
        node.path = found.path;
        node.source = Some(ToolSource::System);
        node.detail = "found on PATH".into();
    }
    node
}

/// Rows of every available platform, for the Toolchains page.
#[must_use]
pub fn all_tools() -> Vec<ToolStatus> {
    crate::platform::all()
        .into_iter()
        .flat_map(|p| p.tools(None))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksums() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.txt");
        std::fs::write(&f, "abc").unwrap();
        verify(
            &f,
            &Checksum::Sha256(
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(),
            ),
        )
        .unwrap();
        verify(
            &f,
            &Checksum::Sha1("a9993e364706816aba3e25717850c26c9cd0d89d".into()),
        )
        .unwrap();
        assert!(verify(&f, &Checksum::Sha1("00".into())).is_err());
    }
}
