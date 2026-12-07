//! The Android toolchain: a JDK, the SDK's command-line tools, the SDK packages a build needs,
//! and (optionally) an emulator and scrcpy. Found where Android Studio, Homebrew or the env put
//! them, else installed by Mosim into `~/.mosim/toolchains/`. Licences are read from
//! `sdkmanager --licenses` and answered one by one, as the user clicked.

use std::io::{Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::target::PlatformId;
use crate::toolchain::{
    self, Checksum, InstallKind, InstallPlan, InstallStep, Licence, Located, ToolSource, ToolState,
    ToolStatus,
};
use crate::{Error, Result};

/// The JDK Capacitor 8's Gradle build needs.
pub const JDK_MAJOR: u32 = 21;
/// The newest JDK its Gradle (8.14) runs on.
pub const JDK_MAX: u32 = 24;

/// Whether Gradle builds with this JDK version.
#[must_use]
pub fn jdk_fits(version: &str) -> bool {
    toolchain::major(version).is_some_and(|m| (JDK_MAJOR..=JDK_MAX).contains(&m))
}
/// `compileSdk` of Capacitor 8's template.
pub const COMPILE_SDK: u32 = 36;
pub const BUILD_TOOLS: &str = "35.0.0";
/// The licence every SDK package needs.
pub const SDK_LICENCE: &str = "android-sdk-license";

/// `adb` → `adb.exe` on Windows; `.bat` for the SDK's scripts.
#[must_use]
pub fn exe(name: &str) -> String {
    if cfg!(windows) {
        match name {
            "sdkmanager" | "avdmanager" | "gradlew" => format!("{name}.bat"),
            _ => format!("{name}.exe"),
        }
    } else {
        name.to_owned()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Jdk {
    pub home: PathBuf,
    pub version: String,
    pub source: ToolSource,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Sdk {
    pub root: PathBuf,
    pub source: ToolSource,
}

impl Sdk {
    #[must_use]
    pub fn adb(&self) -> PathBuf {
        self.root.join("platform-tools").join(exe("adb"))
    }

    #[must_use]
    pub fn emulator(&self) -> PathBuf {
        self.root.join("emulator").join(exe("emulator"))
    }

    /// `cmdline-tools/latest/bin/<tool>`, else any installed version's.
    #[must_use]
    pub fn cmdline(&self, tool: &str) -> Option<PathBuf> {
        let base = self.root.join("cmdline-tools");
        let latest = base.join("latest/bin").join(exe(tool));
        if latest.is_file() {
            return Some(latest);
        }
        let mut versions: Vec<PathBuf> = std::fs::read_dir(&base)
            .ok()?
            .flatten()
            .map(|e| e.path().join("bin").join(exe(tool)))
            .filter(|p| p.is_file())
            .collect();
        versions.sort();
        versions.pop().or_else(|| {
            // The old `tools/bin/` layout.
            let old = self.root.join("tools/bin").join(exe(tool));
            old.is_file().then_some(old)
        })
    }

    #[must_use]
    pub fn has(&self, package: &str) -> bool {
        self.root.join(package.replace(';', "/")).is_dir()
    }

    #[must_use]
    pub fn licence_accepted(&self, id: &str) -> bool {
        self.root.join("licenses").join(id).is_file()
    }
}

/// The ABI emulators run on this machine.
#[must_use]
pub fn abi() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64-v8a"
    } else {
        "x86_64"
    }
}

#[must_use]
pub fn system_image() -> String {
    format!("system-images;android-{COMPILE_SDK};google_apis;{}", abi())
}

/// The packages every Android build needs.
#[must_use]
pub fn build_packages() -> Vec<String> {
    vec![
        "platform-tools".into(),
        format!("platforms;android-{COMPILE_SDK}"),
        format!("build-tools;{BUILD_TOOLS}"),
    ]
}

#[must_use]
pub fn emulator_packages() -> Vec<String> {
    vec!["emulator".into(), system_image()]
}

/// Where Mosim installs the SDK when there is none.
#[must_use]
pub fn managed_sdk_root() -> PathBuf {
    toolchain::managed_dir().join("android-sdk")
}

fn managed_jdk_dir() -> PathBuf {
    toolchain::managed_dir().join(format!("jdk-{JDK_MAJOR}"))
}

/// The SDK: remembered → `ANDROID_HOME`/`ANDROID_SDK_ROOT` → Android Studio's folder → Mosim's
/// → next to `adb` on `PATH`.
#[must_use]
pub fn sdk() -> Option<Sdk> {
    if let Some(l) = toolchain::remembered("android-sdk") {
        return Some(Sdk {
            root: l.path,
            source: l.source,
        });
    }
    let system = |root: PathBuf| Sdk {
        root,
        source: ToolSource::System,
    };
    for var in ["ANDROID_HOME", "ANDROID_SDK_ROOT"] {
        if let Some(dir) = std::env::var_os(var).filter(|v| !v.is_empty()) {
            let root = PathBuf::from(dir);
            if root.is_dir() {
                return Some(system(root));
            }
        }
    }
    let home = dirs::home_dir().unwrap_or_default();
    let usual = [
        home.join("Library/Android/sdk"),
        home.join("Android/Sdk"),
        dirs::data_local_dir()
            .unwrap_or_default()
            .join("Android/Sdk"),
    ];
    if let Some(root) = usual
        .into_iter()
        .find(|p| p.join("platform-tools").is_dir() || p.join("cmdline-tools").is_dir())
    {
        return Some(system(root));
    }
    let managed = managed_sdk_root();
    if managed.is_dir() {
        return Some(Sdk {
            root: managed,
            source: ToolSource::Managed,
        });
    }
    let adb = which::which(exe("adb")).ok()?;
    let adb = std::fs::canonicalize(&adb).unwrap_or(adb);
    let root = adb.parent()?.parent()?.to_owned();
    root.join("platform-tools").is_dir().then(|| system(root))
}

/// The SDK root installs go into: the one found, else Mosim's.
#[must_use]
pub fn sdk_or_managed() -> Sdk {
    sdk().unwrap_or_else(|| Sdk {
        root: managed_sdk_root(),
        source: ToolSource::Managed,
    })
}

/// A JDK `JDK_MAJOR`+ (or the newest found): remembered → `JAVA_HOME` → Mosim's → the OS's
/// (`/usr/libexec/java_home`) → Android Studio's bundled one → `java` on `PATH`.
pub fn jdk() -> Option<Jdk> {
    toolchain::cached("android.jdk", find_jdk)
}

fn find_jdk() -> Option<Jdk> {
    let mut found: Vec<Jdk> = Vec::new();
    let mut consider = |home: PathBuf, source: ToolSource| {
        let home = if home.join("Contents/Home/bin").is_dir() {
            home.join("Contents/Home")
        } else {
            home
        };
        if found.iter().any(|j| j.home == home) {
            return;
        }
        if let Some(version) = java_version(&home) {
            found.push(Jdk {
                home,
                version,
                source,
            });
        }
    };
    if let Some(l) = toolchain::remembered("jdk") {
        consider(l.path, l.source);
    }
    if let Some(home) = std::env::var_os("JAVA_HOME").filter(|v| !v.is_empty()) {
        consider(PathBuf::from(home), ToolSource::System);
    }
    let managed = managed_jdk_dir();
    if managed.is_dir() {
        consider(managed, ToolSource::Managed);
    }
    if cfg!(target_os = "macos") {
        if let Ok(out) = Command::new("/usr/libexec/java_home")
            .args(["-v", &format!("{JDK_MAJOR}+")])
            .stderr(Stdio::null())
            .output()
        {
            let home = String::from_utf8_lossy(&out.stdout).trim().to_owned();
            if out.status.success() && !home.is_empty() {
                consider(PathBuf::from(home), ToolSource::System);
            }
        }
        {
            let studio = "/Applications/Android Studio.app/Contents/jbr";
            consider(PathBuf::from(studio), ToolSource::System);
        }
        if let Ok(entries) = std::fs::read_dir("/Library/Java/JavaVirtualMachines") {
            for e in entries.flatten() {
                consider(e.path(), ToolSource::System);
            }
        }
        for brew in [
            "/opt/homebrew/opt/openjdk@21",
            "/opt/homebrew/opt/openjdk",
            "/usr/local/opt/openjdk@21",
        ] {
            consider(
                PathBuf::from(brew).join("libexec/openjdk.jdk"),
                ToolSource::System,
            );
        }
    }
    if let Ok(java) = which::which(exe("java")) {
        if let Ok(real) = std::fs::canonicalize(java) {
            if let Some(home) = real.parent().and_then(Path::parent) {
                consider(home.to_owned(), ToolSource::System);
            }
        }
    }
    // The first one in range wins (the order above), else the newest.
    let in_range = found.iter().position(|j| jdk_fits(&j.version));
    match in_range {
        Some(i) => Some(found.swap_remove(i)),
        None => found
            .into_iter()
            .max_by_key(|j| toolchain::major(&j.version).unwrap_or(0)),
    }
}

fn java_version(home: &Path) -> Option<String> {
    let java = home.join("bin").join(exe("java"));
    if !java.is_file() {
        return None;
    }
    let out = Command::new(java)
        .arg("-version")
        .stdin(Stdio::null())
        .output()
        .ok()?;
    // `java -version` prints to stderr: `openjdk version "21.0.5" 2024-10-15`.
    toolchain::first_version(&String::from_utf8_lossy(&out.stderr))
}

/// What the SDK's tools and Gradle need in their environment.
#[must_use]
pub fn env() -> Vec<(String, String)> {
    let mut env = Vec::new();
    if let Some(jdk) = jdk() {
        env.push(("JAVA_HOME".into(), jdk.home.display().to_string()));
    }
    if let Some(sdk) = sdk() {
        let root = sdk.root.display().to_string();
        env.push(("ANDROID_HOME".into(), root.clone()));
        env.push(("ANDROID_SDK_ROOT".into(), root));
    }
    env
}

#[must_use]
pub fn adb() -> Option<PathBuf> {
    sdk()
        .map(|s| s.adb())
        .filter(|p| p.is_file())
        .or_else(|| which::which(exe("adb")).ok())
}

// ---------------------------------------------------------------------------------------------
// The Toolchains rows

fn row(id: &str, label: &str, needs: &str) -> ToolStatus {
    ToolStatus {
        id: id.to_owned(),
        platform: PlatformId::Android,
        label: label.to_owned(),
        state: ToolState::Missing,
        optional: false,
        version: None,
        path: None,
        source: None,
        needs: needs.to_owned(),
        detail: String::new(),
        install: InstallKind::Managed,
        size: None,
        url: None,
        after: Vec::new(),
    }
}

/// Every Android tool with what was found.
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn tools() -> Vec<ToolStatus> {
    let mut out = Vec::new();

    out.push(toolchain::node_row(
        PlatformId::Android,
        "18 or newer (Capacitor's CLI runs on it)",
    ));

    let mut jdk_row = row("jdk", "JDK", &format!("{JDK_MAJOR} to {JDK_MAX}"));
    jdk_row.size = Some("~190 MB".into());
    match jdk() {
        Some(j) => {
            let ok = jdk_fits(&j.version);
            jdk_row.state = if ok { ToolState::Ok } else { ToolState::Old };
            let too_new = toolchain::major(&j.version).is_some_and(|m| m > JDK_MAX);
            jdk_row.detail = if ok {
                "Gradle builds with it".into()
            } else if too_new {
                format!(
                    "{} is too new for Capacitor's Gradle (it runs on {JDK_MAJOR} to {JDK_MAX}). Install puts Temurin {JDK_MAJOR} next to it",
                    j.version
                )
            } else {
                format!(
                    "{} is too old: Capacitor needs JDK {JDK_MAJOR}. Install puts Temurin {JDK_MAJOR} next to it",
                    j.version
                )
            };
            jdk_row.version = Some(j.version);
            jdk_row.path = Some(j.home.display().to_string());
            jdk_row.source = Some(j.source);
        }
        None => jdk_row.detail = format!("No JDK found: Mosim installs Temurin {JDK_MAJOR}"),
    }
    let jdk_ok = jdk_row.ok();
    out.push(jdk_row);

    let sdk = sdk();
    let mut tools_row = row(
        "android-sdk",
        "SDK tools",
        "sdkmanager (command-line tools)",
    );
    tools_row.size = Some("~150 MB".into());
    tools_row.after = vec!["jdk".into()];
    if let Some((s, manager)) = sdk
        .as_ref()
        .and_then(|s| Some((s, s.cmdline("sdkmanager")?)))
    {
        tools_row.state = ToolState::Ok;
        tools_row.path = Some(s.root.display().to_string());
        tools_row.source = Some(s.source);
        tools_row.version = cmdline_version(&s.root);
        tools_row.detail = format!("sdkmanager at {}", manager.display());
    } else {
        tools_row.detail = match &sdk {
            Some(s) => format!(
                "{} has no command-line tools: Mosim adds them",
                s.root.display()
            ),
            None => "No Android SDK found: Mosim installs one in ~/.mosim/toolchains".into(),
        };
        if let Some(s) = &sdk {
            tools_row.path = Some(s.root.display().to_string());
            tools_row.source = Some(s.source);
        }
    }
    let tools_ok = tools_row.ok();
    out.push(tools_row);

    let mut packages = row(
        "android-packages",
        "SDK packages",
        &format!("platform-tools, android-{COMPILE_SDK}, build-tools {BUILD_TOOLS}"),
    );
    packages.size = Some("~250 MB".into());
    packages.after = vec!["jdk".into(), "android-sdk".into()];
    if let Some(s) = &sdk {
        packages.path = Some(s.root.display().to_string());
        packages.source = Some(s.source);
        let missing: Vec<String> = build_packages().into_iter().filter(|p| !s.has(p)).collect();
        if missing.is_empty() {
            packages.state = ToolState::Ok;
            packages.detail = "installed".into();
            packages.version = Some(format!("android-{COMPILE_SDK}"));
        } else if !s.licence_accepted(SDK_LICENCE) {
            packages.state = ToolState::Licence;
            packages.detail = format!(
                "Accept the SDK licence, then Mosim installs {}",
                missing.join(", ")
            );
        } else {
            packages.detail = format!("missing {}", missing.join(", "));
        }
    } else {
        packages.detail = "installed with the SDK tools".into();
    }
    if !(jdk_ok && tools_ok) && packages.state == ToolState::Missing {
        packages.detail = format!("{} (after the JDK and SDK tools)", packages.detail);
    }
    out.push(packages);

    let mut emu = row(
        "android-emulator",
        "Emulator",
        &format!("emulator, Android {COMPILE_SDK} image ({})", abi()),
    );
    emu.optional = true;
    emu.size = Some("~1.5 GB".into());
    emu.after = vec!["android-packages".into()];
    if let Some(s) = &sdk {
        let missing: Vec<String> = emulator_packages()
            .into_iter()
            .filter(|p| !s.has(p))
            .collect();
        let avds = list_avds(s);
        if missing.is_empty() || (s.emulator().is_file() && !avds.is_empty()) {
            emu.state = ToolState::Ok;
            emu.path = Some(s.emulator().display().to_string());
            emu.source = Some(s.source);
            emu.detail = if avds.is_empty() {
                "No virtual device yet: Install creates one".into()
            } else {
                format!("virtual devices: {}", avds.join(", "))
            };
            if avds.is_empty() {
                emu.state = ToolState::Missing;
            }
        } else {
            emu.detail = format!(
                "Only to run without a phone: installs {} and makes a virtual phone",
                missing.join(", ")
            );
        }
    } else {
        emu.detail = "Only to run without a phone".into();
    }
    if emu.state == ToolState::Missing
        && sdk
            .as_ref()
            .is_some_and(|s| s.cmdline("sdkmanager").is_some() && !s.licence_accepted(SDK_LICENCE))
    {
        emu.state = ToolState::Licence;
    }
    out.push(emu);

    let mut mirror = row("scrcpy", "Mirror (scrcpy)", "scrcpy 2 or newer");
    mirror.optional = true;
    mirror.size = Some("~10 MB".into());
    match scrcpy() {
        Some((path, source)) => {
            mirror.state = ToolState::Ok;
            mirror.version = scrcpy_version(&path);
            mirror.path = Some(path.display().to_string());
            mirror.source = Some(source);
            mirror.detail = "shows the phone's screen on this computer".into();
        }
        None => mirror.detail = "Only for Mirror: shows the phone's screen on this computer".into(),
    }
    out.push(mirror);
    out
}

fn cmdline_version(root: &Path) -> Option<String> {
    let text = std::fs::read_to_string(root.join("cmdline-tools/latest/source.properties")).ok()?;
    text.lines()
        .find_map(|l| l.strip_prefix("Pkg.Revision="))
        .map(str::to_owned)
}

/// AVD names (`emulator -list-avds`).
#[must_use]
pub fn list_avds(sdk: &Sdk) -> Vec<String> {
    let emulator = sdk.emulator();
    if !emulator.is_file() {
        return Vec::new();
    }
    toolchain::cached(&format!("android.avds:{}", sdk.root.display()), || {
        Command::new(&emulator)
            .arg("-list-avds")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty() && !l.starts_with("INFO") && !l.contains(' '))
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    })
}

#[must_use]
pub fn scrcpy() -> Option<(PathBuf, ToolSource)> {
    if let Some(l) = toolchain::remembered("scrcpy") {
        let bin = if l.path.is_dir() {
            l.path.join(exe("scrcpy"))
        } else {
            l.path.clone()
        };
        if bin.is_file() {
            return Some((bin, l.source));
        }
    }
    let managed = toolchain::managed_dir().join("scrcpy").join(exe("scrcpy"));
    if managed.is_file() {
        return Some((managed, ToolSource::Managed));
    }
    which::which(exe("scrcpy"))
        .ok()
        .map(|p| (p, ToolSource::System))
}

fn scrcpy_version(path: &Path) -> Option<String> {
    let out = Command::new(path)
        .arg("--version")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    toolchain::first_version(&String::from_utf8_lossy(&out.stdout))
}

// ---------------------------------------------------------------------------------------------
// Install plans

fn curl_text(url: &str) -> Result<String> {
    let out = Command::new("curl")
        .args(["-sL", "--fail", "--max-time", "30", url])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| Error::Invalid(format!("curl: {e}")))?;
    if !out.status.success() {
        return Err(Error::Invalid(format!(
            "could not reach {url} (are you online?)"
        )));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn downloads() -> PathBuf {
    toolchain::managed_dir().join("downloads")
}

pub fn install_plan(tool: &str) -> Result<InstallPlan> {
    match tool {
        "jdk" => jdk_plan(),
        "android-sdk" => cmdline_tools_plan(),
        "android-packages" => packages_plan(),
        "android-emulator" => emulator_plan(),
        "scrcpy" => scrcpy_plan(),
        "node" => Err(Error::Invalid(
            "Install Node.js from nodejs.org: Mosim can't install it".into(),
        )),
        other => Err(Error::NotFound(format!("tool {other}"))),
    }
}

/// Temurin from the Adoptium API: the archive's link, checksum and size.
fn jdk_plan() -> Result<InstallPlan> {
    let os = if cfg!(target_os = "macos") {
        "mac"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    };
    let arch = if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        "x64"
    };
    let url = format!(
        "https://api.adoptium.net/v3/assets/latest/{JDK_MAJOR}/hotspot?architecture={arch}&image_type=jdk&os={os}&vendor=eclipse"
    );
    let json: serde_json::Value = serde_json::from_str(&curl_text(&url)?)
        .map_err(|e| Error::Invalid(format!("Adoptium's answer: {e}")))?;
    let pkg = &json[0]["binary"]["package"];
    let (Some(link), Some(sum), Some(name)) = (
        pkg["link"].as_str(),
        pkg["checksum"].as_str(),
        pkg["name"].as_str(),
    ) else {
        return Err(Error::Invalid(format!(
            "Adoptium has no JDK {JDK_MAJOR} for {os}/{arch}"
        )));
    };
    let archive = downloads().join(name);
    let into = managed_jdk_dir();
    Ok(InstallPlan {
        tool: "jdk".into(),
        label: format!("JDK {JDK_MAJOR} (Temurin)"),
        steps: vec![
            InstallStep::Download {
                url: link.to_owned(),
                checksum: Checksum::Sha256(sum.to_owned()),
                size: pkg["size"].as_u64(),
                to: archive.clone(),
            },
            InstallStep::Extract {
                archive: archive.clone(),
                into: into.clone(),
                strip: true,
                under: None,
            },
            InstallStep::Remember {
                tool: "jdk".into(),
                path: into,
            },
            InstallStep::Remove { path: archive },
        ],
    })
}

/// One archive of a package in Google's repository XML.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoArchive {
    pub url: String,
    pub sha1: String,
    pub size: Option<u64>,
}

