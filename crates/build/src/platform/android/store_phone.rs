//! The store phone (intake, doc 21): a virtual Android phone on a Google Play image, for studying
//! games whose art and data download only after they open. Mosim's own phone ([`sdk::AVD_NAME`])
//! runs a debug image with root, which games with anti-cheat refuse to run on; this one is a
//! plain store build. It is made once (the image, then the phone, with room for big games),
//! opens in a window so the user can sign in, and what the game downloaded is copied off it.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use super::adb::{self, adb_on};
use super::sdk::{self, Sdk};
use crate::{Error, Result};

/// The store phone's virtual device name.
pub const AVD: &str = "Mosim_Store_Phone";

/// Disk for the game and what it downloads (gacha games take 5–20 GB).
const DATA_SIZE: &str = "32G";

/// The Play image installed when none is: the build target's version.
#[must_use]
pub fn default_image() -> String {
    format!(
        "system-images;android-{};google_apis_playstore;{}",
        sdk::COMPILE_SDK,
        sdk::abi()
    )
}

/// A Google Play image already installed for this machine's ABI (newest first), so a big
/// download is skipped when Android Studio brought one.
#[must_use]
pub fn installed_image(sdk: &Sdk) -> Option<String> {
    let base = sdk.root.join("system-images");
    let mut found: Vec<(String, String)> = std::fs::read_dir(&base)
        .ok()?
        .flatten()
        .filter_map(|v| {
            let version = v.file_name().to_string_lossy().into_owned();
            std::fs::read_dir(v.path()).ok().map(|tags| {
                tags.flatten()
                    .map(|t| t.file_name().to_string_lossy().into_owned())
                    .filter(|t| t.starts_with("google_apis_playstore") && !t.contains("tablet"))
                    .filter(|t| v.path().join(t).join(sdk::abi()).is_dir())
                    .map(|t| (version.clone(), t))
                    .collect::<Vec<_>>()
            })
        })
        .flatten()
        .collect();
    found.sort_by_key(|(v, _)| std::cmp::Reverse(version_key(v)));
    found
        .first()
        .map(|(v, t)| format!("system-images;{v};{t};{}", sdk::abi()))
}

/// `android-36.1` → (36, 1) for sorting.
fn version_key(dir: &str) -> (u32, u32) {
    let v = dir.strip_prefix("android-").unwrap_or(dir);
    let mut parts = v.split(['.', '-']);
    let n = |p: Option<&str>| {
        p.map(|s| s.trim_start_matches(|c: char| !c.is_ascii_digit()))
            .and_then(|s| s.parse().ok())
            .unwrap_or(0)
    };
    (n(parts.next()), n(parts.next()))
}

fn avd_home() -> Option<PathBuf> {
    std::env::var_os("ANDROID_AVD_HOME")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join(".android/avd")))
}

/// Whether the store phone has been made.
#[must_use]
pub fn exists() -> bool {
    avd_home().is_some_and(|h| h.join(format!("{AVD}.avd/config.ini")).is_file())
}

