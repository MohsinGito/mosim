//! The tools intake's free steps run (doc 15, "Tools, not tokens"), and installing them when the
//! user asks. A step that can't run because a tool is missing names it (`SourceStep::needs`);
//! Start lists those tools with what each is for, about how big it is and the exact command, and
//! nothing is installed until the user presses Install.
//!
//! Tools are found on `PATH` and in the folders installers put them in, since an app opened from
//! the Finder gets a short `PATH`: Homebrew's prefixes, `~/.mosim/tools/bin` (downloads),
//! the research venv, `~/.dotnet/tools` and `~/.cargo/bin`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::app::{python, run_tool};

/// One tool intake can install.
pub struct ToolSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub purpose: &'static str,
    /// Binary names, first match wins.
    pub bins: &'static [&'static str],
    /// Download and disk, roughly, in MB (not counting what an installer may need first).
    pub size_mb: u32,
    pub install: Install,
}

/// How a tool gets installed.
pub enum Install {
    /// `brew install [--cask] <formula>` (macOS, and Linux with Homebrew).
    Brew { formula: &'static str, cask: bool },
    /// `pip install` into the research venv (`~/.mosim/research-venv`).
    Venv { packages: &'static [&'static str] },
    /// `dotnet tool install -g` (the .NET SDK first, through Homebrew, when it's missing).
    Dotnet { tool: &'static str },
    /// `cargo install` from a pinned git tag.
    CargoGit {
        repo: &'static str,
        tag: &'static str,
        krate: &'static str,
    },
    /// A pinned release binary (or a `.tar.gz` holding one), checked against its SHA-256, into
    /// `~/.mosim/tools/bin`.
    Download(&'static [Asset]),
    /// A pinned download where there is a build for this platform, else `pip install` into the
    /// research venv.
    DownloadOrVenv {
        assets: &'static [Asset],
        packages: &'static [&'static str],
    },
    /// Only the user can install it (a browser, a runtime); Mosim links to it.
    Manual { url: &'static str },
}

/// A release binary for one platform.
pub struct Asset {
    pub os: &'static str,
    pub arch: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
}

/// A `Cpp2IL` release asset (pinned: the code step uses 2022.1's `--output-as`).
macro_rules! cpp2il {
    ($suffix:literal) => {
        concat!(
            "https://github.com/SamboyCoding/Cpp2IL/releases/download/2022.1.0-pre-release.21/Cpp2IL-2022.1.0-pre-release.21",
            $suffix
        )
    };
}

/// A goopdl release binary (pinned; a bump is deliberate: update it, run
/// `mosim ref fetch --check`, note it in PROGRESS.md).
macro_rules! goopdl {
    ($suffix:literal) => {
        concat!(
            "https://github.com/Villoh/goopdl/releases/download/v2.0.0/goopdl-",
            $suffix
        )
    };
}

/// An ipatool release archive (pinned, like goopdl).
macro_rules! ipatool {
    ($suffix:literal) => {
        concat!(
            "https://github.com/majd/ipatool/releases/download/v2.8.0/ipatool-2.8.0-",
            $suffix,
            ".tar.gz"
        )
    };
}

/// Every tool intake can ask for.
pub const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        id: "unitypy",
        label: "UnityPy (research Python)",
        purpose: "Reads Unity apps: assets, tables, sprites, animation clips",
        bins: &[],
        size_mb: 80,
        install: Install::Venv {
            packages: &["UnityPy", "xxhash"],
        },
    },
    ToolSpec {
        id: "rigkit",
        label: "Rig kit (research Python)",
        purpose: "Cuts paintings into rig pieces, places drawn parts, builds rigs (`mosim rig`)",
        bins: &[],
        size_mb: 150,
        install: Install::Venv {
            packages: mosim_engine::rig::kit::PACKAGES,
        },
    },
    ToolSpec {
        id: "ffmpeg",
        label: "ffmpeg",
        purpose: "Contact sheets, palettes, video keyframes and timings",
        bins: &["ffmpeg"],
        size_mb: 200,
        install: Install::Brew {
            formula: "ffmpeg",
            cask: false,
        },
    },
    ToolSpec {
        id: "pdftotext",
        label: "pdftotext (Poppler)",
        purpose: "Reads PDF docs",
        bins: &["pdftotext"],
        size_mb: 60,
        install: Install::Brew {
            formula: "poppler",
            cask: false,
        },
    },
    ToolSpec {
        id: "yt-dlp",
        label: "yt-dlp",
        purpose: "Downloads YouTube and Twitch videos to take keyframes from",
        bins: &["yt-dlp"],
        size_mb: 15,
        install: Install::Venv {
            packages: &["yt-dlp[default]"],
        },
    },
    ToolSpec {
        id: "apkeep",
        label: "apkeep",
        purpose: "Downloads an Android app from its Play Store link",
        bins: &["apkeep"],
        size_mb: 10,
        install: Install::Brew {
            formula: "apkeep",
            cask: false,
        },
    },
    ToolSpec {
        id: "goopdl",
        label: "goopdl",
        purpose: "Downloads an Android app from Google Play: splits, OBBs, any version (doc 21)",
        bins: &["goopdl"],
        size_mb: 15,
        install: Install::DownloadOrVenv {
            assets: &[
                Asset {
                    os: "macos",
                    arch: "aarch64",
                    url: goopdl!("macos-arm64"),
                    sha256: "9d08b809bb0c5d9873c0f0ae0ee3347680bf00179c06553c637c1643425fb348",
                },
                Asset {
                    os: "macos",
                    arch: "x86_64",
                    url: goopdl!("macos-x86_64"),
                    sha256: "0166b57af02cefb95813b7ff86a9cc8ae19d0057ecc61b4c2e7af69cd928f679",
                },
                Asset {
                    os: "linux",
                    arch: "x86_64",
                    url: goopdl!("linux-x86_64"),
                    sha256: "f797f0aa234d3f052a792d85884090250ff53a263f4666a795d4e189b463170d",
                },
                Asset {
                    os: "linux",
                    arch: "aarch64",
                    url: goopdl!("linux-arm64"),
                    sha256: "2459488f7f3583b1b3cfa786d947dfa908a9b0fcb46465fd5f855bff661e812c",
                },
                Asset {
                    os: "windows",
                    arch: "x86_64",
                    url: goopdl!("windows-x86_64.exe"),
                    sha256: "4e37f6dcaeb5a23045be55bdb0890c8d5e89806d437ee83d8b480168af5342c9",
                },
                Asset {
                    os: "windows",
                    arch: "aarch64",
                    url: goopdl!("windows-arm64.exe"),
                    sha256: "d165a74e32903a25cc6f151d3112cf30318289f7d672ab5af50395566c7d2866",
                },
            ],
            packages: &["goopdl==2.0.0"],
        },
    },
    ToolSpec {
        id: "ipatool",
        label: "ipatool",
        purpose: "Downloads an iOS app from the App Store with your Apple ID (doc 21)",
        bins: &["ipatool"],
        size_mb: 30,
        install: Install::Download(&[
            Asset {
                os: "macos",
                arch: "aarch64",
                url: ipatool!("macos-arm64"),
                sha256: "7c8477d92ba2b686de3234048beb9126e4774cfa36fd43b4c14ec389b8a13a84",
            },
            Asset {
                os: "macos",
                arch: "x86_64",
                url: ipatool!("macos-amd64"),
                sha256: "4e5e0b9b54a041a4c9fc90de6f8f69a36bda9c5a69a772ecc1a577c1dcb237cc",
            },
            Asset {
                os: "linux",
                arch: "x86_64",
                url: ipatool!("linux-amd64"),
                sha256: "3f837a01fb4d291f45a98713a06c77b1f5a0a9611b734c9dcd80be607ea12914",
            },
            Asset {
                os: "linux",
                arch: "aarch64",
                url: ipatool!("linux-arm64"),
                sha256: "57ed54aee901950d46fe02d7af9bf85f83ab2c0f0ae6f121258d3c19e4d040bf",
            },
            Asset {
                os: "windows",
                arch: "x86_64",
                url: ipatool!("windows-amd64"),
                sha256: "535a9600f6dd49d741c400b8accfc2c05926c39e2ff98f06d4d8ef862961474b",
            },
            Asset {
                os: "windows",
                arch: "aarch64",
                url: ipatool!("windows-arm64"),
                sha256: "0c3c5eba3ad92d385266e048b9666b97cd27ea4bfb22861e47ded406f3db8acb",
            },
        ]),
    },
    ToolSpec {
        id: "adb",
        label: "adb (Android platform tools)",
        purpose: "Pulls an installed game off an Android phone",
        bins: &["adb"],
        size_mb: 15,
        install: Install::Brew {
            formula: "android-platform-tools",
            cask: true,
        },
    },
    ToolSpec {
        id: "ilspycmd",
        label: "ilspycmd",
        purpose: "Turns a Unity game's assemblies into C# (Luban tables need it)",
        bins: &["ilspycmd"],
        size_mb: 40,
        install: Install::Dotnet { tool: "ilspycmd" },
    },
    ToolSpec {
        id: "cpp2il",
        label: "Cpp2IL",
        purpose: "Recovers an IL2CPP build's types for ilspycmd",
        bins: &["Cpp2IL", "cpp2il"],
        size_mb: 17,
        install: Install::Download(&[
            Asset {
                os: "macos",
                arch: "aarch64",
                url: cpp2il!("-OSX-ARM64"),
                sha256: "6670ddb93f28d4e7f329251d2597d2abbc6ba23e46382f7ca7b5e437ec93606a",
            },
            Asset {
                os: "macos",
                arch: "x86_64",
                url: cpp2il!("-OSX"),
                sha256: "15faab020698512807f792aef32a89fe529d41d2cc03955dd3516f0519fe8f72",
            },
            Asset {
                os: "linux",
                arch: "x86_64",
                url: cpp2il!("-Linux"),
                sha256: "526998e593c52c029c5a6215c5c6c9f9d963706bfc409fc9ff80a95c4c500349",
            },
            Asset {
                os: "linux",
                arch: "aarch64",
                url: cpp2il!("-Linux-ARM64"),
                sha256: "2d8e76b11f52fd85440ec60abf87d5c3455ea54f5104e0af51da15ba4440871b",
            },
            Asset {
                os: "windows",
                arch: "x86_64",
                url: cpp2il!("-Windows.exe"),
                sha256: "663fb432433b4371fd1ee0ebc321a8fff2a9aac5ac4230c843f9e03ddee4e04c",
            },
            Asset {
                os: "windows",
                arch: "aarch64",
                url: cpp2il!("-Windows-ARM64.exe"),
                sha256: "8986f219b5992f9290cb13e1f49431756cbd8865f1cf1f5a38ba61acc27cc1fb",
            },
        ]),
    },
    ToolSpec {
        id: "repak",
        label: "repak",
        purpose: "Lists and unpacks Unreal .pak files",
        bins: &["repak"],
        size_mb: 5,
        install: Install::CargoGit {
            repo: "https://github.com/trumank/repak",
            tag: "v0.2.3",
            krate: "repak_cli",
        },
    },
    ToolSpec {
        id: "chrome",
        label: "Google Chrome",
        purpose: "Opens a web game headless to see every file it loads",
        bins: &["google-chrome", "chromium", "chrome"],
        size_mb: 500,
        install: Install::Manual {
            url: "https://google.com/chrome",
        },
    },
    ToolSpec {
        id: "node",
        label: "Node.js",
        purpose: "Drives headless Chrome for web games",
        bins: &["node"],
        size_mb: 100,
        install: Install::Manual {
            url: "https://nodejs.org",
        },
    },
];