/// The `cmdline-tools;latest` archive for this OS in `repository2-3.xml`.
#[must_use]
pub fn cmdline_archive(xml: &str, os: &str, arch: Option<&str>) -> Option<RepoArchive> {
    let start = xml.find(r#"path="cmdline-tools;latest""#)?;
    let block = &xml[start..];
    let block = &block[..block.find("</remotePackage>").unwrap_or(block.len())];
    let archive_re = regex::Regex::new(r"(?s)<archive>(.*?)</archive>").expect("valid regex");
    let tag = |s: &str, t: &str| -> Option<String> {
        let open = format!("<{t}");
        let i = s.find(&open)?;
        let rest = &s[i..];
        let gt = rest.find('>')?;
        let end = rest.find(&format!("</{t}>"))?;
        Some(rest[gt + 1..end].trim().to_owned())
    };
    archive_re.captures_iter(block).find_map(|c| {
        let a = &c[1];
        if tag(a, "host-os")? != os {
            return None;
        }
        let url = tag(a, "url")?;
        if let Some(arch) = arch {
            if !url.contains(arch) {
                return None;
            }
        }
        Some(RepoArchive {
            sha1: tag(a, "checksum")?,
            size: tag(a, "size").and_then(|s| s.parse().ok()),
            url: format!("https://dl.google.com/android/repository/{url}"),
        })
    })
}

fn cmdline_tools_plan() -> Result<InstallPlan> {
    let xml = curl_text("https://dl.google.com/android/repository/repository2-3.xml")?;
    let (os, arch) = if cfg!(target_os = "macos") {
        (
            "macosx",
            Some(if cfg!(target_arch = "aarch64") {
                "mac_arm64"
            } else {
                "mac_x86_64"
            }),
        )
    } else if cfg!(windows) {
        ("windows", None)
    } else {
        ("linux", None)
    };
    let found = cmdline_archive(&xml, os, arch)
        .or_else(|| cmdline_archive(&xml, os, None))
        .ok_or_else(|| {
            Error::Invalid("Google's repository has no command-line tools for this OS".into())
        })?;
    let sdk = sdk_or_managed();
    let archive = downloads().join(
        found
            .url
            .rsplit('/')
            .next()
            .unwrap_or("commandlinetools.zip"),
    );
    let mut steps = vec![
        InstallStep::Download {
            url: found.url.clone(),
            checksum: Checksum::Sha1(found.sha1),
            size: found.size,
            to: archive.clone(),
        },
        InstallStep::Extract {
            archive: archive.clone(),
            into: sdk.root.join("cmdline-tools"),
            strip: true,
            under: Some("latest".into()),
        },
    ];
    if sdk.source == ToolSource::Managed {
        steps.push(InstallStep::Remember {
            tool: "android-sdk".into(),
            path: sdk.root.clone(),
        });
    }
    steps.push(InstallStep::Remove { path: archive });
    Ok(InstallPlan {
        tool: "android-sdk".into(),
        label: "Android SDK command-line tools".into(),
        steps,
    })
}

fn sdkmanager_step(sdk: &Sdk, label: &str, packages: &[String]) -> Result<InstallStep> {
    let manager = sdk
        .cmdline("sdkmanager")
        .ok_or_else(|| Error::Invalid("install the SDK tools first (sdkmanager)".into()))?;
    let mut args = vec![
        format!("--sdk_root={}", sdk.root.display()),
        "--install".into(),
    ];
    args.extend(packages.iter().cloned());
    Ok(InstallStep::Run {
        label: label.to_owned(),
        program: manager,
        args,
        env: env(),
        stdin: None,
    })
}

fn packages_plan() -> Result<InstallPlan> {
    let sdk = sdk().ok_or_else(|| Error::Invalid("install the SDK tools first".into()))?;
    if !sdk.licence_accepted(SDK_LICENCE) {
        return Err(Error::Invalid(
            "accept the Android SDK licence first (Licences…)".into(),
        ));
    }
    let missing: Vec<String> = build_packages()
        .into_iter()
        .filter(|p| !sdk.has(p))
        .collect();
    let steps = if missing.is_empty() {
        Vec::new()
    } else {
        vec![sdkmanager_step(&sdk, "SDK packages", &missing)?]
    };
    Ok(InstallPlan {
        tool: "android-packages".into(),
        label: "Android SDK packages".into(),
        steps,
    })
}

/// The virtual phone Mosim makes.
pub const AVD_NAME: &str = "Mosim_Phone";

fn emulator_plan() -> Result<InstallPlan> {
    let sdk = sdk().ok_or_else(|| Error::Invalid("install the SDK tools first".into()))?;
    if !sdk.licence_accepted(SDK_LICENCE) {
        return Err(Error::Invalid(
            "accept the Android SDK licence first (Licences…)".into(),
        ));
    }
    let missing: Vec<String> = emulator_packages()
        .into_iter()
        .filter(|p| !sdk.has(p))
        .collect();
    let mut steps = Vec::new();
    if !missing.is_empty() {
        steps.push(sdkmanager_step(
            &sdk,
            "Emulator and system image",
            &missing,
        )?);
    }
    if list_avds(&sdk).is_empty() {
        let avdmanager = sdk
            .cmdline("avdmanager")
            .ok_or_else(|| Error::Invalid("install the SDK tools first (avdmanager)".into()))?;
        steps.push(InstallStep::Run {
            label: "Create a virtual phone".into(),
            program: avdmanager,
            args: vec![
                "create".into(),
                "avd".into(),
                "--name".into(),
                AVD_NAME.into(),
                "--package".into(),
                system_image(),
                "--device".into(),
                "pixel_7".into(),
            ],
            env: env(),
            // "Do you wish to create a custom hardware profile? [no]"
            stdin: Some("no\n".into()),
        });
    }
    Ok(InstallPlan {
        tool: "android-emulator".into(),
        label: "Android emulator".into(),
        steps,
    })
}

/// scrcpy's latest release on GitHub: the asset for this OS and its sha256 digest.
fn scrcpy_plan() -> Result<InstallPlan> {
    let json: serde_json::Value = serde_json::from_str(&curl_text(
        "https://api.github.com/repos/Genymobile/scrcpy/releases/latest",
    )?)
    .map_err(|e| Error::Invalid(format!("GitHub's answer: {e}")))?;
    let want = if cfg!(target_os = "macos") {
        if cfg!(target_arch = "aarch64") {
            "macos-aarch64"
        } else {
            "macos-x86_64"
        }
    } else if cfg!(windows) {
        "win64"
    } else {
        "linux-x86_64"
    };
    let asset = json["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| {
            a["name"].as_str().is_some_and(|n| {
                // `.zip` (Windows) or `.tar.gz`: the part after the arch, never an `.exe`.
                n.contains(want)
                    && [".zip", ".tar.gz"].iter().any(|ext| {
                        n.to_ascii_lowercase()
                            .rsplit_once(want)
                            .is_some_and(|(_, rest)| rest.ends_with(ext))
                    })
            })
        })
        .ok_or_else(|| {
            Error::Invalid(format!(
                "scrcpy has no download for {want}: install it with your package manager"
            ))
        })?;
    let name = asset["name"].as_str().unwrap_or("scrcpy.zip");
    let url = asset["browser_download_url"].as_str().unwrap_or_default();
    let checksum = asset["digest"]
        .as_str()
        .and_then(|d| d.strip_prefix("sha256:"))
        .map_or(Checksum::None, |h| Checksum::Sha256(h.to_owned()));
    if checksum == Checksum::None {
        return Err(Error::Invalid(
            "scrcpy's release has no checksum: install it with your package manager".into(),
        ));
    }
    let archive = downloads().join(name);
    let into = toolchain::managed_dir().join("scrcpy");
    Ok(InstallPlan {
        tool: "scrcpy".into(),
        label: "scrcpy".into(),
        steps: vec![
            InstallStep::Download {
                url: url.to_owned(),
                checksum,
                size: asset["size"].as_u64(),
                to: archive.clone(),
            },
            InstallStep::Extract {
                archive: archive.clone(),
                into: into.clone(),
                strip: true,
                under: None,
            },
            InstallStep::Remember {
                tool: "scrcpy".into(),
                path: into,
            },
            InstallStep::Remove { path: archive },
        ],
    })
}

