//! Desktop platforms (doc 16, B4): macOS, Windows and Linux, a web game in an Electron shell
//! (default: the same Chromium everywhere, Steam-friendly) or Tauri (small, the OS's webview).
//! The wrapper is generated into `.mosim/local/build/wrapper/<target>/`. Builds run on "this
//! computer" (a device); dev builds load the dev server with the live link. macOS apps are
//! signed (Developer ID, or Apple Development for this Mac) and notarized with `notarytool`.

pub mod electron;
pub mod macos;
pub mod tauri;

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use mosim_project::Project;
use serde_json::{Map, Value, json};

use super::{LogFollow, Package, PackageCtx, Platform, PlatformInfo, Reach, StoreInfo};
use crate::builder::Step;
use crate::checks::{BuildCheck, CheckLevel};
use crate::devices::{
    ActionCtx, ActionOutcome, Device, DeviceAction, DeviceKind, DeviceState, DeviceStats, LogLevel,
    LogLine, RunCtx,
};
use crate::doctor::{FixAction, ReadyRow, ReadyStatus};
use crate::report::{AssetGroup, BuildReport, FileSize};
use crate::target::{Budget, Identity, PlatformId, Profile, Target};
use crate::toolchain::{self, InstallKind, ToolSource, ToolState, ToolStatus};
use crate::{Error, Result, logs, now_ms};

/// One desktop platform; the three share everything but their names, formats and signing.
pub struct Desktop(pub PlatformId);

pub static MACOS: Desktop = Desktop(PlatformId::Macos);
pub static WINDOWS: Desktop = Desktop(PlatformId::Windows);
pub static LINUX: Desktop = Desktop(PlatformId::Linux);

/// The native shell around the web build.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shell {
    Electron,
    Tauri,
}

impl Shell {
    #[must_use]
    pub fn of(target: &Target) -> Self {
        if target.wrapper.as_deref() == Some("tauri") {
            Self::Tauri
        } else {
            Self::Electron
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Electron => "Electron",
            Self::Tauri => "Tauri",
        }
    }
}

/// The platform this computer is.
#[must_use]
pub fn host() -> PlatformId {
    if cfg!(target_os = "macos") {
        PlatformId::Macos
    } else if cfg!(windows) {
        PlatformId::Windows
    } else {
        PlatformId::Linux
    }
}

/// `.mosim/local/build/wrapper/<target>/`.
#[must_use]
pub fn wrapper_dir(project: &Project, target: &str) -> PathBuf {
    super::capacitor::dir(project, target)
}

/// The target's source icon (relative to `.mosim/build/`), when it exists.
#[must_use]
pub fn icon(project: &Project, target: &Target) -> Option<PathBuf> {
    target
        .identity
        .icon
        .as_deref()
        .map(|i| crate::target::build_dir(project).join(i))
        .filter(|p| p.is_file())
}

