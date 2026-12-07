//! Build on a Mac (doc 16, Remote and CI builds): iOS and macOS builds need Xcode, so a
//! Windows or Linux computer sends them to a Mac on the network running `mosim daemon` (with
//! `MOSIM_HOST=0.0.0.0` and a token), paired once by its URL and token. Hosts are per machine
//! (`~/.mosim/build-hosts.json`); tokens are secrets (`build-host-<id>`).
//!
//! A remote build packs the project's files (what git tracks plus new files it doesn't ignore),
//! uploads them (`POST /remote/project`), starts the build there over `/rpc`, follows its log,
//! and downloads the artifact (`GET /remote/artifact/…`). The record and report are the Mac's.
//! Devices and logs stay on the Mac: Run there.

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Digest as _;
use ts_rs::TS;

use crate::builder::Step;
use crate::doctor::{FixAction, ReadyRow, ReadyStatus};
use crate::run::BuildRecord;
use crate::target::{PlatformId, Profile, Target};
use crate::{Error, Result, toolchain};

/// A computer that builds for this one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BuildHost {
    /// `studio-mac`.
    pub id: String,
    pub name: String,
    /// `http://192.168.1.20:7420`.
    pub url: String,
    /// What it builds for this computer (`ios`, `macos`).
    pub platforms: Vec<PlatformId>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct HostsFile {
    #[serde(default)]
    hosts: Vec<BuildHost>,
}

fn hosts_path() -> PathBuf {
    toolchain::home().join("build-hosts.json")
}

/// Every build host on this machine.
#[must_use]
pub fn hosts() -> Vec<BuildHost> {
    fsutil::read_json::<HostsFile>(&hosts_path())
        .map(|f| f.hosts)
        .unwrap_or_default()
}

/// Adds or replaces a host.
pub fn save_host(host: BuildHost) -> Result<Vec<BuildHost>> {
    if !crate::target::is_valid_id(&host.id) {
        return Err(Error::Invalid(format!(
            "host id {:?} must be lowercase letters, digits, '.' or '-'",
            host.id
        )));
    }
    let url = host.url.trim().trim_end_matches('/');
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(Error::Invalid(
            "the host's URL is like http://192.168.1.20:7420".into(),
        ));
    }
    let mut all = hosts();
    all.retain(|h| h.id != host.id);
    all.push(BuildHost {
        url: url.to_owned(),
        ..host
    });
    fsutil::write_json(&hosts_path(), &HostsFile { hosts: all.clone() })?;
    Ok(all)
}

/// The secret holding a host's token.
#[must_use]
pub fn token_secret(host: &str) -> String {
    format!("build-host-{host}")
}

/// Whether this computer builds `platform` itself (iOS and macOS apps need a Mac).
#[must_use]
pub fn builds_here(platform: PlatformId) -> bool {
    !matches!(platform, PlatformId::Ios | PlatformId::Macos) || cfg!(target_os = "macos")
}

/// The host that builds `platform` for this computer, when this one can't.
#[must_use]
pub fn host_for(platform: PlatformId) -> Option<BuildHost> {
    if builds_here(platform) {
        return None;
    }
    hosts()
        .into_iter()
        .find(|h| h.platforms.contains(&platform))
}

/// The Ready row for a platform this computer can't build.
#[must_use]
pub fn row(target: &Target) -> Option<ReadyRow> {
    if builds_here(target.platform) {
        return None;
    }
    let label = crate::platform::info(target.platform).label;
    Some(match host_for(target.platform) {
        Some(host) => ReadyRow::new(
            "build-host",
            "Builds on",
            ReadyStatus::Ok,
            format!(
                "{} ({}): devices and logs are on that Mac, Run there",
                host.name, host.url
            ),
        ),
        None => ReadyRow::new(
            "build-host",
            "Builds on",
            ReadyStatus::Error,
            format!(
                "{label} apps are built on a Mac: add a Mac on your network running Mosim, or build in CI"
            ),
        )
        .fix("Build on a Mac", FixAction::Host, target.platform.as_str()),
    })
}