#[must_use]
pub fn spec(id: &str) -> Option<&'static ToolSpec> {
    TOOLS.iter().find(|t| t.id == id)
}

/// `~/.mosim/tools/bin`: binaries Mosim downloaded.
#[must_use]
pub fn bin_dir() -> PathBuf {
    python::home().join("tools/bin")
}

/// Folders installers put binaries in, beyond `PATH`.
fn extra_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![bin_dir(), python::venv_dir().join("bin")];
    dirs.extend(BREW_PREFIXES.iter().map(|p| Path::new(p).join("bin")));
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".dotnet/tools"));
        dirs.push(home.join(".cargo/bin"));
    }
    dirs.push(python::venv_dir().join("Scripts"));
    dirs
}

const BREW_PREFIXES: [&str; 3] = ["/opt/homebrew", "/usr/local", "/home/linuxbrew/.linuxbrew"];

/// A binary on `PATH` or where installers put it.
#[must_use]
pub fn find_bin(name: &str) -> Option<PathBuf> {
    if let Ok(p) = which::which(name) {
        return Some(p);
    }
    let exe = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    };
    extra_dirs()
        .into_iter()
        .map(|d| d.join(&exe))
        .find(|p| p.is_file())
}

/// A custom executable the user (or a test) set for a tool (`toolPaths` in
/// `~/.mosim/settings.json`).
fn custom_path(id: &str) -> Option<PathBuf> {
    let settings = mosim_engine::settings::Settings::load(&python::home().join("settings.json"));
    let path = PathBuf::from(settings.tool_paths.get(id)?);
    path.is_file().then_some(path)
}