/// A plain 1024 px PNG (Mosim's dark surface colour) for a target with no icon yet: Tauri
/// won't build without one.
pub fn write_default_icon(path: &Path) -> Result<()> {
    use std::io::Write as _;
    const SIZE: u32 = 1024;
    let mut raw = Vec::with_capacity((SIZE * (SIZE * 4 + 1)) as usize);
    let row: Vec<u8> = std::iter::once(0) // no filter
        .chain([0x1d, 0x16, 0x11, 0xff].repeat(SIZE as usize))
        .collect();
    for _ in 0..SIZE {
        raw.extend_from_slice(&row);
    }
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    z.write_all(&raw)
        .map_err(|e| Error::io(path.display().to_string(), e))?;
    let data = z
        .finish()
        .map_err(|e| Error::io(path.display().to_string(), e))?;
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut chunk = |kind: &[u8], body: &[u8]| {
        png.extend_from_slice(&u32::try_from(body.len()).unwrap_or(0).to_be_bytes());
        let mut crc_input = kind.to_vec();
        crc_input.extend_from_slice(body);
        png.extend_from_slice(kind);
        png.extend_from_slice(body);
        png.extend_from_slice(&crc32(&crc_input).to_be_bytes());
    };
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&SIZE.to_be_bytes());
    ihdr.extend_from_slice(&SIZE.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA
    chunk(b"IHDR", &ihdr);
    chunk(b"IDAT", &data);
    chunk(b"IEND", &[]);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| Error::io(dir.display().to_string(), e))?;
    }
    std::fs::write(path, png).map_err(|e| Error::io(path.display().to_string(), e))
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffff_u32;
    for b in bytes {
        crc ^= u32::from(*b);
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                (crc >> 1) ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

/// What a build makes: `dir` (the unpacked app: Run uses it) or the platform's package.
fn format_of(platform: PlatformId, target: &Target, profile: Profile) -> &'static str {
    match (platform, target.setting_str(profile, "format")) {
        (_, Some("dir")) => "dir",
        (PlatformId::Macos | PlatformId::Windows, Some("zip")) => "zip",
        (PlatformId::Macos, _) => "dmg",
        (PlatformId::Windows, Some("portable")) => "portable",
        (PlatformId::Windows, Some("msi")) => "msi",
        (PlatformId::Windows, _) => "installer",
        (_, Some("deb")) => "deb",
        (_, Some("tar")) => "tar",
        _ => "appimage",
    }
}

/// `(this computer's name, its OS)`.
fn this_computer(platform: PlatformId) -> (&'static str, Option<String>) {
    match platform {
        PlatformId::Macos => (
            "This Mac",
            toolchain::cached("macos.version", || {
                Command::new("sw_vers")
                    .arg("-productVersion")
                    .stdin(Stdio::null())
                    .output()
                    .ok()
                    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
                    .filter(|v| !v.is_empty())
                    .map(|v| format!("macOS {v}"))
            }),
        ),
        PlatformId::Windows => ("This PC", Some("Windows".into())),
        _ => ("This computer", Some("Linux".into())),
    }
}

/// Moves a build output into the build's folder (it can be hundreds of MB: no copy).
fn take(from: &Path, to: &Path) -> Result<()> {
    if to.exists() {
        let _ = if to.is_dir() {
            std::fs::remove_dir_all(to)
        } else {
            std::fs::remove_file(to)
        };
    }
    std::fs::rename(from, to).map_err(|e| Error::io(to.display().to_string(), e))
}

fn dir_bytes(dir: &Path) -> u64 {
    if dir.is_file() {
        return std::fs::metadata(dir).map_or(0, |m| m.len());
    }
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| {
            let p = e.path();
            match std::fs::symlink_metadata(&p) {
                Ok(m) if m.is_dir() => dir_bytes(&p),
                Ok(m) if m.is_file() => m.len(),
                _ => 0,
            }
        })
        .sum()
}

// ---------------------------------------------------------------------------------------------
// Running on this computer

/// `<tmp>/mosim-desktop/<app>.{log,pid,path}`: the app's console, its process and where it is.
fn state_path(app: &str, ext: &str) -> PathBuf {
    std::env::temp_dir()
        .join("mosim-desktop")
        .join(format!("{app}.{ext}"))
}

fn app_key(target: &Target) -> String {
    target
        .identity
        .app_id
        .clone()
        .unwrap_or_else(|| super::web::slug(&target.identity.name))
}

/// The program inside a built app: `Name.app/Contents/MacOS/<exe>`, `<dir>/<exe>[.exe]`, or the
/// file itself.
fn executable(app: &Path, target: &Target) -> Option<PathBuf> {
    if app.is_file() {
        return Some(app.to_owned());
    }
    if app.extension().is_some_and(|e| e == "app") {
        return std::fs::read_dir(app.join("Contents/MacOS"))
            .ok()?
            .flatten()
            .map(|e| e.path())
            .find(|p| p.is_file());
    }
    let exe = super::web::slug(&target.identity.name);
    // Electron's and Tauri's names.
    [format!("{exe}.exe"), format!("{exe}.x86_64"), exe]
        .into_iter()
        .map(|n| app.join(n))
        .find(|p| p.is_file())
}