/// What a remote build needs: the host and its token.
#[derive(Debug, Clone)]
pub struct Remote {
    pub host: BuildHost,
    pub token: String,
}

/// The folder a project lands in on the host: stable per project and computer.
#[must_use]
pub fn project_key(project: &Project) -> String {
    let digest = sha2::Sha256::digest(project.root().display().to_string().as_bytes());
    let hex = digest.iter().take(6).fold(String::new(), |mut s, b| {
        use std::fmt::Write as _;
        let _ = write!(s, "{b:02x}");
        s
    });
    format!("{}-{hex}", crate::platform::web::slug(&project.config.name))
}

/// One HTTP call to the host with `curl`; the token goes in a header read from stdin, so it
/// never shows in a process list or the log.
fn curl(remote: &Remote, args: &[&str], body: Option<&[u8]>) -> Result<Vec<u8>> {
    let mut cmd = Command::new("curl");
    cmd.args(["-sS", "--fail-with-body", "-H", "@-"]).args(args);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| Error::io("curl", e))?;
    {
        let mut stdin = child.stdin.take().expect("stdin is piped");
        let _ = writeln!(stdin, "Authorization: Bearer {}", remote.token);
        if body.is_some() {
            let _ = writeln!(stdin, "Content-Type: application/json");
        }
    }
    let out = child.wait_with_output().map_err(|e| Error::io("curl", e))?;
    if !out.status.success() {
        let why = String::from_utf8_lossy(&out.stderr).trim().to_owned();
        let body = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        return Err(Error::Invalid(format!(
            "{} didn't answer: {}",
            remote.host.name,
            if body.is_empty() { why } else { body }
        )));
    }
    Ok(out.stdout)
}

/// Calls an RPC method on the host.
fn rpc(remote: &Remote, method: &str, params: &Value) -> Result<Value> {
    let body = json!({ "method": method, "params": params }).to_string();
    let url = format!("{}/rpc", remote.host.url);
    let out = curl(
        remote,
        &[
            "-X",
            "POST",
            "--data-binary",
            &body,
            "--max-time",
            "120",
            &url,
        ],
        Some(body.as_bytes()),
    )?;
    let reply: Value = serde_json::from_slice(&out)
        .map_err(|e| Error::Invalid(format!("{} sent bad JSON: {e}", remote.host.name)))?;
    if let Some(err) = reply.get("err") {
        return Err(Error::Invalid(format!(
            "{}: {}",
            remote.host.name,
            err["message"].as_str().unwrap_or("failed")
        )));
    }
    Ok(reply.get("ok").cloned().unwrap_or(Value::Null))
}

/// The files a remote build needs: what git tracks plus new files it doesn't ignore (or every
/// file but `.mosim/local`, `node_modules` and `.git` when the project isn't a git repo).
fn pack_list(root: &Path) -> Vec<String> {
    let git = Command::new("git")
        .args(["ls-files", "-co", "--exclude-standard", "-z"])
        .current_dir(root)
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success());
    let mut files: Vec<String> = if let Some(out) = git {
        String::from_utf8_lossy(&out.stdout)
            .split('\0')
            .filter(|f| !f.is_empty())
            .map(str::to_owned)
            .collect()
    } else {
        mosim_project::fsutil::files_under(root, |n| matches!(n, ".git" | "node_modules" | "local"))
            .iter()
            .filter_map(|p| p.strip_prefix(root).ok())
            .map(|rel| rel.to_string_lossy().replace('\\', "/"))
            .collect()
    };
    files.retain(|f| !f.starts_with(".mosim/local/") && root.join(f).is_file());
    files.sort();
    files
}