/// Where a tool is, if it is installed.
#[must_use]
pub fn locate(id: &str) -> Option<PathBuf> {
    let spec = spec(id)?;
    if let Some(custom) = custom_path(id) {
        return Some(custom);
    }
    if id == "unitypy" {
        return python::python().filter(|_| python::has_module("UnityPy"));
    }
    if id == "rigkit" {
        return python::python().filter(|_| {
            ["numpy", "scipy", "PIL", "cv2", "skimage"]
                .iter()
                .all(|m| python::has_module(m))
        });
    }
    if id == "chrome" {
        return mosim_engine::show::capture::find_chrome();
    }
    spec.bins.iter().find_map(|b| find_bin(b))
}

/// A command for a tool, with what it needs in its environment (`ilspycmd` from a Homebrew
/// .NET needs `DOTNET_ROOT`, and runs on a newer runtime than it was built for).
#[must_use]
pub fn command(id: &str) -> Option<Command> {
    let path = locate(id)?;
    let mut cmd = Command::new(path);
    if id == "ilspycmd" {
        cmd.env("DOTNET_ROLL_FORWARD", "Major");
        if std::env::var_os("DOTNET_ROOT").is_none()
            && let Some(root) = BREW_PREFIXES
                .iter()
                .map(|p| Path::new(p).join("opt/dotnet/libexec"))
                .find(|p| p.is_dir())
        {
            cmd.env("DOTNET_ROOT", root);
        }
    }
    Some(cmd)
}