fn running(pid: u32) -> bool {
    #[cfg(unix)]
    {
        Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }
    #[cfg(not(unix))]
    {
        Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()))
    }
}

fn app_pid(target: &Target) -> Option<u32> {
    let pid: u32 = std::fs::read_to_string(state_path(&app_key(target), "pid"))
        .ok()?
        .trim()
        .parse()
        .ok()?;
    running(pid).then_some(pid)
}

fn stop(target: &Target) -> bool {
    let Some(pid) = app_pid(target) else {
        return false;
    };
    #[cfg(unix)]
    let _ = Command::new("kill")
        .args(["-TERM", &format!("-{pid}")])
        .stderr(Stdio::null())
        .status();
    #[cfg(not(unix))]
    let _ = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .status();
    let _ = std::fs::remove_file(state_path(&app_key(target), "pid"));
    true
}

/// Starts the installed app with its console written to a file (a fresh one per launch).
fn launch(target: &Target) -> Result<()> {
    let key = app_key(target);
    let app = std::fs::read_to_string(state_path(&key, "path"))
        .map(|p| PathBuf::from(p.trim()))
        .ok()
        .filter(|p| p.exists())
        .ok_or_else(|| Error::Invalid("nothing to launch yet: press Run".into()))?;
    let exe = executable(&app, target)
        .ok_or_else(|| Error::Invalid(format!("no program inside {}", app.display())))?;
    stop(target);
    let log = state_path(&key, "log");
    if let Some(dir) = log.parent() {
        std::fs::create_dir_all(dir).map_err(|e| Error::io(dir.display().to_string(), e))?;
    }
    let _ = std::fs::remove_file(&log);
    let out = std::fs::File::create(&log).map_err(|e| Error::io(log.display().to_string(), e))?;
    let err = out
        .try_clone()
        .map_err(|e| Error::io(log.display().to_string(), e))?;
    let mut cmd = Command::new(&exe);
    cmd.stdin(Stdio::null())
        .stdout(out)
        .stderr(err)
        .env_remove("MOSIM_TOKEN")
        .env_remove("ELECTRON_RUN_AS_NODE");
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    let child = cmd
        .spawn()
        .map_err(|e| Error::Invalid(format!("{}: {e}", exe.display())))?;
    std::fs::write(state_path(&key, "pid"), child.id().to_string())
        .map_err(|e| Error::io(key.clone(), e))?;
    Ok(())
}

/// `[warning] text (app://game/assets/x.js:12:1)`, from the wrapper's `main.js`.
fn parse_console(line: &str) -> Option<LogLine> {
    let text = line.trim_end();
    if text.trim().is_empty() {
        return None;
    }
    #[allow(clippy::cast_precision_loss)]
    let time = now_ms() as f64;
    let (level, msg, game) = match text
        .strip_prefix('[')
        .and_then(|r| r.split_once("] "))
        .filter(|(l, _)| matches!(*l, "debug" | "info" | "warning" | "error" | "log"))
    {
        Some((level, msg)) => (LogLevel::parse(level), msg.to_owned(), true),
        // Electron's and Chromium's own lines on stderr.
        None => (
            if text.contains("ERROR") || text.contains("error:") {
                LogLevel::Error
            } else {
                LogLevel::Info
            },
            text.to_owned(),
            false,
        ),
    };
    let mut level = level;
    if game && msg.contains("Uncaught") {
        level = LogLevel::Error;
    }
    Some(LogLine {
        seq: 0,
        time,
        level,
        source: if game { "game" } else { "app" }.into(),
        tag: None,
        frames: logs::parse_frames(&msg),
        text: msg,
    })
}

impl Platform for Desktop {
    fn id(&self) -> PlatformId {
        self.0
    }