/// Points Mosim at a tool the user has: a JDK home, an SDK root, a scrcpy binary or folder.
pub fn locate(tool: &str, path: &Path) -> Result<()> {
    let ok = match tool {
        "jdk" => {
            java_version(path).is_some() || java_version(&path.join("Contents/Home")).is_some()
        }
        "android-sdk" => {
            path.join("platform-tools").is_dir() || path.join("cmdline-tools").is_dir()
        }
        "scrcpy" => path.is_file() || path.join(exe("scrcpy")).is_file(),
        _ => return Err(Error::Invalid(format!("{tool} can't be located by hand"))),
    };
    if !ok {
        return Err(Error::Invalid(format!(
            "{} doesn't look like {}",
            path.display(),
            match tool {
                "jdk" => "a JDK (no bin/java)",
                "android-sdk" => "an Android SDK (no platform-tools or cmdline-tools)",
                _ => "scrcpy",
            }
        )));
    }
    toolchain::remember(
        tool,
        Some(Located {
            path: path.to_owned(),
            source: ToolSource::User,
        }),
    )
}

// ---------------------------------------------------------------------------------------------
// Licences

/// Runs `sdkmanager --licenses`, answering each prompt with `answer(id)`; returns every licence
/// it showed. The prompts end without a newline, so the output is read as it comes.
fn licence_session(sdk: &Sdk, answer: &dyn Fn(&str) -> bool) -> Result<Vec<Licence>> {
    let manager = sdk
        .cmdline("sdkmanager")
        .ok_or_else(|| Error::Invalid("install the SDK tools first (sdkmanager)".into()))?;
    let mut cmd = Command::new(manager);
    cmd.arg(format!("--sdk_root={}", sdk.root.display()))
        .arg("--licenses")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for (k, v) in env() {
        cmd.env(k, v);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| Error::Invalid(format!("sdkmanager: {e}")))?;
    let mut stdin = child.stdin.take();
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| Error::Invalid("sdkmanager has no output".into()))?;
    let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = stdout.read(&mut buf) {
            if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    let mut text = String::new();
    let mut answered = 0usize;
    let mut out = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(bytes) => text.push_str(&String::from_utf8_lossy(&bytes)),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            return Err(Error::Invalid(
                "sdkmanager didn't finish in 2 minutes".into(),
            ));
        }
        let prompts = text.matches("(y/N)").count();
        while answered < prompts {
            let Some(pipe) = stdin.as_mut() else { break };
            let reply = if answered == 0 && text.contains("Review licenses") {
                // "Review licenses that have not been accepted (y/N)?"
                true
            } else {
                let (lic, _) = parse_licences(&text);
                lic.last().is_some_and(|l| answer(&l.id))
            };
            let _ = pipe.write_all(if reply { b"y\n" } else { b"n\n" });
            let _ = pipe.flush();
            answered += 1;
        }
    }
    drop(stdin);
    let _ = child.wait();
    let (licences, _) = parse_licences(&text);
    out.extend(licences);
    toolchain::clear_cache();
    Ok(out)
}