/// The steps of a remote build; `slot` gets the host's finished record.
#[allow(clippy::too_many_lines)]
pub fn steps(
    project: &Project,
    target: &Target,
    profile: Profile,
    remote: &Remote,
    out: &Path,
    cancelled: Arc<std::sync::atomic::AtomicBool>,
    slot: Arc<Mutex<Option<(BuildRecord, PathBuf)>>>,
) -> Vec<Step> {
    let root = project.root().to_owned();
    let pack = out.join("project.tar.gz");
    let key = project_key(project);
    let remote_project = Arc::new(Mutex::new(String::new()));
    let mut steps = Vec::new();
    {
        let pack = pack.clone();
        steps.push(Step::func(
            "Pack",
            "pack the project's files (git-tracked and new)",
            move |line| {
                let files = pack_list(&root);
                let list = pack.with_extension("list");
                std::fs::write(&list, files.join("\n"))
                    .map_err(|e| Error::io(list.display().to_string(), e))?;
                let status = Command::new("tar")
                    .arg("-czf")
                    .arg(&pack)
                    .arg("-T")
                    .arg(&list)
                    .current_dir(&root)
                    .stderr(Stdio::piped())
                    .status()
                    .map_err(|e| Error::io("tar", e))?;
                let _ = std::fs::remove_file(&list);
                if !status.success() {
                    return Err(Error::Invalid("tar couldn't pack the project".into()));
                }
                let bytes = std::fs::metadata(&pack).map_or(0, |m| m.len());
                line(&format!(
                    "{} files, {}",
                    files.len(),
                    crate::format_bytes(bytes)
                ));
                Ok(())
            },
        ));
    }
    {
        let remote = remote.clone();
        let pack = pack.clone();
        let remote_project = Arc::clone(&remote_project);
        steps.push(Step::func(
            "Upload",
            format!(
                "send the project to {} ({})",
                remote.host.name, remote.host.url
            ),
            move |line| {
                let url = format!("{}/remote/project?key={key}", remote.host.url);
                let file = format!("@{}", pack.display());
                let out = curl(
                    &remote,
                    &[
                        "-X",
                        "POST",
                        "--data-binary",
                        &file,
                        "--max-time",
                        "1800",
                        &url,
                    ],
                    None,
                )?;
                let reply: Value = serde_json::from_slice(&out).map_err(|e| {
                    Error::Invalid(format!("{} sent bad JSON: {e}", remote.host.name))
                })?;
                let id = reply["project"].as_str().ok_or_else(|| {
                    Error::Invalid(format!("{} didn't open the project", remote.host.name))
                })?;
                id.clone_into(&mut remote_project.lock().expect("remote lock poisoned"));
                let _ = std::fs::remove_file(&pack);
                line(&format!("opened as {id} on {}", remote.host.name));
                Ok(())
            },
        ));
    }
    {
        let remote = remote.clone();
        let target_id = target.id.clone();
        let out = out.to_owned();
        steps.push(Step::func(
            "Remote build",
            format!("build {target_id} ({}) on {}", profile.as_str(), remote.host.name),
            move |line| {
                let project = remote_project.lock().expect("remote lock poisoned").clone();
                let started = rpc(
                    &remote,
                    "build.run",
                    &json!({ "project": project, "target": target_id, "profile": profile, "by": "remote" }),
                )?;
                let build = started["id"].as_str().unwrap_or_default().to_owned();
                let mut shown = 0usize;
                loop {
                    std::thread::sleep(Duration::from_secs(2));
                    if cancelled.load(std::sync::atomic::Ordering::SeqCst) {
                        let _ = rpc(&remote, "build.cancel", &json!({ "project": project }));
                        return Err(Error::Invalid("cancelled".into()));
                    }
                    let log = rpc(
                        &remote,
                        "build.log",
                        &json!({ "project": project, "target": target_id, "build": build }),
                    )?;
                    let lines = log["lines"].as_array().cloned().unwrap_or_default();
                    for l in lines.iter().skip(shown) {
                        line(l.as_str().unwrap_or(""));
                    }
                    shown = shown.max(lines.len());
                    if !log["running"].as_bool().unwrap_or(false) {
                        break;
                    }
                }
                let record: BuildRecord = serde_json::from_value(rpc(
                    &remote,
                    "build.get",
                    &json!({ "project": project, "target": target_id, "build": build }),
                )?)
                .map_err(|e| Error::Invalid(format!("bad build record: {e}")))?;
                let mut local = None;
                if let Some(artifact) = record.artifact.as_deref() {
                    let name = Path::new(artifact)
                        .file_name().map_or_else(|| "artifact".into(), |n| n.to_string_lossy().into_owned());
                    let dest = out.join(&name);
                    let url = format!(
                        "{}/remote/artifact/{project}/{target_id}/{build}",
                        remote.host.url
                    );
                    match curl(
                        &remote,
                        &["-o", &dest.display().to_string(), "--max-time", "1800", &url],
                        None,
                    ) {
                        Ok(_) => {
                            line(&format!("downloaded {name}"));
                            local = Some(dest);
                        }
                        Err(err) => line(&format!("warning: no artifact: {err}")),
                    }
                }
                let ok = record.status == crate::BuildStatus::Ok;
                let failed_step = record.step.clone();
                *slot.lock().expect("remote lock poisoned") =
                    Some((record, local.unwrap_or_default()));
                if ok || failed_step.as_deref() == Some("checks") {
                    Ok(())
                } else {
                    Err(Error::Invalid(format!(
                        "the build failed on the Mac in step \"{}\"",
                        failed_step.unwrap_or_default()
                    )))
                }
            },
        ));
    }
    steps
}