    fn info(&self) -> PlatformInfo {
        let label = match self.0 {
            PlatformId::Macos => "macOS",
            PlatformId::Windows => "Windows",
            _ => "Linux",
        };
        let needs = if self.0 == PlatformId::Macos && host() != PlatformId::Macos {
            "A Mac: macOS apps are built and signed on macOS".to_owned()
        } else if self.0 == host() {
            "Node: Mosim makes an Electron shell (~100 MB download once)".to_owned()
        } else {
            format!("Node: an Electron shell, built here; test it on {label}")
        };
        let mut stores = vec![StoreInfo {
            id: String::new(),
            label: "Direct download".into(),
        }];
        stores.push(StoreInfo {
            id: "steam".into(),
            label: "Steam".into(),
        });
        if self.0 == PlatformId::Linux {
            stores.push(StoreInfo {
                id: "itch".into(),
                label: "itch.io".into(),
            });
        }
        PlatformInfo {
            id: self.0,
            label: label.into(),
            available: true,
            needs,
            stores,
        }
    }

    fn template(&self, project: &Project) -> Target {
        let mut settings = Map::new();
        settings.insert(
            "format".into(),
            json!(match self.0 {
                PlatformId::Macos => "dmg",
                PlatformId::Windows => "installer",
                _ => "appimage",
            }),
        );
        let mut profiles = Map::new();
        profiles.insert("dev".into(), json!({ "liveLink": true }));
        Target {
            id: self.0.as_str().into(),
            platform: self.0,
            builder: crate::builder::for_project(project)
                .map_or("web", |b| b.id())
                .to_owned(),
            wrapper: Some("electron".into()),
            store: None,
            identity: Identity {
                name: project.config.name.clone(),
                app_id: Some(format!(
                    "com.mosim.{}",
                    super::web::slug(&project.config.name).replace('-', "")
                )),
                version: super::web::package_version(project).unwrap_or_else(|| "0.1.0".into()),
                orientation: Some("landscape".into()),
                ..Identity::default()
            },
            settings,
            signing: Map::new(),
            profiles,
            budget: Budget::default(),
            agent_filled: Vec::new(),
            extra: Map::new(),
        }
    }

    fn apply_store(&self, target: &mut Target) {
        match target.store.as_deref() {
            // Steam ships a depot folder; its client installs it.
            Some("steam") => {
                target.settings.insert("format".into(), json!("dir"));
            }
            Some("itch") => {
                target.settings.insert("format".into(), json!("tar"));
            }
            _ => {}
        }
    }