/// Makes the store phone when it isn't made yet: the Play image (when none is installed), then
/// the virtual device with room for a big game and a keyboard the user can type on.
pub fn ensure(line: &mut dyn FnMut(&str)) -> Result<Sdk> {
    let sdk = sdk::sdk().ok_or_else(|| {
        Error::Invalid("the Android SDK isn't installed (Build › Setup installs it)".into())
    })?;
    if !sdk.emulator().is_file() {
        return Err(Error::Invalid(
            "the Android emulator isn't installed (Build › Setup › Emulator)".into(),
        ));
    }
    if exists() {
        return Ok(sdk);
    }
    let image = if let Some(image) = installed_image(&sdk) {
        image
    } else {
        if !sdk.licence_accepted(sdk::SDK_LICENCE) {
            return Err(Error::Invalid(
                "accept the Android SDK licence first (Build › Setup › Licences)".into(),
            ));
        }
        let image = default_image();
        line(&format!("Installing {image} (about 1.5 GB, once)…"));
        let manager = sdk
            .cmdline("sdkmanager")
            .ok_or_else(|| Error::Invalid("install the SDK tools first (sdkmanager)".into()))?;
        let out = Command::new(manager)
            .arg(format!("--sdk_root={}", sdk.root.display()))
            .arg("--install")
            .arg(&image)
            .envs(sdk::env())
            .stdin(Stdio::null())
            .output()
            .map_err(|e| Error::Invalid(format!("sdkmanager: {e}")))?;
        if !out.status.success() {
            return Err(Error::Invalid(format!(
                "sdkmanager couldn't install {image}: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            )));
        }
        image
    };
    line(&format!("Making the store phone on {image}…"));
    let avdmanager = sdk
        .cmdline("avdmanager")
        .ok_or_else(|| Error::Invalid("install the SDK tools first (avdmanager)".into()))?;
    let mut child = Command::new(avdmanager)
        .args(["create", "avd", "--name", AVD, "--package", &image])
        .args(["--device", "pixel_7"])
        .envs(sdk::env())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Error::Invalid(format!("avdmanager: {e}")))?;
    // "Do you wish to create a custom hardware profile? [no]"
    if let Some(mut stdin) = child.stdin.take() {
        let _ = std::io::Write::write_all(&mut stdin, b"no\n");
    }
    let out = child
        .wait_with_output()
        .map_err(|e| Error::Invalid(format!("avdmanager: {e}")))?;
    if !out.status.success() || !exists() {
        return Err(Error::Invalid(format!(
            "avdmanager couldn't make the store phone: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    let config = avd_home()
        .map(|h| h.join(format!("{AVD}.avd/config.ini")))
        .ok_or_else(|| Error::Invalid("no home folder".into()))?;
    let text = std::fs::read_to_string(&config).map_err(|e| Error::Invalid(e.to_string()))?;
    std::fs::write(&config, configured(&text)).map_err(|e| Error::Invalid(e.to_string()))?;
    Ok(sdk)
}

/// The AVD's `config.ini` with room for a big game, more memory and the Mac's keyboard on.
#[must_use]
pub fn configured(config: &str) -> String {
    let set = [
        ("disk.dataPartition.size", DATA_SIZE),
        ("hw.ramSize", "4096"),
        ("hw.keyboard", "yes"),
    ];
    let mut out: Vec<String> = config
        .lines()
        .filter(|l| !set.iter().any(|(k, _)| l.split('=').next() == Some(*k)))
        .map(str::to_owned)
        .collect();
    out.extend(set.iter().map(|(k, v)| format!("{k}={v}")));
    out.join("\n") + "\n"
}

/// The store phone's serial when it is running and booted.
#[must_use]
pub fn running() -> Option<String> {
    adb::devices().into_iter().find_map(|d| {
        (d.kind == crate::devices::DeviceKind::Emulator
            && d.state == crate::devices::DeviceState::Online
            && d.name.replace(' ', "_") == AVD)
            .then(|| d.handle().to_owned())
    })
}

/// Makes the store phone if needed, starts it in a window (when it isn't running) and waits for
/// it to boot. Returns its serial.
pub fn start(line: &mut dyn FnMut(&str)) -> Result<String> {
    let sdk = ensure(line)?;
    if let Some(serial) = running() {
        return Ok(serial);
    }
    line("Starting the store phone…");
    adb::boot(&sdk, AVD)?;
    adb::wait_booted(AVD, line, Duration::from_secs(600))
}

/// The package id an `.xapk` names in its `manifest.json`.
#[must_use]
pub fn bundle_package(bundle: &Path) -> Option<String> {
    let mut zip = zip::ZipArchive::new(std::fs::File::open(bundle).ok()?).ok()?;
    let entry = zip.by_name("manifest.json").ok()?;
    let json: serde_json::Value = serde_json::from_reader(entry).ok()?;
    json.get("package_name")?.as_str().map(str::to_owned)
}

/// The APKs (base and splits) and OBBs to install: an `.apk` as it is, a bundle (`.xapk`,
/// `.apks`) unpacked into `dir`.
pub fn app_parts(input: &Path, dir: &Path) -> Result<(Vec<PathBuf>, Vec<PathBuf>)> {
    let io = |e: std::io::Error| Error::Invalid(e.to_string());
    if input
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("apk"))
    {
        return Ok((vec![input.to_owned()], Vec::new()));
    }
    let mut zip = zip::ZipArchive::new(std::fs::File::open(input).map_err(io)?)
        .map_err(|e| Error::Invalid(format!("{}: {e}", input.display())))?;
    std::fs::create_dir_all(dir).map_err(io)?;
    let (mut apks, mut obbs) = (Vec::new(), Vec::new());
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| Error::Invalid(e.to_string()))?;
        // Only the file name: a bundle's paths never place files outside `dir`.
        let Some(name) = entry
            .enclosed_name()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
        else {
            continue;
        };
        let ext = Path::new(&name)
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase);
        let list = if ext.as_deref() == Some("apk") {
            &mut apks
        } else if ext.as_deref() == Some("obb") {
            &mut obbs
        } else {
            continue;
        };
        let dest = dir.join(&name);
        std::io::copy(&mut entry, &mut std::fs::File::create(&dest).map_err(io)?).map_err(io)?;
        list.push(dest);
    }
    apks.sort();
    if apks.is_empty() {
        return Err(Error::Invalid(format!("{} holds no APK", input.display())));
    }
    Ok((apks, obbs))
}

/// Installs an app made of one or more APKs (base and splits) and pushes its OBBs.
pub fn install(serial: &str, package: &str, apks: &[PathBuf], obbs: &[PathBuf]) -> Result<()> {
    if apks.is_empty() {
        return Err(Error::Invalid("no APK to install".into()));
    }
    let mut args = vec![if apks.len() == 1 {
        "install"
    } else {
        "install-multiple"
    }];
    args.extend(["-r", "-t"]);
    let paths: Vec<String> = apks.iter().map(|p| p.display().to_string()).collect();
    args.extend(paths.iter().map(String::as_str));
    let (ok, text) = adb_on(serial, &args)?;
    if !ok || text.contains("Failure") {
        return Err(Error::Invalid(
            text.lines()
                .find(|l| l.contains("Failure") || l.contains("error"))
                .unwrap_or("adb install failed")
                .trim()
                .to_owned(),
        ));
    }
    for obb in obbs {
        let name = obb.file_name().unwrap_or_default().to_string_lossy();
        let dir = format!("/sdcard/Android/obb/{package}");
        adb_on(serial, &["shell", "mkdir", "-p", &dir])?;
        let (ok, text) = adb_on(
            serial,
            &["push", &obb.display().to_string(), &format!("{dir}/{name}")],
        )?;
        if !ok {
            return Err(Error::Invalid(format!("adb push {name}: {}", text.trim())));
        }
    }
    Ok(())
}

/// Opens the game.
pub fn open(serial: &str, package: &str) -> Result<()> {
    adb::launch(serial, package)
}

/// The folders a game keeps what it downloaded in, on the device.
#[must_use]
pub fn data_dirs(package: &str) -> [String; 2] {
    [
        format!("/sdcard/Android/data/{package}"),
        format!("/sdcard/Android/obb/{package}"),
    ]
}

/// How big a folder on the device is, in bytes (`None` when it isn't there).
#[must_use]
pub fn size_on(serial: &str, dir: &str) -> Option<u64> {
    let (ok, text) = adb_on(serial, &["shell", "du", "-sk", dir]).ok()?;
    if !ok {
        return None;
    }
    text.split_whitespace()
        .next()?
        .parse::<u64>()
        .ok()
        .map(|k| k * 1024)
}

/// Copies what the game downloaded (`Android/data/<package>` and `Android/obb/<package>`) into
/// `out/data/` and `out/obb/`. Returns the bytes on the device it copied.
pub fn pull(serial: &str, package: &str, out: &Path, line: &mut dyn FnMut(&str)) -> Result<u64> {
    let mut total = 0;
    for (dir, name) in data_dirs(package).iter().zip(["data", "obb"]) {
        let Some(bytes) = size_on(serial, dir) else {
            continue;
        };
        let dest = out.join(name);
        let _ = std::fs::remove_dir_all(&dest);
        std::fs::create_dir_all(&dest).map_err(|e| Error::Invalid(e.to_string()))?;
        line(&format!("Copying {dir} ({} MB)…", bytes / (1024 * 1024)));
        // `adb pull <dir> <dest>` puts the folder's contents in `<dest>/<package>`.
        let (ok, text) = adb_on(serial, &["pull", dir, &dest.display().to_string()])?;
        if !ok {
            return Err(Error::Invalid(format!("adb pull {dir}: {}", text.trim())));
        }
        total += bytes;
    }
    if total == 0 {
        return Err(Error::Invalid(format!(
            "{package} has downloaded nothing on this phone yet (open it, sign in and let it download)"
        )));
    }
    Ok(total)
}