/// What pressing Install would do on this machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    /// The command(s), as the user reads them.
    pub command: String,
    /// Mosim can run it; else the user installs it (`note` says why and how).
    pub auto: bool,
    pub size_mb: u32,
    pub note: Option<String>,
}

fn brew() -> Option<PathBuf> {
    find_bin("brew")
}

/// .NET SDK through Homebrew, when `dotnet` is missing.
const DOTNET_MB: u32 = 250;

/// What installing a tool takes here.
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn plan(spec: &ToolSpec) -> Plan {
    let manual = |command: String, note: &str| Plan {
        command,
        auto: false,
        size_mb: spec.size_mb,
        note: Some(note.to_owned()),
    };
    let no_brew = "Needs Homebrew (brew.sh), or install it your own way, then Scan again.";
    match &spec.install {
        Install::Brew { formula, cask } => {
            let command = format!(
                "brew install {}{formula}",
                if *cask { "--cask " } else { "" }
            );
            if brew().is_some() {
                Plan {
                    command,
                    auto: true,
                    size_mb: spec.size_mb,
                    note: None,
                }
            } else {
                manual(command, no_brew)
            }
        }
        Install::Venv { packages } => {
            let command = format!(
                "pip install {} (into ~/.mosim/research-venv)",
                packages.join(" ")
            );
            if python::python().is_some() || python::system_python().is_some() {
                Plan {
                    command,
                    auto: true,
                    size_mb: spec.size_mb,
                    note: None,
                }
            } else {
                manual(command, "Needs Python 3 (python.org) first.")
            }
        }
        Install::Dotnet { tool } => {
            let command = format!("dotnet tool install -g {tool}");
            if find_bin("dotnet").is_some() {
                Plan {
                    command,
                    auto: true,
                    size_mb: spec.size_mb,
                    note: None,
                }
            } else if brew().is_some() {
                Plan {
                    command: format!("brew install dotnet && {command}"),
                    auto: true,
                    size_mb: spec.size_mb + DOTNET_MB,
                    note: Some("Installs the .NET SDK first.".to_owned()),
                }
            } else {
                manual(
                    command,
                    "Needs the .NET SDK (dotnet.microsoft.com), then Scan again.",
                )
            }
        }
        Install::CargoGit { repo, tag, krate } => {
            let command = format!("cargo install --locked --git {repo} --tag {tag} {krate}");
            if find_bin("cargo").is_some() {
                Plan {
                    command,
                    auto: true,
                    size_mb: spec.size_mb,
                    note: Some("Builds from source (a few minutes).".to_owned()),
                }
            } else {
                manual(command, "Needs Rust (rustup.rs) first.")
            }
        }
        Install::DownloadOrVenv { assets, packages } => match asset(assets) {
            Some(a) => Plan {
                command: format!("download {} → ~/.mosim/tools/bin (SHA-256 checked)", a.url),
                auto: true,
                size_mb: spec.size_mb,
                note: None,
            },
            None => plan(&ToolSpec {
                install: Install::Venv { packages },
                ..*spec
            }),
        },
        Install::Download(assets) => match asset(assets) {
            Some(a) => Plan {
                command: format!("download {} → ~/.mosim/tools/bin (SHA-256 checked)", a.url),
                auto: true,
                size_mb: spec.size_mb,
                note: None,
            },
            None => manual(
                format!("{} has no build for this platform", spec.label),
                "Not available here.",
            ),
        },
        Install::Manual { url } => manual(format!("Install from {url}"), "Install it yourself."),
    }
}