    #[allow(clippy::too_many_lines)]
    fn doctor(&self, project: &Project, target: &Target) -> Vec<ReadyRow> {
        let mut rows = Vec::new();
        let shell = Shell::of(target);
        let id = format!("{}-toolchain", self.0.as_str());
        let tools = self.tools(Some(target));
        rows.push(match tools.iter().find(|t| !t.optional && !t.ok()) {
            None => ReadyRow::new(
                &id,
                "Tools",
                ReadyStatus::Ok,
                tools
                    .iter()
                    .filter(|t| !t.optional)
                    .map(|t| format!("{} {}", t.label, t.version.as_deref().unwrap_or("✓")))
                    .collect::<Vec<_>>()
                    .join(" · "),
            ),
            Some(missing) => ReadyRow::new(
                &id,
                "Tools",
                ReadyStatus::Error,
                format!("{}: {}", missing.label, missing.detail),
            )
            .fix(
                &format!("Get {}", missing.label),
                FixAction::Open,
                missing.url.clone().unwrap_or_default(),
            ),
        });
        let label = self.info().label;
        rows.push(if self.0 == host() {
            ReadyRow::new(
                "host",
                "This computer",
                ReadyStatus::Ok,
                format!("builds and runs {label} apps here"),
            )
        } else if self.0 == PlatformId::Macos || shell == Shell::Tauri {
            ReadyRow::new(
                "host",
                "This computer",
                ReadyStatus::Error,
                format!(
                    "{} {label} apps are built on {label}: use a {label} machine or CI",
                    shell.label()
                ),
            )
        } else {
            ReadyRow::new(
                "host",
                "This computer",
                ReadyStatus::Warn,
                format!(
                    "Builds {label} apps here, unsigned and without icon/version info{}: test them on {label}",
                    if self.0 == PlatformId::Windows {
                        " in the .exe"
                    } else {
                        ""
                    }
                ),
            )
        });
        let wrapper = wrapper_dir(project, &target.id);
        rows.push(ReadyRow::new(
            "wrapper",
            "Wrapper",
            ReadyStatus::Ok,
            match shell {
                Shell::Electron if wrapper.join("node_modules/electron").is_dir() => format!(
                    "Electron {} · {}",
                    electron::ELECTRON,
                    project.relative(&wrapper).unwrap_or_default()
                ),
                Shell::Electron => format!(
                    "Electron {}: the first build downloads it (~100 MB, once)",
                    electron::ELECTRON
                ),
                Shell::Tauri => "Tauri 2: the OS's webview, a small app; the first build compiles it (a few minutes)".into(),
            },
        ));
        rows.push(ReadyRow::new(
            "dev-link",
            "Dev builds",
            ReadyStatus::Ok,
            "Load the dev server with the live link: edits show in the app",
        ));
        match self.0 {
            PlatformId::Macos => {
                let identity = macos::identity_for(target);
                rows.push(match &identity {
                    Some(i) if i.kind == macos::CertKind::DeveloperId => ReadyRow::new(
                        "signing",
                        "Signing",
                        ReadyStatus::Ok,
                        format!("{} · hardened runtime", i.name),
                    ),
                    Some(i) => ReadyRow::new(
                        "signing",
                        "Signing",
                        ReadyStatus::Todo,
                        format!(
                            "{}: runs on this Mac. Other Macs need a Developer ID Application certificate (Xcode › Settings › Accounts › Manage Certificates)",
                            i.name
                        ),
                    )
                    .fix("Set identity", FixAction::Settings, "signing.identity"),
                    None => ReadyRow::new(
                        "signing",
                        "Signing",
                        ReadyStatus::Todo,
                        "Signed ad hoc: runs on this Mac only. A Developer ID Application certificate signs for everyone",
                    )
                    .fix("Set identity", FixAction::Settings, "signing.identity"),
                });
                let developer_id =
                    identity.is_some_and(|i| i.kind == macos::CertKind::DeveloperId);
                rows.push(match (macos::notary_profile(target), developer_id) {
                    (Some(p), true) => ReadyRow::new(
                        "notarize",
                        "Notarization",
                        ReadyStatus::Ok,
                        format!("release builds are notarized and stapled (keychain profile {p})"),
                    ),
                    (Some(_), false) => ReadyRow::new(
                        "notarize",
                        "Notarization",
                        ReadyStatus::Warn,
                        "Notarization needs a Developer ID signature: release builds skip it",
                    ),
                    (None, _) => ReadyRow::new(
                        "notarize",
                        "Notarization",
                        ReadyStatus::Todo,
                        format!(
                            "Not notarized: other Macs warn on first open. Store credentials once (`{}`), then set signing.notaryProfile to {}",
                            macos::store_credentials_command(macos::NOTARY_PROFILE),
                            macos::NOTARY_PROFILE
                        ),
                    )
                    .fix(
                        "Store credentials",
                        FixAction::Run,
                        macos::store_credentials_command(macos::NOTARY_PROFILE),
                    ),
                });
            }
            PlatformId::Windows => rows.push(
                if target.signing.get("certificate").and_then(Value::as_str).is_some() {
                    ReadyRow::new(
                        "signing",
                        "Signing",
                        ReadyStatus::Ok,
                        "Authenticode with the certificate in the Windows store",
                    )
                } else {
                    ReadyRow::new(
                        "signing",
                        "Signing",
                        ReadyStatus::Todo,
                        "Unsigned: Windows SmartScreen warns on first open. Set signing.certificate to your code-signing certificate's subject",
                    )
                    .fix("Set certificate", FixAction::Settings, "signing.certificate")
                },
            ),
            _ => {}
        }
        rows
    }

    fn uses_dev_server(&self, target: &Target, profile: Profile) -> bool {
        profile == Profile::Dev && target.setting(profile, "liveLink") != Some(&Value::Bool(false))
    }

