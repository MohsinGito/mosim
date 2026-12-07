//! Android devices through `adb` and the emulator: the list (phones on USB and Wi-Fi, running
//! emulators, virtual devices that are off), the Device page's actions, logcat and stats.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::sdk::{self, Sdk};
use crate::devices::{
    ActionCtx, ActionOutcome, Device, DeviceAction, DeviceKind, DeviceState, DeviceStats, LogLevel,
    LogLine,
};
use crate::target::{PlatformId, Target};
use crate::{Error, Result, logs, now_ms};

/// `adb` with the SDK's environment.
pub fn adb() -> Result<Command> {
    let bin = sdk::adb().ok_or_else(|| {
        Error::Invalid("adb isn't installed: install the Android SDK packages in Setup".into())
    })?;
    let mut cmd = Command::new(bin);
    cmd.stdin(Stdio::null());
    Ok(cmd)
}

/// `adb -s <serial> <args>`, its output (stdout and stderr) and success.
pub fn adb_on(serial: &str, args: &[&str]) -> Result<(bool, String)> {
    let out = adb()?
        .arg("-s")
        .arg(serial)
        .args(args)
        .output()
        .map_err(|e| Error::Invalid(format!("adb: {e}")))?;
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    Ok((out.status.success(), text))
}

/// One row of `adb devices -l`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdbDevice {
    pub serial: String,
    pub state: String,
    pub model: Option<String>,
}

#[must_use]
pub fn parse_devices(text: &str) -> Vec<AdbDevice> {
    text.lines()
        .filter(|l| !l.starts_with("List of devices") && !l.starts_with('*'))
        .filter_map(|l| {
            let mut parts = l.split_whitespace();
            let serial = parts.next()?.to_owned();
            let state = parts.next()?.to_owned();
            let model = parts
                .find_map(|p| p.strip_prefix("model:"))
                .map(|m| m.replace('_', " "));
            Some(AdbDevice {
                serial,
                state,
                model,
            })
        })
        .collect()
}

/// What doesn't change while a device stays connected: its name and Android version.
/// A device's name and Android version.
type Info = (String, Option<String>);
static INFO: Mutex<Option<HashMap<String, Info>>> = Mutex::new(None);

fn info(dev: &AdbDevice) -> Info {
    if let Some(found) = INFO
        .lock()
        .expect("adb cache poisoned")
        .as_ref()
        .and_then(|m| m.get(&dev.serial))
    {
        return found.clone();
    }
    let emulator = dev.serial.starts_with("emulator-");
    let name = if emulator {
        adb_on(&dev.serial, &["emu", "avd", "name"])
            .ok()
            .and_then(|(_, t)| t.lines().next().map(|l| l.trim().replace('_', " ")))
            .filter(|n| !n.is_empty() && !n.contains("error"))
    } else {
        None
    }
    .or_else(|| dev.model.clone())
    .unwrap_or_else(|| dev.serial.clone());
    let os = adb_on(
        &dev.serial,
        &["shell", "getprop", "ro.build.version.release"],
    )
    .ok()
    .filter(|(ok, _)| *ok)
    .map(|(_, t)| format!("Android {}", t.trim()))
    .filter(|s| s.len() > "Android ".len());
    let found = (name, os);
    if found.1.is_some() {
        INFO.lock()
            .expect("adb cache poisoned")
            .get_or_insert_with(HashMap::new)
            .insert(dev.serial.clone(), found.clone());
    }
    found
}

/// Emulators being booted by Mosim: AVD name → when.
static BOOTING: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

fn kind_of(serial: &str) -> DeviceKind {
    if serial.starts_with("emulator-") {
        DeviceKind::Emulator
    } else if serial.contains(':') || serial.contains("._adb-tls-connect.") {
        DeviceKind::Wifi
    } else {
        DeviceKind::Usb
    }
}