fn asset(assets: &'static [Asset]) -> Option<&'static Asset> {
    assets
        .iter()
        .find(|a| a.os == std::env::consts::OS && a.arch == std::env::consts::ARCH)
}

// ---------------------------------------------------------------------------------------------
// Installing

/// An install in flight or one that failed (tools are per machine, so this is per process).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Status {
    Running,
    Failed(String),
}

static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

static INSTALLS: LazyLock<Mutex<BTreeMap<String, Status>>> =
    LazyLock::new(|| Mutex::new(BTreeMap::new()));

#[must_use]
pub fn status(id: &str) -> Option<Status> {
    INSTALLS.lock().ok()?.get(id).cloned()
}

fn set_status(id: &str, status: Option<Status>) {
    if let Ok(mut map) = INSTALLS.lock() {
        match status {
            Some(s) => map.insert(id.to_owned(), s),
            None => map.remove(id),
        };
    }
}

/// Claims an install (false when one is already running), so two clicks run it once.
#[must_use]
pub fn begin(id: &str) -> bool {
    let Ok(mut map) = INSTALLS.lock() else {
        return false;
    };
    if map.get(id) == Some(&Status::Running) {
        return false;
    }
    map.insert(id.to_owned(), Status::Running);
    true
}

/// Installs a tool the user asked for (blocking; minutes for big ones). Call [`begin`] first.
/// Its status is cleared on success and kept as `Failed` otherwise.
pub fn install(id: &str) -> Result<PathBuf, String> {
    // One at a time: Homebrew and pip don't share their locks well ("Install all" queues).
    let _one = ONE_AT_A_TIME
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let result = spec(id)
        .ok_or_else(|| format!("unknown tool `{id}`"))
        .and_then(run_install)
        .and_then(|()| {
            locate(id).ok_or_else(|| "installed, but Mosim still can't find it".to_owned())
        });
    match &result {
        Ok(path) => {
            tracing::info!(tool = id, path = %path.display(), "tool installed");
            set_status(id, None);
        }
        Err(e) => {
            tracing::warn!(tool = id, err = %e, "tool install failed");
            set_status(id, Some(Status::Failed(e.clone())));
        }
    }
    result
}

const INSTALL_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// `PATH` with the installers' folders added (an app opened from the Finder has a short one).
fn install_path() -> std::ffi::OsString {
    let old = std::env::var_os("PATH").unwrap_or_default();
    let mut parts: Vec<PathBuf> = std::env::split_paths(&old).collect();
    parts.extend(extra_dirs());
    std::env::join_paths(parts).unwrap_or(old)
}

fn run(cmd: &mut Command) -> Result<(), String> {
    cmd.env("PATH", install_path());
    run_tool(cmd, INSTALL_TIMEOUT).map(|_| ()).map_err(|e| {
        // Installers print a lot; the end says what went wrong.
        let lines: Vec<&str> = e.lines().filter(|l| !l.trim().is_empty()).collect();
        lines[lines.len().saturating_sub(4)..].join("\n")
    })
}