    fn package_steps(&self, ctx: &PackageCtx<'_>) -> Result<Vec<Step>> {
        let shell = Shell::of(ctx.target);
        if (self.0 == PlatformId::Macos || shell == Shell::Tauri) && self.0 != host() {
            return Err(Error::Invalid(format!(
                "{} {} apps are built on {}",
                shell.label(),
                self.info().label,
                self.info().label
            )));
        }
        if ctx.profile == Profile::Dev && ctx.built.is_none() && ctx.dev_url.is_none() {
            return Err(Error::Invalid(
                "dev builds load the game from its dev server with the live link: run them from Mosim's Build tab (Run), or build release".into(),
            ));
        }
        let format = format_of(self.0, ctx.target, ctx.profile);
        let mut steps = match shell {
            Shell::Electron => electron::steps(self, ctx, format),
            Shell::Tauri => tauri::steps(self, ctx, format),
        };
        let identity = macos::identity_for(ctx.target);
        if self.0 == PlatformId::Macos
            && ctx.profile.optimized()
            && format != "dir"
            && identity.is_some_and(|i| i.kind == macos::CertKind::DeveloperId)
        {
            if let Some(profile) = macos::notary_profile(ctx.target) {
                let wrapper = wrapper_dir(ctx.project, &ctx.target.id);
                let (w1, w2) = (wrapper.clone(), wrapper);
                let p = ctx.profile;
                steps.extend(macos::notarize_steps(
                    &profile,
                    move || match shell {
                        Shell::Electron => electron::packaged(&w1, format),
                        Shell::Tauri => tauri::packaged(&w1, p),
                    },
                    move || match shell {
                        Shell::Electron => electron::unpacked(&w2, PlatformId::Macos),
                        Shell::Tauri => tauri::unpacked(&w2, PlatformId::Macos, p, ""),
                    },
                ));
            }
        }
        Ok(steps)
    }

    fn package(
        &self,
        target: &Target,
        profile: Profile,
        _built: Option<&Path>,
        out: &Path,
        _symbols: &Path,
    ) -> Result<Package> {
        let wrapper = super::capacitor::dir_from_out(out, &target.id)?;
        let shell = Shell::of(target);
        let format = format_of(self.0, target, profile);
        let unpacked = match shell {
            Shell::Electron => electron::unpacked(&wrapper, self.0),
            Shell::Tauri => tauri::unpacked(&wrapper, self.0, profile, &target.identity.name),
        };
        let made = if format == "dir" {
            unpacked.clone()
        } else {
            match shell {
                Shell::Electron => electron::packaged(&wrapper, format),
                Shell::Tauri => tauri::packaged(&wrapper, profile),
            }
        }
        .ok_or_else(|| {
            Error::Invalid(format!(
                "{} finished but left no app: see the log",
                shell.label()
            ))
        })?;

        // The game's files, as the report's rows; the shell is one row of its own.
        let mut files: Vec<FileSize> = crate::report::measure(&wrapper.join("www"));
        let game: u64 = files.iter().map(|f| f.bytes).sum();
        let game_download: u64 = files.iter().map(|f| f.download).sum();
        let installed = unpacked.as_deref().map_or(0, dir_bytes);
        let name = format!(
            "{}-{}-{}",
            super::web::slug(&target.identity.name),
            target.identity.version,
            profile.as_str()
        );
        let dest = if made.is_dir() {
            match made.extension().and_then(|e| e.to_str()) {
                Some("app") => out.join(format!("{name}.app")),
                _ => out.join(format!("{name}-{}", self.0.as_str())),
            }
        } else {
            let ext = made
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .and_then(|n| {
                    if n.ends_with(".tar.gz") {
                        Some("tar.gz".to_owned())
                    } else {
                        n.rsplit_once('.').map(|(_, e)| e.to_owned())
                    }
                })
                .unwrap_or_default();
            out.join(format!("{name}.{ext}"))
        };
        take(&made, &dest)?;
        let archive = dest.is_file().then(|| dir_bytes(&dest));
        let shell_bytes = installed
            .saturating_sub(game)
            .max(dir_bytes(&dest).saturating_sub(game));
        files.push(FileSize {
            path: format!("({} runtime)", shell.label()),
            group: AssetGroup::Code,
            bytes: shell_bytes,
            download: archive.map_or(shell_bytes, |a| a.saturating_sub(game_download)),
        });
        Ok(Package {
            artifact: dest,
            archive_bytes: archive,
            files,
        })
    }