/// Every Android device: connected ones, then virtual devices that are off.
pub fn devices() -> Vec<Device> {
    let Some(sdk) = sdk::sdk() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Ok(mut cmd) = adb() {
        if let Ok(o) = cmd.args(["devices", "-l"]).stderr(Stdio::null()).output() {
            for dev in parse_devices(&String::from_utf8_lossy(&o.stdout)) {
                let kind = kind_of(&dev.serial);
                let (state, hint) = match dev.state.as_str() {
                    "device" => (DeviceState::Online, None),
                    "unauthorized" => (
                        DeviceState::Unauthorized,
                        Some("Unlock the phone and allow USB debugging for this computer".into()),
                    ),
                    _ if kind == DeviceKind::Emulator => (DeviceState::Booting, None),
                    _ => (
                        DeviceState::Offline,
                        Some("Not answering: reconnect the cable, or pair it again".into()),
                    ),
                };
                let (name, os) = if state == DeviceState::Online {
                    info(&dev)
                } else {
                    (
                        dev.model.clone().unwrap_or_else(|| dev.serial.clone()),
                        None,
                    )
                };
                out.push(Device {
                    id: format!("android:{}", dev.serial),
                    platform: PlatformId::Android,
                    name,
                    kind,
                    state,
                    os,
                    hint,
                });
            }
        }
    }
    let running: Vec<String> = out
        .iter()
        .filter(|d| d.kind == DeviceKind::Emulator)
        .map(|d| d.name.replace(' ', "_"))
        .collect();
    let booting = BOOTING
        .lock()
        .expect("adb cache poisoned")
        .clone()
        .unwrap_or_default();
    for avd in sdk::list_avds(&sdk) {
        if running.contains(&avd) {
            continue;
        }
        let is_booting = booting
            .get(&avd)
            .is_some_and(|at| at.elapsed() < Duration::from_secs(180));
        out.push(Device {
            id: format!("avd:{avd}"),
            platform: PlatformId::Android,
            name: avd.replace('_', " "),
            kind: DeviceKind::Virtual,
            state: if is_booting {
                DeviceState::Booting
            } else {
                DeviceState::Off
            },
            os: avd_os(&avd),
            hint: None,
        });
    }
    out
}

/// `Android 36` from the AVD's `config.ini` image path.
fn avd_os(avd: &str) -> Option<String> {
    let home = std::env::var_os("ANDROID_AVD_HOME")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join(".android/avd")))?;
    let text = std::fs::read_to_string(home.join(format!("{avd}.avd/config.ini"))).ok()?;
    text.lines()
        .find_map(|l| l.strip_prefix("image.sysdir.1="))
        .and_then(|p| p.split('/').find_map(|s| s.strip_prefix("android-")))
        .map(|v| format!("Android {v}"))
}