/// The licences in `sdkmanager --licenses` output: `License <id>:` then the text between the
/// dashed lines. Also returns whether it said every licence is accepted.
#[must_use]
pub fn parse_licences(text: &str) -> (Vec<Licence>, bool) {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(i) = rest.find("License ") {
        let after = &rest[i + "License ".len()..];
        let Some(colon) = after.find(":\n").or_else(|| after.find(":\r\n")) else {
            break;
        };
        let id = after[..colon].trim().to_owned();
        let body = &after[colon..];
        let Some(start) = body.find("----") else {
            break;
        };
        let body = &body[start..];
        let body = &body[body.find('\n').unwrap_or(0)..];
        let Some(end) = body.find("\n----") else {
            break;
        };
        if !id.contains(' ') {
            out.push(Licence {
                id,
                platform: PlatformId::Android,
                text: body[..end].trim().to_owned(),
            });
        }
        rest = &body[end + 1..];
    }
    let all = text.contains("All SDK package licenses accepted");
    (out, all)
}

/// Licences not accepted yet, in full.
pub fn licences() -> Result<Vec<Licence>> {
    let Some(sdk) = sdk() else {
        return Ok(Vec::new());
    };
    licence_session(&sdk, &|_| false)
}

/// Accepts `ids` (the user clicked each), declines the rest; returns the ones still open.
pub fn accept(ids: &[String]) -> Result<Vec<Licence>> {
    let sdk = sdk().ok_or_else(|| Error::Invalid("install the SDK tools first".into()))?;
    let shown = licence_session(&sdk, &|id| ids.iter().any(|i| i == id))?;
    Ok(shown
        .into_iter()
        .filter(|l| !ids.contains(&l.id) && !sdk.licence_accepted(&l.id))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn answers_each_licence_as_clicked() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("cmdline-tools/latest/bin/sdkmanager");
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        std::fs::write(
            &bin,
            r#"#!/bin/sh
root=${1#--sdk_root=}
printf '2 of 2 SDK package licenses not accepted.\nReview licenses that have not been accepted (y/N)? '
read a
[ "$a" = y ] || exit 0
for id in android-sdk-license android-sdk-arm-dbt-license; do
  printf 'License %s:\n---------------------------------------\nText of %s\n---------------------------------------\nAccept? (y/N): ' "$id" "$id"
  read a
  if [ "$a" = y ]; then mkdir -p "$root/licenses"; echo x > "$root/licenses/$id"; fi
done
"#,
        )
        .unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let sdk = Sdk {
            root: dir.path().to_owned(),
            source: ToolSource::User,
        };
        let shown = licence_session(&sdk, &|_| false).unwrap();
        assert_eq!(shown.len(), 2);
        assert_eq!(shown[1].text, "Text of android-sdk-arm-dbt-license");
        assert!(!sdk.licence_accepted(SDK_LICENCE), "reading never accepts");

        licence_session(&sdk, &|id| id == SDK_LICENCE).unwrap();
        assert!(sdk.licence_accepted(SDK_LICENCE));
        assert!(!sdk.licence_accepted("android-sdk-arm-dbt-license"));
    }
}