    fn checks(
        &self,
        target: &Target,
        profile: Profile,
        _files: &[FileSize],
        _report: &BuildReport,
    ) -> Vec<BuildCheck> {
        let mut out = Vec::new();
        if profile != Profile::Release {
            return out;
        }
        match self.0 {
            PlatformId::Macos => match macos::identity_for(target) {
                Some(i) if i.kind == macos::CertKind::DeveloperId => {
                    if macos::notary_profile(target).is_none() {
                        out.push(BuildCheck::new(
                            CheckLevel::Warning,
                            "macos.notarize",
                            "Signed but not notarized: other Macs warn on first open (signing.notaryProfile)",
                        ));
                    }
                }
                Some(_) => out.push(BuildCheck::new(
                    CheckLevel::Warning,
                    "macos.development",
                    "Signed for development: other Macs refuse it. Players need a Developer ID signature",
                )),
                None => out.push(BuildCheck::new(
                    CheckLevel::Warning,
                    "macos.adhoc",
                    "Signed ad hoc: it runs on this Mac only",
                )),
            },
            PlatformId::Windows if target.signing.get("certificate").is_none() => {
                out.push(BuildCheck::new(
                    CheckLevel::Info,
                    "windows.unsigned",
                    "Unsigned: SmartScreen warns players on first open",
                ));
            }
            _ => {}
        }
        out
    }

    fn tools(&self, target: Option<&Target>) -> Vec<ToolStatus> {
        let mut out = vec![toolchain::node_row(
            self.0,
            "18 or newer (Electron's and Tauri's CLIs run on it)",
        )];
        let tauri = target.is_some_and(|t| Shell::of(t) == Shell::Tauri);
        let mut rust = ToolStatus {
            id: "rust".into(),
            platform: self.0,
            label: "Rust (Tauri)".into(),
            state: ToolState::Missing,
            optional: !tauri,
            version: None,
            path: None,
            source: None,
            needs: "cargo 1.77 or newer".into(),
            detail: "Only for Tauri shells: install it from rustup.rs".into(),
            install: InstallKind::Manual,
            size: Some("~600 MB".into()),
            url: Some("https://rustup.rs".into()),
            after: Vec::new(),
        };
        let found = toolchain::detect("cargo");
        if found.found {
            rust.state = ToolState::Ok;
            rust.version = found.version;
            rust.path = found.path;
            rust.source = Some(ToolSource::System);
            rust.detail = "builds Tauri shells".into();
        }
        out.push(rust);
        out
    }

    fn repair(&self, project: &Project, target: &Target) -> Result<Vec<String>> {
        let wrapper = wrapper_dir(project, &target.id);
        let mut done = Vec::new();
        for sub in ["dist", "node_modules", "src-tauri/target"] {
            let p = wrapper.join(sub);
            if p.is_dir() && std::fs::remove_dir_all(&p).is_ok() {
                done.push(format!("cleared {sub}"));
            }
        }
        if stop(target) {
            done.push("stopped the running app".into());
        }
        Ok(done)
    }

    fn devices(&self) -> Vec<Device> {
        if self.0 != host() {
            return Vec::new();
        }
        let (name, os) = this_computer(self.0);
        vec![Device {
            id: format!("local:{}", self.0.as_str()),
            platform: self.0,
            name: name.into(),
            kind: DeviceKind::Local,
            state: DeviceState::Online,
            os,
            hint: None,
        }]
    }

    fn reach(&self, _device: &Device) -> Reach {
        Reach::Local
    }