/// Starts an emulator in the background (it outlives Mosim, like one started by hand).
pub fn boot(sdk: &Sdk, avd: &str) -> Result<()> {
    let emulator = sdk.emulator();
    if !emulator.is_file() {
        return Err(Error::Invalid(
            "the emulator isn't installed (Setup › Emulator)".into(),
        ));
    }
    let mut cmd = Command::new(emulator);
    cmd.args(["-avd", avd, "-netdelay", "none", "-netspeed", "full"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for (k, v) in sdk::env() {
        cmd.env(k, v);
    }
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    cmd.spawn()
        .map_err(|e| Error::Invalid(format!("emulator: {e}")))?;
    BOOTING
        .lock()
        .expect("adb cache poisoned")
        .get_or_insert_with(HashMap::new)
        .insert(avd.to_owned(), Instant::now());
    Ok(())
}

/// Waits until the AVD is running and booted; returns its serial.
pub fn wait_booted(avd: &str, line: &mut dyn FnMut(&str), timeout: Duration) -> Result<String> {
    let start = Instant::now();
    let mut said = false;
    while start.elapsed() < timeout {
        let serial = devices().into_iter().find_map(|d| {
            (d.kind == DeviceKind::Emulator && d.name.replace(' ', "_") == avd)
                .then(|| d.handle().to_owned())
        });
        if let Some(serial) = serial {
            let booted = adb_on(&serial, &["shell", "getprop", "sys.boot_completed"])
                .is_ok_and(|(_, t)| t.trim() == "1");
            // The package manager answers a little after boot; installing before it does is
            // lost when adb reconnects to the fresh emulator.
            let ready = booted
                && adb_on(&serial, &["shell", "pm", "path", "android"])
                    .is_ok_and(|(ok, t)| ok && t.contains("package:"));
            if ready {
                if let Some(m) = BOOTING.lock().expect("adb cache poisoned").as_mut() {
                    m.remove(avd);
                }
                std::thread::sleep(Duration::from_secs(3));
                line(&format!("{avd} is up ({serial})"));
                return Ok(serial);
            }
        }
        if !said {
            line(&format!("Waiting for {avd} to boot…"));
            said = true;
        }
        std::thread::sleep(Duration::from_secs(2));
    }
    Err(Error::Invalid(format!(
        "{avd} didn't boot in {} s",
        timeout.as_secs()
    )))
}

/// Installs an APK; an app signed with another key is uninstalled first (its data goes).
pub fn install(serial: &str, apk: &Path, app_id: &str, line: &mut dyn FnMut(&str)) -> Result<()> {
    for attempt in 0..2 {
        install_once(serial, apk, app_id, line)?;
        if installed(serial, app_id) {
            return Ok(());
        }
        if attempt == 0 {
            line(
                "adb said Success but the app isn't there (the device reconnected): installing again",
            );
            std::thread::sleep(Duration::from_secs(2));
        }
    }
    Err(Error::Invalid(format!(
        "{app_id} didn't stay installed: is the device still connected?"
    )))
}

/// Whether the app is installed (`pm path`).
#[must_use]
pub fn installed(serial: &str, app_id: &str) -> bool {
    adb_on(serial, &["shell", "pm", "path", app_id]).is_ok_and(|(_, t)| t.contains("package:"))
}

fn install_once(serial: &str, apk: &Path, app_id: &str, line: &mut dyn FnMut(&str)) -> Result<()> {
    let apk_s = apk.display().to_string();
    let (ok, text) = adb_on(serial, &["install", "-r", "-t", &apk_s])?;
    for l in text.lines().filter(|l| !l.trim().is_empty()) {
        line(l);
    }
    if ok && !text.contains("Failure") {
        return Ok(());
    }
    if text.contains("INSTALL_FAILED_UPDATE_INCOMPATIBLE")
        || text.contains("signatures do not match")
    {
        line(&format!(
            "{app_id} on the device is signed with another key: uninstalling it first"
        ));
        let _ = adb_on(serial, &["uninstall", app_id]);
        let (ok, text) = adb_on(serial, &["install", "-r", "-t", &apk_s])?;
        for l in text.lines().filter(|l| !l.trim().is_empty()) {
            line(l);
        }
        if ok && !text.contains("Failure") {
            return Ok(());
        }
    }
    Err(Error::Invalid(
        text.lines()
            .find(|l| l.contains("Failure") || l.contains("error"))
            .unwrap_or("adb install failed")
            .trim()
            .to_owned(),
    ))
}

pub fn launch(serial: &str, app_id: &str) -> Result<()> {
    match launch_once(serial, app_id) {
        Err(_) if installed(serial, app_id) => {
            std::thread::sleep(Duration::from_secs(2));
            launch_once(serial, app_id)
        }
        other => other,
    }
}

fn launch_once(serial: &str, app_id: &str) -> Result<()> {
    let _ = adb_on(serial, &["shell", "am", "force-stop", app_id]);
    let (ok, text) = adb_on(
        serial,
        &[
            "shell",
            "monkey",
            "-p",
            app_id,
            "-c",
            "android.intent.category.LAUNCHER",
            "1",
        ],
    )?;
    if ok && !text.contains("No activities found") {
        Ok(())
    } else {
        Err(Error::Invalid(format!(
            "{app_id} isn't installed on the device: Install it first"
        )))
    }
}

/// Maps a port on the device to one on this computer, and checks it took.
pub fn reverse(serial: &str, device: u16, host: u16) -> Result<()> {
    let (d, h) = (format!("tcp:{device}"), format!("tcp:{host}"));
    let mut last = String::new();
    for _ in 0..3 {
        let (ok, text) = adb_on(serial, &["reverse", &d, &h])?;
        let listed = adb_on(serial, &["reverse", "--list"])
            .is_ok_and(|(_, l)| l.lines().any(|x| x.contains(&d) && x.contains(&h)));
        if ok && listed {
            return Ok(());
        }
        text.trim().clone_into(&mut last);
        std::thread::sleep(Duration::from_secs(1));
    }
    Err(Error::Invalid(format!(
        "adb reverse {d} {h} didn't hold: {last}"
    )))
}

/// The app's process id on the device.
#[must_use]
pub fn pid(serial: &str, app_id: &str) -> Option<String> {
    let (ok, text) = adb_on(serial, &["shell", "pidof", "-s", app_id]).ok()?;
    let pid = text.trim();
    (ok && !pid.is_empty() && pid.bytes().all(|b| b.is_ascii_digit())).then(|| pid.to_owned())
}

fn app_id(target: Option<&Target>) -> Result<String> {
    target
        .and_then(|t| t.identity.app_id.clone())
        .ok_or_else(|| Error::Invalid("the target has no app id (Settings › Identity)".into()))
}

fn serial_of(device: &Device) -> Result<&str> {
    if device.kind == DeviceKind::Virtual {
        return Err(Error::Invalid(format!(
            "{} is off: boot it first",
            device.name
        )));
    }
    Ok(device.handle())
}

/// What the Device page's buttons do on Android.
#[allow(clippy::too_many_lines)]
pub fn action(ctx: &ActionCtx<'_>, action: DeviceAction) -> Result<ActionOutcome> {
    let device = ctx.device;
    if action == DeviceAction::Boot {
        let sdk = sdk::sdk().ok_or_else(|| Error::Invalid("no Android SDK".into()))?;
        if device.kind != DeviceKind::Virtual {
            return Ok(ActionOutcome::said(format!(
                "{} is already on",
                device.name
            )));
        }
        boot(&sdk, device.handle())?;
        return Ok(ActionOutcome::said(format!("Booting {}…", device.name)));
    }
    let serial = serial_of(device)?;
    match action {
        DeviceAction::Boot => unreachable!(),
        DeviceAction::Launch | DeviceAction::Restart => {
            let id = app_id(ctx.target)?;
            launch(serial, &id)?;
            Ok(ActionOutcome::said(format!("Started {id}")))
        }
        DeviceAction::Stop => {
            let id = app_id(ctx.target)?;
            adb_on(serial, &["shell", "am", "force-stop", &id])?;
            Ok(ActionOutcome::said(format!("Stopped {id}")))
        }
        DeviceAction::Install => {
            let id = app_id(ctx.target)?;
            let apk = ctx
                .artifact
                .filter(|p| p.extension().is_some_and(|e| e == "apk"))
                .ok_or_else(|| {
                    Error::Invalid("no APK to install: build with Run (it makes one)".into())
                })?;
            let mut lines = Vec::new();
            install(serial, apk, &id, &mut |l| lines.push(l.to_owned()))?;
            Ok(ActionOutcome::said(format!("Installed {}", file_name(apk))))
        }
        DeviceAction::Uninstall => {
            let id = app_id(ctx.target)?;
            let (_, text) = adb_on(serial, &["uninstall", &id])?;
            Ok(ActionOutcome::said(if text.contains("Success") {
                format!("Uninstalled {id}")
            } else {
                format!("{id} wasn't installed")
            }))
        }
        DeviceAction::Clear => {
            let id = app_id(ctx.target)?;
            adb_on(serial, &["shell", "pm", "clear", &id])?;
            Ok(ActionOutcome::said(format!("Cleared {id}'s data")))
        }
        DeviceAction::Shot => {
            std::fs::create_dir_all(ctx.media_dir)
                .map_err(|e| Error::io(ctx.media_dir.display().to_string(), e))?;
            let dest = ctx
                .media_dir
                .join(crate::devices::capture_name(device, "png"));
            let out = adb()?
                .args(["-s", serial, "exec-out", "screencap", "-p"])
                .output()
                .map_err(|e| Error::Invalid(format!("adb: {e}")))?;
            if !out.status.success() || !out.stdout.starts_with(b"\x89PNG") {
                return Err(Error::Invalid(
                    "the device didn't return a screenshot".into(),
                ));
            }
            std::fs::write(&dest, &out.stdout)
                .map_err(|e| Error::io(dest.display().to_string(), e))?;
            Ok(ActionOutcome {
                message: format!("Saved {}", file_name(&dest)),
                file: Some(dest),
                child: None,
            })
        }
        DeviceAction::Record => {
            let _ = adb_on(serial, &["shell", "rm", "-f", RECORDING]);
            let child = adb()?
                .args([
                    "-s",
                    serial,
                    "shell",
                    "screenrecord",
                    "--time-limit",
                    "180",
                    RECORDING,
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| Error::Invalid(format!("adb: {e}")))?;
            Ok(ActionOutcome {
                message: "Recording (3 minutes at most)".into(),
                file: None,
                child: Some(child),
            })
        }
        DeviceAction::StopRecord => {
            let _ = adb_on(serial, &["shell", "pkill", "-INT", "screenrecord"]);
            // screenrecord finishes the file after the signal.
            std::thread::sleep(Duration::from_millis(1500));
            std::fs::create_dir_all(ctx.media_dir)
                .map_err(|e| Error::io(ctx.media_dir.display().to_string(), e))?;
            let dest = ctx
                .media_dir
                .join(crate::devices::capture_name(device, "mp4"));
            let dest_s = dest.display().to_string();
            let (ok, text) = adb_on(serial, &["pull", RECORDING, &dest_s])?;
            let _ = adb_on(serial, &["shell", "rm", "-f", RECORDING]);
            if !ok {
                return Err(Error::Invalid(format!("no recording: {}", text.trim())));
            }
            Ok(ActionOutcome {
                message: format!("Saved {}", file_name(&dest)),
                file: Some(dest),
                child: None,
            })
        }
        DeviceAction::Mirror => {
            let (bin, _) = sdk::scrcpy().ok_or_else(|| {
                Error::Invalid("Mirror needs scrcpy: install it in Setup › Toolchains".into())
            })?;
            let mut cmd = Command::new(bin);
            cmd.args(["-s", serial, "--window-title", &device.name])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            if let Some(adb) = sdk::adb() {
                cmd.env("ADB", adb);
            }
            let child = cmd
                .spawn()
                .map_err(|e| Error::Invalid(format!("scrcpy: {e}")))?;
            Ok(ActionOutcome {
                message: format!("Mirroring {}", device.name),
                file: None,
                child: Some(child),
            })
        }
        DeviceAction::Devtools => {
            // Chrome lists every debuggable WebView on the adb devices it sees.
            crate::devices::open_in_browser("chrome", "chrome://inspect/#devices")
                .map_err(|e| Error::Invalid(format!("Chrome: {e}")))?;
            Ok(ActionOutcome::said(
                "Opened chrome://inspect in Chrome: pick the game's WebView",
            ))
        }
        DeviceAction::Disconnect => {
            let (_, text) = adb()?
                .args(["disconnect", serial])
                .output()
                .map(|o| {
                    (
                        o.status.success(),
                        String::from_utf8_lossy(&o.stdout).into_owned(),
                    )
                })
                .map_err(|e| Error::Invalid(format!("adb: {e}")))?;
            Ok(ActionOutcome::said(text.trim().to_owned()))
        }
    }
}

const RECORDING: &str = "/sdcard/mosim-recording.mp4";

fn file_name(p: &Path) -> String {
    p.file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
}

/// Pairs a phone over Wi-Fi with its pairing code (Developer options › Wireless debugging ›
/// Pair with code), then connects to it.
pub fn pair(host: &str, code: &str, connect: Option<&str>) -> Result<String> {
    let out = adb()?
        .args(["pair", host, code])
        .output()
        .map_err(|e| Error::Invalid(format!("adb: {e}")))?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if !text.contains("Successfully paired") {
        return Err(Error::Invalid(
            text.lines()
                .rfind(|l| !l.trim().is_empty())
                .unwrap_or("pairing failed")
                .trim()
                .to_owned(),
        ));
    }
    if let Some(addr) = connect.filter(|a| !a.is_empty()) {
        let _ = adb()?.args(["connect", addr]).output();
    }
    Ok("Paired: the phone shows up in Devices in a few seconds".into())
}

/// Connects to a phone already paired (its address from Wireless debugging).
pub fn connect(addr: &str) -> Result<String> {
    let out = adb()?
        .args(["connect", addr])
        .output()
        .map_err(|e| Error::Invalid(format!("adb: {e}")))?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    if text.contains("connected to") {
        Ok(text)
    } else {
        Err(Error::Invalid(if text.is_empty() {
            "adb connect failed".into()
        } else {
            text
        }))
    }
}

/// The QR text Android's "Pair device with QR code" reads (`WIFI:T:ADB;S:<name>;P:<code>;;`).
#[must_use]
pub fn qr_text(name: &str, password: &str) -> String {
    format!("WIFI:T:ADB;S:{name};P:{password};;")
}

/// Finds the phone advertising the QR's pairing service and pairs with it (blocking; polls
/// `adb mdns services` for up to `timeout`).
pub fn pair_qr(name: &str, password: &str, timeout: Duration) -> Result<String> {
    let start = Instant::now();
    while start.elapsed() < timeout {
        let out = adb()?.args(["mdns", "services"]).output();
        if let Ok(out) = out {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(addr) = text.lines().find_map(|l| {
                let mut parts = l.split_whitespace();
                let service = parts.next()?;
                let kind = parts.next()?;
                let addr = parts.next()?;
                (service == name && kind.contains("_adb-tls-pairing")).then(|| addr.to_owned())
            }) {
                return pair(&addr, password, None);
            }
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    Err(Error::Invalid(
        "No phone scanned the code: on the phone, open Developer options › Wireless debugging › Pair device with QR code".into(),
    ))
}

/// `logcat` for the app's process, or `None` while the app isn't running.
#[must_use]
pub fn follow(device: &Device, target: &Target) -> Option<crate::platform::LogFollow> {
    if device.kind == DeviceKind::Virtual || device.state != DeviceState::Online {
        return None;
    }
    let app = target.identity.app_id.as_deref()?;
    let serial = device.handle();
    let pid = pid(serial, app)?;
    let mut cmd = adb().ok()?;
    cmd.args([
        "-s",
        serial,
        "logcat",
        "-v",
        "threadtime",
        "-v",
        "epoch",
        "--pid",
        &pid,
    ]);
    Some(crate::platform::LogFollow { cmd, key: pid })
}

/// One `logcat -v threadtime -v epoch` line:
/// `1731067264.112  1234  1250 I Capacitor/Console: File: … - Line 3 - Msg: hi`.
#[must_use]
pub fn parse_log(line: &str) -> Option<LogLine> {
    let mut rest = line.trim_start();
    let take = |rest: &mut &str| -> Option<String> {
        let s = rest.trim_start();
        let end = s.find(char::is_whitespace)?;
        let word = s[..end].to_owned();
        *rest = &s[end..];
        Some(word)
    };
    let first = take(&mut rest)?;
    // Dates (`11-08 12:01:04.112`) come in two words; epoch seconds in one.
    #[allow(clippy::cast_precision_loss)]
    let time = if first.contains('-') {
        take(&mut rest)?;
        now_ms() as f64
    } else {
        first.parse::<f64>().ok()? * 1000.0
    };
    let _pid = take(&mut rest)?;
    let _tid = take(&mut rest)?;
    let level = take(&mut rest)?;
    if level.len() != 1 {
        return None;
    }
    let rest = rest.trim_start();
    let (tag, text) = rest
        .split_once(": ")
        .unwrap_or((rest.trim_end_matches(':'), ""));
    let tag = tag.trim().to_owned();
    let mut level = LogLevel::parse(&level);
    // The page's console (Capacitor prints it); `chromium` is the WebView itself.
    let game = matches!(tag.as_str(), "Capacitor/Console" | "Console");
    let webview = tag == "chromium" || tag.starts_with("cr_");
    let (text, frames) = match logs::capacitor_console(text) {
        Some((msg, frame)) => {
            let mut frames = logs::parse_frames(&msg);
            if frames.is_empty() {
                frames.extend(frame);
            }
            (msg, frames)
        }
        None => (text.to_owned(), logs::parse_frames(text)),
    };
    if game && level == LogLevel::Info && text.contains("Uncaught") {
        level = LogLevel::Error;
    }
    Some(LogLine {
        seq: 0,
        time,
        level,
        source: if game {
            "game"
        } else if webview {
            "webview"
        } else {
            "android"
        }
        .into(),
        tag: Some(tag),
        text,
        frames,
    })
}

/// Memory, battery and thermal state from `dumpsys`.
#[must_use]
pub fn stats(device: &Device, target: &Target) -> DeviceStats {
    let mut stats = DeviceStats::default();
    if device.state != DeviceState::Online || device.kind == DeviceKind::Virtual {
        return stats;
    }
    let serial = device.handle();
    if let Some(app) = &target.identity.app_id {
        if let Ok((_, text)) = adb_on(serial, &["shell", "dumpsys", "meminfo", app]) {
            stats.memory_mb = parse_meminfo(&text);
        }
    }
    if let Ok((_, text)) = adb_on(serial, &["shell", "dumpsys", "battery"]) {
        let field = |key: &str| {
            text.lines()
                .find_map(|l| l.trim().strip_prefix(key))
                .and_then(|v| v.trim().parse::<f64>().ok())
        };
        stats.battery = field("level:");
        stats.battery_temp_c = field("temperature:").map(|t| t / 10.0);
    }
    if let Ok((_, text)) = adb_on(serial, &["shell", "dumpsys", "thermalservice"]) {
        stats.thermal = text
            .lines()
            .find_map(|l| l.trim().strip_prefix("Thermal Status:"))
            .and_then(|v| v.trim().parse::<u8>().ok())
            .map(|s| {
                [
                    "none",
                    "light",
                    "moderate",
                    "severe",
                    "critical",
                    "emergency",
                    "shutdown",
                ]
                .get(usize::from(s))
                .copied()
                .unwrap_or("unknown")
                .to_owned()
            });
    }
    stats
}

/// `TOTAL PSS:   123456` (newer) or the `TOTAL` row's first number, in KB → MB.
#[must_use]
pub fn parse_meminfo(text: &str) -> Option<f64> {
    let kb = text.lines().find_map(|l| {
        let t = l.trim();
        if let Some(v) = t.strip_prefix("TOTAL PSS:") {
            return v.split_whitespace().next()?.parse::<f64>().ok();
        }
        let v = t.strip_prefix("TOTAL")?;
        if v.starts_with(':') || v.starts_with(' ') {
            return v
                .trim_start_matches(':')
                .split_whitespace()
                .next()?
                .parse::<f64>()
                .ok();
        }
        None
    })?;
    Some((kb / 1024.0 * 10.0).round() / 10.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_logcat() {
        let l = parse_log("1731067264.112  4321  4321 E Capacitor/Console: File: http://localhost:5173/src/shop.ts?t=1 - Line 118 - Msg: Uncaught TypeError: reward is undefined").unwrap();
        assert_eq!(l.level, LogLevel::Error);
        assert_eq!(l.source, "game");
        assert_eq!(l.text, "Uncaught TypeError: reward is undefined");
        assert_eq!(l.frames[0].line, 118);
        assert!((l.time - 1_731_067_264_112.0).abs() < 1.0);

        let l = parse_log("11-08 12:01:04.112  1234  1250 W ActivityManager: slow").unwrap();
        assert_eq!(l.level, LogLevel::Warn);
        assert_eq!(l.source, "android");
        assert_eq!(l.tag.as_deref(), Some("ActivityManager"));
        assert!(parse_log("--------- beginning of main").is_none());
    }
}