fn run_install(spec: &ToolSpec) -> Result<(), String> {
    if !plan(spec).auto {
        return Err(plan(spec).note.unwrap_or_default());
    }
    match &spec.install {
        Install::Brew { formula, cask } => {
            let mut cmd = Command::new(brew().ok_or("Homebrew isn't installed")?);
            cmd.arg("install");
            if *cask {
                cmd.arg("--cask");
            }
            cmd.arg(formula).env("HOMEBREW_NO_AUTO_UPDATE", "1");
            run(&mut cmd)
        }
        Install::Venv { packages } => {
            if spec.id == "unitypy" {
                return python::install().map(|_| ());
            }
            let py = python::ensure_venv()?;
            run(Command::new(py)
                .args(["-I", "-m", "pip", "install", "--upgrade"])
                .args(*packages))
        }
        Install::Dotnet { tool } => {
            if find_bin("dotnet").is_none() {
                run(Command::new(brew().ok_or("Homebrew isn't installed")?)
                    .args(["install", "dotnet"])
                    .env("HOMEBREW_NO_AUTO_UPDATE", "1"))?;
            }
            let dotnet = find_bin("dotnet").ok_or("dotnet isn't on PATH after installing")?;
            match run(Command::new(dotnet).args(["tool", "install", "-g", tool])) {
                // Already there (on a PATH Mosim didn't look at): update in place instead.
                Err(e) if e.contains("already installed") => Ok(()),
                other => other,
            }
        }
        Install::CargoGit { repo, tag, krate } => run(Command::new(
            find_bin("cargo").ok_or("Rust isn't installed")?,
        )
        .args(["install", "--locked", "--git", repo, "--tag", tag, krate])),
        Install::Download(assets) => {
            let a = asset(assets).ok_or("no build for this platform")?;
            download(a, &bin_dir().join(exe_name(spec.bins[0])))
        }
        Install::DownloadOrVenv { assets, packages } => {
            if let Some(a) = asset(assets) {
                download(a, &bin_dir().join(exe_name(spec.bins[0])))
            } else {
                let py = python::ensure_venv()?;
                run(Command::new(py)
                    .args(["-I", "-m", "pip", "install"])
                    .args(*packages))
            }
        }
        Install::Manual { url } => Err(format!("Install it from {url}")),
    }
}

fn exe_name(bin: &str) -> String {
    if cfg!(windows) {
        format!("{bin}.exe")
    } else {
        bin.to_owned()
    }
}

/// Downloads a pinned binary, keeps it only if its SHA-256 matches.
fn download(asset: &Asset, to: &Path) -> Result<(), String> {
    let dir = to.parent().ok_or("bad tool path")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let part = to.with_extension("part");
    let curl = find_bin("curl").ok_or("curl isn't installed")?;
    let fetched = run(Command::new(curl)
        .args(["-fsSL", "--retry", "2", "-o"])
        .arg(&part)
        .arg(asset.url));
    let checked = fetched.and_then(|()| {
        let got = sha256_file(&part)?;
        if got == asset.sha256 {
            Ok(())
        } else {
            Err(format!(
                "the download's SHA-256 is {got}, expected {}; not kept",
                asset.sha256
            ))
        }
    });
    if let Err(e) = checked {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    if asset.url.ends_with(".tar.gz")
        && let Err(e) = from_tar(&part, to)
    {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(&part, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| e.to_string())?;
    }
    std::fs::rename(&part, to).map_err(|e| e.to_string())
}

/// The one binary in a release archive (`bin/ipatool-2.8.0-macos-arm64`), put where `part` was
/// so it is moved into place like a plain download.
fn from_tar(archive: &Path, to: &Path) -> Result<(), String> {
    let dir = to.with_extension("unpack");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tar = find_bin("tar").ok_or("tar isn't installed")?;
    let result = run(Command::new(tar)
        .arg("-xzf")
        .arg(archive)
        .arg("-C")
        .arg(&dir))
    .and_then(|()| {
        let bin = crate::stamp::walk(&dir)
            .into_iter()
            .find(|p| p.is_file())
            .ok_or("the archive has no file")?;
        std::fs::rename(&bin, archive).map_err(|e| e.to_string())
    });
    let _ = std::fs::remove_dir_all(&dir);
    result
}

fn sha256_file(path: &Path) -> Result<String, String> {
    use sha2::Digest as _;
    use std::io::Read as _;
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = sha2::Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .fold(String::with_capacity(64), |mut s, b| {
            use std::fmt::Write as _;
            let _ = write!(s, "{b:02x}");
            s
        }))
}