    fn device_format(&self, _device: &Device) -> Option<&'static str> {
        Some("dir")
    }

    fn installs(&self, artifact: &Path, _device: &Device) -> bool {
        artifact.is_dir()
            || artifact
                .extension()
                .is_some_and(|e| e == "exe" || e == "AppImage")
    }

    fn run_steps(&self, ctx: &RunCtx<'_>) -> Result<Vec<Step>> {
        let app = ctx
            .artifact
            .filter(|a| a.exists())
            .ok_or_else(|| Error::Invalid("the build made no app to run".into()))?
            .to_owned();
        let target = ctx.target.clone();
        let key = app_key(&target);
        let install = {
            let app = app.clone();
            Step::func("Install", format!("use {}", app.display()), move |line| {
                let path = state_path(&key, "path");
                if let Some(dir) = path.parent() {
                    std::fs::create_dir_all(dir)
                        .map_err(|e| Error::io(dir.display().to_string(), e))?;
                }
                std::fs::write(&path, app.display().to_string())
                    .map_err(|e| Error::io(path.display().to_string(), e))?;
                if let Some(by) = cfg!(target_os = "macos")
                    .then(|| macos::signed_by(&app))
                    .flatten()
                {
                    line(&format!("signed by {by}"));
                }
                Ok(())
            })
        };
        let launch_step = Step::func(
            "Launch",
            format!("start {}", target.identity.name),
            move |line| {
                launch(&target)?;
                line(&format!("started {}", target.identity.name));
                Ok(())
            },
        );
        Ok(vec![install, launch_step])
    }

    fn action(&self, ctx: &ActionCtx<'_>, action: DeviceAction) -> Result<ActionOutcome> {
        let target = ctx
            .target
            .ok_or_else(|| Error::Invalid("pick a target first".into()))?;
        match action {
            DeviceAction::Launch | DeviceAction::Restart => {
                launch(target)?;
                Ok(ActionOutcome::said(format!(
                    "Started {}",
                    target.identity.name
                )))
            }
            DeviceAction::Stop => Ok(ActionOutcome::said(if stop(target) {
                format!("Stopped {}", target.identity.name)
            } else {
                format!("{} isn't running", target.identity.name)
            })),
            DeviceAction::Devtools => Ok(ActionOutcome::said(match Shell::of(target) {
                Shell::Electron => {
                    "In the game's window: ⌥⌘I on a Mac, Ctrl+Shift+I elsewhere (dev and profile builds)"
                }
                Shell::Tauri => "Right-click › Inspect in the game's window (dev builds)",
            })),
            other => Err(Error::Invalid(format!(
                "{other:?} isn't for this computer: use the OS's own tools"
            ))),
        }
    }

    fn follow_logs(&self, device: &Device, target: &Target) -> Option<LogFollow> {
        if device.kind != DeviceKind::Local {
            return None;
        }
        let pid = app_pid(target)?;
        let log = state_path(&app_key(target), "log");
        log.is_file().then_some(())?;
        let mut cmd = Command::new("tail");
        cmd.args(["-n", "+1", "-F"]).arg(&log);
        Some(LogFollow {
            cmd,
            key: pid.to_string(),
        })
    }

    fn parse_log(&self, line: &str) -> Option<LogLine> {
        parse_console(line)
    }

    fn stats(&self, _device: &Device, target: &Target) -> DeviceStats {
        #[cfg_attr(not(unix), allow(unused_mut))]
        let mut stats = DeviceStats::default();
        #[cfg(unix)]
        if let Some(pid) = app_pid(target) {
            stats.memory_mb = Command::new("ps")
                .args(["-o", "rss=", "-p", &pid.to_string()])
                .stdin(Stdio::null())
                .output()
                .ok()
                .and_then(|o| {
                    String::from_utf8_lossy(&o.stdout)
                        .trim()
                        .parse::<f64>()
                        .ok()
                })
                .map(|kb| (kb / 1024.0 * 10.0).round() / 10.0);
        }
        #[cfg(not(unix))]
        let _ = target;
        stats
    }
}