/// Unpacks a project sent by another computer into `dir` (on the host), replacing its files but
/// keeping `.mosim/local` (wrappers, caches) and `node_modules` so the next build is quick.
pub fn unpack(archive: &Path, dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dir).map_err(|e| Error::io(dir.display().to_string(), e))?;
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name == "node_modules" {
            continue;
        }
        let p = e.path();
        if name == ".mosim" {
            for inner in std::fs::read_dir(&p).into_iter().flatten().flatten() {
                if inner.file_name() != "local" {
                    remove(&inner.path());
                }
            }
            continue;
        }
        remove(&p);
    }
    let status = Command::new("tar")
        .arg("-xzf")
        .arg(archive)
        .arg("-C")
        .arg(dir)
        .status()
        .map_err(|e| Error::io("tar", e))?;
    if !status.success() {
        return Err(Error::Invalid("tar couldn't unpack the project".into()));
    }
    Ok(())
}

fn remove(p: &Path) {
    if p.is_dir() {
        let _ = std::fs::remove_dir_all(p);
    } else {
        let _ = std::fs::remove_file(p);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unpack_keeps_local_and_replaces_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src");
        std::fs::create_dir_all(src.join(".mosim")).unwrap();
        std::fs::write(src.join("game.js"), "new").unwrap();
        std::fs::write(src.join(".mosim/project.json"), "{}").unwrap();
        let archive = dir.path().join("p.tar.gz");
        let files = pack_list(&src);
        assert_eq!(files, vec![".mosim/project.json", "game.js"]);
        let list = dir.path().join("list");
        std::fs::write(&list, files.join("\n")).unwrap();
        assert!(
            Command::new("tar")
                .arg("-czf")
                .arg(&archive)
                .arg("-T")
                .arg(&list)
                .current_dir(&src)
                .status()
                .unwrap()
                .success()
        );
        let host = dir.path().join("host");
        std::fs::create_dir_all(host.join(".mosim/local/build")).unwrap();
        std::fs::write(host.join("old.js"), "gone").unwrap();
        unpack(&archive, &host).unwrap();
        assert!(host.join("game.js").is_file());
        assert!(!host.join("old.js").exists());
        assert!(host.join(".mosim/local/build").is_dir());
    }
}