// ---------------------------------------------------------------------------------------------
// What Start shows

/// A tool some source's step is waiting for (Start · "Mosim needs these tools").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NeededTool {
    pub id: String,
    pub label: String,
    pub purpose: String,
    /// About how much it downloads, in MB (what `command` installs, all of it).
    pub size_mb: u32,
    /// What Install runs, as the user reads it.
    pub command: String,
    /// Mosim can install it; else `note` says what the user does.
    pub auto: bool,
    #[ts(optional)]
    pub note: Option<String>,
    /// The sources waiting for it (ids, and names to show).
    pub sources: Vec<String>,
    pub source_names: Vec<String>,
    pub installing: bool,
    #[ts(optional)]
    pub error: Option<String>,
}

/// Tools the sources' steps asked for that still aren't here, in catalog order.
#[must_use]
pub fn needed(sources: &[crate::sources::Source]) -> Vec<NeededTool> {
    let mut out = Vec::new();
    for spec in TOOLS {
        let waiting: Vec<&crate::sources::Source> = sources
            .iter()
            .filter(|s| {
                s.steps
                    .iter()
                    .any(|st| st.needs.iter().any(|n| n == spec.id))
            })
            .collect();
        if waiting.is_empty() {
            continue;
        }
        let status = status(spec.id);
        // Just installed: the sources are scanning again; nothing to ask.
        if status.is_none() && locate(spec.id).is_some() {
            continue;
        }
        let plan = plan(spec);
        out.push(NeededTool {
            id: spec.id.to_owned(),
            label: spec.label.to_owned(),
            purpose: spec.purpose.to_owned(),
            size_mb: plan.size_mb,
            command: plan.command,
            auto: plan.auto,
            note: plan.note,
            sources: waiting.iter().map(|s| s.id.clone()).collect(),
            source_names: waiting.iter().map(|s| s.name.clone()).collect(),
            installing: status == Some(Status::Running),
            error: match status {
                Some(Status::Failed(e)) => Some(e),
                _ => None,
            },
        });
    }
    out
}

/// Sources waiting for a tool (scanned again once it is installed).
#[must_use]
pub fn waiting_for(sources: &[crate::sources::Source], id: &str) -> Vec<String> {
    sources
        .iter()
        .filter(|s| s.steps.iter().any(|st| st.needs.iter().any(|n| n == id)))
        .map(|s| s.id.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_tool_has_a_plan_and_downloads_are_pinned() {
        for t in TOOLS {
            let p = plan(t);
            assert!(!p.command.is_empty(), "{}", t.id);
            assert!(p.auto || p.note.is_some(), "{}", t.id);
            if let Install::Download(assets) | Install::DownloadOrVenv { assets, .. } = &t.install {
                for a in *assets {
                    assert_eq!(a.sha256.len(), 64, "{}", a.url);
                    assert!(a.url.starts_with("https://"), "{}", a.url);
                }
            }
        }
        let ids: std::collections::HashSet<&str> = TOOLS.iter().map(|t| t.id).collect();
        assert_eq!(ids.len(), TOOLS.len());
    }

    #[test]
    fn a_bad_download_is_not_kept() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src.bin");
        std::fs::write(&src, b"not the binary").unwrap();
        let url: &'static str = Box::leak(format!("file://{}", src.display()).into_boxed_str());
        let asset = Asset {
            os: "any",
            arch: "any",
            url,
            sha256: "0000000000000000000000000000000000000000000000000000000000000000",
        };
        let to = dir.path().join("bin/tool");
        let err = download(&asset, &to).unwrap_err();
        assert!(err.contains("not kept"), "{err}");
        assert!(!to.exists() && !to.with_extension("part").exists());

        let good = sha256_file(&src).unwrap();
        let asset = Asset {
            sha256: Box::leak(good.into_boxed_str()),
            ..asset
        };
        download(&asset, &to).unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), b"not the binary");
    }
}
