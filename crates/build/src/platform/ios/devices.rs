//! iOS devices: simulators through `simctl` (on, or off and bootable) and iPhones and iPads
//! through `devicectl` (USB or the network once paired by cable). Run installs and launches the
//! app with its console attached; the app's stdout (the page's console, through Capacitor) is
//! written to a file per device and app that the Device page follows.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use super::xcode;
use crate::builder::Step;
use crate::devices::{
    ActionCtx, ActionOutcome, Device, DeviceAction, DeviceKind, DeviceState, DeviceStats, LogLevel,
    LogLine,
};
use crate::platform::LogFollow;
use crate::target::{PlatformId, Target};
use crate::{Error, Result, logs, now_ms};

/// `sim:<udid>` for simulators, `ios:<udid>` for real devices.
#[must_use]
pub fn is_simulator(device: &Device) -> bool {
    device.id.starts_with("sim:")
}

// ---------------------------------------------------------------------------------------------
// The list

/// Every iOS device: running simulators, iPhones and iPads that are connected, then the newest
/// runtime's simulators that are off.
#[must_use]
pub fn devices() -> Vec<Device> {
    if xcode::xcode().is_none() {
        return Vec::new();
    }
    let mut out = Vec::new();
    if let Ok((true, text)) = xcode::xcrun(&["devicectl", "list", "devices", "-j", "-"]) {
        out.extend(parse_devicectl(json_part(&text)));
    } else if let Some(text) = devicectl_json_file(&["list", "devices"]) {
        // Older devicectl only writes JSON to a file.
        out.extend(parse_devicectl(&text));
    }
    if let Ok((_, text)) = xcode::xcrun(&["simctl", "list", "devices", "available", "-j"]) {
        let mut sims = parse_simctl(&text);
        sims.sort_by_key(|d| d.kind != DeviceKind::Emulator);
        out.extend(sims);
    }
    out
}

/// The JSON object in output that may have log lines around it.
fn json_part(text: &str) -> &str {
    match (text.find('{'), text.rfind('}')) {
        (Some(a), Some(b)) if b > a => &text[a..=b],
        _ => text,
    }
}

/// Runs `devicectl <args> -j <tmp>` and returns the JSON file's text.
fn devicectl_json_file(args: &[&str]) -> Option<String> {
    let path = std::env::temp_dir().join(format!(
        "mosim-devicectl-{}-{}.json",
        std::process::id(),
        now_ms()
    ));
    let mut all: Vec<&str> = vec!["devicectl"];
    all.extend_from_slice(args);
    let p = path.display().to_string();
    all.extend_from_slice(&["-j", &p]);
    let ok = xcode::xcrun(&all).is_ok_and(|(ok, _)| ok);
    let text = std::fs::read_to_string(&path).ok();
    let _ = std::fs::remove_file(&path);
    text.filter(|_| ok)
}

/// `simctl list devices available -j`: running simulators (every runtime) and the newest iOS
/// runtime's simulators that are off.
#[must_use]
pub fn parse_simctl(text: &str) -> Vec<Device> {
    let json: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let Some(runtimes) = json["devices"].as_object() else {
        return Vec::new();
    };
    // `com.apple.CoreSimulator.SimRuntime.iOS-26-5` → (26, 5).
    let version = |key: &str| -> Option<Vec<u32>> {
        let v = key.rsplit('.').next()?.strip_prefix("iOS-")?;
        Some(v.split('-').filter_map(|p| p.parse().ok()).collect())
    };
    let newest = runtimes.keys().filter_map(|k| version(k)).max();
    let mut out = Vec::new();
    for (key, list) in runtimes {
        let Some(v) = version(key) else {
            continue;
        };
        let os = format!(
            "iOS {}",
            v.iter().map(u32::to_string).collect::<Vec<_>>().join(".")
        );
        for sim in list.as_array().into_iter().flatten() {
            if sim["isAvailable"].as_bool() == Some(false) {
                continue;
            }
            let (Some(udid), Some(name)) = (sim["udid"].as_str(), sim["name"].as_str()) else {
                continue;
            };
            let (kind, state) = match sim["state"].as_str() {
                Some("Booted") => (DeviceKind::Emulator, DeviceState::Online),
                Some("Booting") => (DeviceKind::Emulator, DeviceState::Booting),
                _ if newest.as_ref() == Some(&v) => (DeviceKind::Virtual, DeviceState::Off),
                _ => continue,
            };
            out.push(Device {
                id: format!("sim:{udid}"),
                platform: PlatformId::Ios,
                name: name.to_owned(),
                kind,
                state,
                os: Some(os.clone()),
                hint: None,
            });
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// `devicectl list devices` JSON: real iPhones and iPads that are connected (simulators come
/// from `simctl`).
#[must_use]
pub fn parse_devicectl(text: &str) -> Vec<Device> {
    let json: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let mut out = Vec::new();
    for d in json["result"]["devices"].as_array().into_iter().flatten() {
        let hw = &d["hardwareProperties"];
        let props = &d["deviceProperties"];
        let conn = &d["connectionProperties"];
        if hw["reality"].as_str() != Some("physical")
            || !matches!(hw["platform"].as_str(), Some("iOS" | "iPadOS"))
        {
            continue;
        }
        let tunnel = conn["tunnelState"].as_str().unwrap_or("");
        let transport = conn["transportType"].as_str().unwrap_or("");
        if tunnel == "unavailable" || transport.is_empty() {
            continue;
        }
        let Some(udid) = hw["udid"].as_str().or_else(|| d["identifier"].as_str()) else {
            continue;
        };
        let name = props["name"]
            .as_str()
            .or_else(|| hw["marketingName"].as_str())
            .unwrap_or("iPhone");
        let kind = if transport == "wired" {
            DeviceKind::Usb
        } else {
            DeviceKind::Wifi
        };
        let (state, hint) = if conn["pairingState"].as_str() != Some("paired") {
            (
                DeviceState::Unauthorized,
                Some("Unlock the iPhone and tap Trust This Computer".to_owned()),
            )
        } else if props["developerModeStatus"].as_str() == Some("disabled") {
            (
                DeviceState::Unauthorized,
                Some(
                    "Turn on Developer Mode: Settings › Privacy & Security › Developer Mode, then restart the phone"
                        .to_owned(),
                ),
            )
        } else if props["ddiServicesAvailable"].as_bool() == Some(false) && tunnel != "connected" {
            (
                DeviceState::Offline,
                Some("Unlock the iPhone: Xcode is preparing it for development".to_owned()),
            )
        } else {
            (DeviceState::Online, None)
        };
        out.push(Device {
            id: format!("ios:{udid}"),
            platform: PlatformId::Ios,
            name: name.to_owned(),
            kind,
            state,
            os: props["osVersionNumber"]
                .as_str()
                .map(|v| format!("iOS {v}")),
            hint,
        });
    }
    out
}

/// A command whose output changes when simulators boot or iPhones are plugged in: one line per
/// change (the daemon then re-reads the list).
#[must_use]
pub fn watch() -> Option<Command> {
    xcode::xcode()?;
    let mut cmd = xcode::tool("sh");
    cmd.args([
        "-c",
        "p=; while :; do n=$(xcrun simctl list devices booted 2>/dev/null; ioreg -p IOUSB -w0 2>/dev/null | grep -c -E 'iPhone|iPad'); \
         if [ \"$n\" != \"$p\" ]; then echo changed; p=$n; fi; sleep 2; done",
    ]);
    Some(cmd)
}

// ---------------------------------------------------------------------------------------------
// Running the app

fn simctl(args: &[&str]) -> Result<String> {
    let mut all = vec!["simctl"];
    all.extend_from_slice(args);
    let (ok, text) = xcode::xcrun(&all)?;
    if ok {
        Ok(text)
    } else {
        Err(Error::Invalid(format!(
            "simctl {}: {}",
            args.first().unwrap_or(&""),
            last_line(&text)
        )))
    }
}

fn devicectl(args: &[&str]) -> Result<String> {
    let mut all = vec!["devicectl"];
    all.extend_from_slice(args);
    let (ok, text) = xcode::xcrun(&all)?;
    if ok {
        Ok(text)
    } else {
        Err(Error::Invalid(format!(
            "devicectl {}: {}",
            args.get(1).unwrap_or(&""),
            last_line(&text)
        )))
    }
}

fn last_line(text: &str) -> &str {
    text.lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty())
        .unwrap_or("failed")
}

/// Boots a simulator and opens it in the Simulator app.
pub fn boot(udid: &str, line: &mut dyn FnMut(&str)) -> Result<()> {
    if let Err(err) = simctl(&["boot", udid]) {
        // Already booted is fine.
        if !err.to_string().contains("Booted") {
            return Err(err);
        }
    }
    line("waiting for the simulator to finish booting");
    simctl(&["bootstatus", udid, "-b"])?;
    show_simulator(udid);
    Ok(())
}

/// Brings the Simulator app forward on `udid`.
fn show_simulator(udid: &str) {
    let _ = xcode::tool("open")
        .args(["-a", "Simulator", "--args", "-CurrentDeviceUDID", udid])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// `<tmp>/mosim-ios/<device>-<app>.log`: the app's console, written while it runs.
#[must_use]
pub fn console_path(udid: &str, app_id: &str) -> PathBuf {
    std::env::temp_dir()
        .join("mosim-ios")
        .join(format!("{udid}-{app_id}.log"))
}

/// Installs an app on a simulator or a device.
pub fn install(device: &Device, app: &Path) -> Result<()> {
    let path = app.display().to_string();
    if is_simulator(device) {
        simctl(&["install", device.handle(), &path])?;
    } else {
        devicectl(&[
            "device",
            "install",
            "app",
            "--device",
            device.handle(),
            &path,
        ])?;
    }
    Ok(())
}

/// Starts the app with its console written to [`console_path`], replacing a running one.
/// Returns once it runs (or failed to start).
pub fn launch(device: &Device, app_id: &str) -> Result<()> {
    let udid = device.handle();
    let path = console_path(udid, app_id);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| Error::io(dir.display().to_string(), e))?;
    }
    // A fresh file per launch: the log follower restarts on a new one.
    let _ = std::fs::remove_file(&path);
    let file =
        std::fs::File::create(&path).map_err(|e| Error::io(path.display().to_string(), e))?;
    let err = file
        .try_clone()
        .map_err(|e| Error::io(path.display().to_string(), e))?;
    let mut cmd = xcode::tool("xcrun");
    if is_simulator(device) {
        show_simulator(udid);
        cmd.args([
            "simctl",
            "launch",
            "--console-pty",
            "--terminate-running-process",
            udid,
            app_id,
        ]);
    } else {
        cmd.args([
            "devicectl",
            "device",
            "process",
            "launch",
            "--console",
            "--terminate-existing",
            "--device",
            udid,
            app_id,
        ]);
    }
    cmd.stdout(file).stderr(err);
    // Its own group: cancelling a build's step doesn't take the app's console with it.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    let mut child = cmd
        .spawn()
        .map_err(|e| Error::Invalid(format!("xcrun: {e}")))?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(20) {
        if let Ok(Some(status)) = child.try_wait() {
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            if !status.success() {
                return Err(Error::Invalid(format!(
                    "the app didn't start: {}",
                    last_line(&text)
                )));
            }
            return Ok(());
        }
        if is_simulator(device) && sim_pid(udid, app_id).is_some() {
            return Ok(());
        }
        if !is_simulator(device) && start.elapsed() > Duration::from_secs(4) {
            // devicectl attached and is waiting for the app to exit: it runs.
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    Err(Error::Invalid(format!("{app_id} didn't start in 20 s")))
}

/// The app's process on a simulator (a process on this Mac), from `launchctl list`.
#[must_use]
pub fn sim_pid(udid: &str, app_id: &str) -> Option<u32> {
    let out = simctl(&["spawn", udid, "launchctl", "list"]).ok()?;
    parse_launchctl(&out, app_id)
}

/// `17165 0 UIKitApplication:com.mosim.test[7ab6][rb-legacy]` (tab-separated) → 17165.
#[must_use]
pub fn parse_launchctl(text: &str, app_id: &str) -> Option<u32> {
    let label = format!("UIKitApplication:{app_id}[");
    text.lines().find_map(|l| {
        let mut parts = l.split_whitespace();
        let pid = parts.next()?.parse().ok()?;
        parts.next()?;
        parts.next()?.starts_with(&label).then_some(pid)
    })
}

/// The app's process on a real device (`devicectl device info processes`).
fn device_pid(udid: &str) -> Option<u64> {
    let text = devicectl_json_file(&["device", "info", "processes", "--device", udid])?;
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;
    json["result"]["runningProcesses"]
        .as_array()?
        .iter()
        .find(|p| {
            p["executable"]
                .as_str()
                .is_some_and(|e| e.ends_with("/App.app/App"))
        })
        .and_then(|p| p["processIdentifier"].as_u64())
}

/// The steps that put a build on a device and start it.
#[must_use]
pub fn run_steps(device: &Device, app: &Path, app_id: &str) -> Vec<Step> {
    let mut steps = Vec::new();
    if device.kind == DeviceKind::Virtual {
        let udid = device.handle().to_owned();
        steps.push(Step::func(
            "Boot simulator",
            format!("boot {} and wait for it", device.name),
            move |line| boot(&udid, line),
        ));
    }
    {
        let device = device.clone();
        let app = app.to_owned();
        steps.push(Step::func(
            "Install",
            format!("install {}", app.display()),
            move |line| {
                install(&device, &app)?;
                line(&format!("installed on {}", device.name));
                Ok(())
            },
        ));
    }
    {
        let device = device.clone();
        let app_id = app_id.to_owned();
        steps.push(Step::func(
            "Launch",
            format!("start {app_id}"),
            move |line| {
                launch(&device, &app_id)?;
                line(&format!("started {app_id}"));
                Ok(())
            },
        ));
    }
    steps
}

// ---------------------------------------------------------------------------------------------
// The Device page

fn app_id(target: Option<&Target>) -> Result<String> {
    target
        .and_then(|t| t.identity.app_id.clone())
        .ok_or_else(|| Error::Invalid("the target has no app id (Settings › Identity)".into()))
}

fn file_name(p: &Path) -> String {
    p.file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
}

fn recording_path(udid: &str) -> PathBuf {
    std::env::temp_dir()
        .join("mosim-ios")
        .join(format!("{udid}-recording.mp4"))
}

/// What the Device page's buttons do on iOS.
#[allow(clippy::too_many_lines)]
pub fn action(ctx: &ActionCtx<'_>, action: DeviceAction) -> Result<ActionOutcome> {
    let device = ctx.device;
    let udid = device.handle();
    let sim = is_simulator(device);
    if device.kind == DeviceKind::Virtual && action != DeviceAction::Boot {
        return Err(Error::Invalid(format!(
            "{} is off: boot it first",
            device.name
        )));
    }
    match action {
        DeviceAction::Boot => {
            if !sim {
                return Ok(ActionOutcome::said(format!(
                    "{} is already on",
                    device.name
                )));
            }
            let udid = udid.to_owned();
            // Booting takes a while: the list shows it when it's up.
            std::thread::spawn(move || {
                if let Err(err) = boot(&udid, &mut |_| {}) {
                    tracing::warn!(%err, "simulator boot failed");
                }
            });
            Ok(ActionOutcome::said(format!("Booting {}…", device.name)))
        }
        DeviceAction::Launch | DeviceAction::Restart => {
            let id = app_id(ctx.target)?;
            launch(device, &id)?;
            Ok(ActionOutcome::said(format!("Started {id}")))
        }
        DeviceAction::Stop => {
            let id = app_id(ctx.target)?;
            if sim {
                simctl(&["terminate", udid, &id])?;
            } else {
                let pid = device_pid(udid)
                    .ok_or_else(|| Error::Invalid(format!("{id} isn't running")))?;
                devicectl(&[
                    "device",
                    "process",
                    "terminate",
                    "--device",
                    udid,
                    "--pid",
                    &pid.to_string(),
                ])?;
            }
            Ok(ActionOutcome::said(format!("Stopped {id}")))
        }
        DeviceAction::Install => {
            let app = ctx.artifact.ok_or_else(|| {
                Error::Invalid(if sim {
                    "no simulator build to install: Run on the simulator makes one".into()
                } else {
                    "no device build to install: Run on the iPhone makes one".into()
                })
            })?;
            install(device, app)?;
            Ok(ActionOutcome::said(format!("Installed {}", file_name(app))))
        }
        DeviceAction::Uninstall => {
            let id = app_id(ctx.target)?;
            if sim {
                simctl(&["uninstall", udid, &id])?;
            } else {
                devicectl(&["device", "uninstall", "app", "--device", udid, &id])?;
            }
            Ok(ActionOutcome::said(format!("Uninstalled {id}")))
        }
        DeviceAction::Clear => {
            let id = app_id(ctx.target)?;
            if !sim {
                return Err(Error::Invalid(
                    "iOS keeps an app's data until it's uninstalled: use Uninstall, then Run"
                        .into(),
                ));
            }
            let _ = simctl(&["terminate", udid, &id]);
            let data = simctl(&["get_app_container", udid, &id, "data"])?;
            let data = PathBuf::from(data.trim());
            for sub in ["Documents", "Library", "tmp"] {
                let p = data.join(sub);
                if let Ok(entries) = std::fs::read_dir(&p) {
                    for e in entries.flatten() {
                        let path = e.path();
                        let _ = if path.is_dir() {
                            std::fs::remove_dir_all(&path)
                        } else {
                            std::fs::remove_file(&path)
                        };
                    }
                }
            }
            Ok(ActionOutcome::said(format!("Cleared {id}'s data")))
        }
        DeviceAction::Shot => {
            std::fs::create_dir_all(ctx.media_dir)
                .map_err(|e| Error::io(ctx.media_dir.display().to_string(), e))?;
            let dest = ctx
                .media_dir
                .join(crate::devices::capture_name(device, "png"));
            let d = dest.display().to_string();
            if sim {
                simctl(&["io", udid, "screenshot", &d])?;
            } else {
                devicectl(&[
                    "device",
                    "capture",
                    "screenshot",
                    "--device",
                    udid,
                    "--destination",
                    &d,
                ])?;
            }
            if !dest.is_file() {
                return Err(Error::Invalid(
                    "the device didn't return a screenshot".into(),
                ));
            }
            Ok(ActionOutcome {
                message: format!("Saved {}", file_name(&dest)),
                file: Some(dest),
                child: None,
            })
        }
        DeviceAction::Record => {
            let tmp = recording_path(udid);
            if let Some(dir) = tmp.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = std::fs::remove_file(&tmp);
            let t = tmp.display().to_string();
            let mut cmd = xcode::tool("xcrun");
            if sim {
                cmd.args([
                    "simctl",
                    "io",
                    udid,
                    "recordVideo",
                    "--codec=h264",
                    "--force",
                    &t,
                ]);
            } else {
                cmd.args([
                    "devicectl",
                    "device",
                    "capture",
                    "screen-record",
                    "--device",
                    udid,
                    "--duration",
                    "180",
                    "--destination",
                    &t,
                ]);
            }
            let child = cmd
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| Error::Invalid(format!("xcrun: {e}")))?;
            Ok(ActionOutcome {
                message: "Recording (3 minutes at most on an iPhone)".into(),
                file: None,
                child: Some(child),
            })
        }
        DeviceAction::StopRecord => {
            let tmp = recording_path(udid);
            let t = tmp.display().to_string();
            // Both tools finish the movie on an interrupt, like Ctrl+C.
            let _ = Command::new("pkill")
                .args(["-INT", "-f", &t])
                .stdin(Stdio::null())
                .status();
            let start = Instant::now();
            while start.elapsed() < Duration::from_secs(10)
                && Command::new("pgrep")
                    .args(["-f", &t])
                    .stdout(Stdio::null())
                    .status()
                    .is_ok_and(|s| s.success())
            {
                std::thread::sleep(Duration::from_millis(200));
            }
            if !tmp.is_file() {
                return Err(Error::Invalid("no recording: it didn't start".into()));
            }
            std::fs::create_dir_all(ctx.media_dir)
                .map_err(|e| Error::io(ctx.media_dir.display().to_string(), e))?;
            let dest = ctx
                .media_dir
                .join(crate::devices::capture_name(device, "mp4"));
            std::fs::copy(&tmp, &dest).map_err(|e| Error::io(dest.display().to_string(), e))?;
            let _ = std::fs::remove_file(&tmp);
            Ok(ActionOutcome {
                message: format!("Saved {}", file_name(&dest)),
                file: Some(dest),
                child: None,
            })
        }
        DeviceAction::Mirror => {
            if sim {
                show_simulator(udid);
                Ok(ActionOutcome::said("The Simulator window shows it"))
            } else {
                let _ = xcode::tool("open")
                    .args(["-a", "QuickTime Player"])
                    .status();
                Ok(ActionOutcome::said(
                    "No free live mirror for an iPhone: in QuickTime Player, File › New Movie Recording, then pick the iPhone as the camera",
                ))
            }
        }
        DeviceAction::Devtools => {
            crate::devices::open_in_browser("safari", "about:blank")
                .map_err(|e| Error::Invalid(format!("Safari: {e}")))?;
            Ok(ActionOutcome::said(format!(
                "In Safari: Develop › {} › the game's page (dev and profile builds are inspectable; turn on Settings › Advanced › Show features for web developers)",
                device.name
            )))
        }
        DeviceAction::Disconnect => Err(Error::Invalid(
            "Unpair an iPhone in Finder (its Trust settings), not here".into(),
        )),
    }
}

// ---------------------------------------------------------------------------------------------
// Logs and stats

/// Follows the app's console file while the app runs; the key is the file (a new launch makes a
/// new one) and, on a simulator, the process.
#[must_use]
pub fn follow(device: &Device, target: &Target) -> Option<LogFollow> {
    if device.state != DeviceState::Online || device.kind == DeviceKind::Virtual {
        return None;
    }
    let app = target.identity.app_id.as_deref()?;
    let path = console_path(device.handle(), app);
    let meta = std::fs::metadata(&path).ok()?;
    let mut key = file_key(&meta);
    if is_simulator(device) {
        key = format!("{key}:{}", sim_pid(device.handle(), app)?);
    }
    let mut cmd = Command::new("tail");
    cmd.args(["-n", "+1", "-F"]).arg(&path);
    Some(LogFollow { cmd, key })
}

#[cfg(unix)]
fn file_key(meta: &std::fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt as _;
    meta.ino().to_string()
}

#[cfg(not(unix))]
fn file_key(meta: &std::fs::Metadata) -> String {
    format!("{:?}", meta.created().ok())
}

/// One line of the app's console:
/// `⚡️  [error] - TypeError: reward is undefined`, or an `NSLog` line from the native side.
#[must_use]
pub fn parse_log(line: &str) -> Option<LogLine> {
    let text = line.trim_end();
    if text.trim().is_empty() {
        return None;
    }
    #[allow(clippy::cast_precision_loss)]
    let time = now_ms() as f64;
    // `⚡️  [log] - message` is the page's console, through Capacitor.
    if let Some(rest) = text
        .trim_start()
        .strip_prefix("⚡️")
        .map(str::trim_start)
        .and_then(|r| r.strip_prefix('['))
    {
        if let Some((level, msg)) = rest.split_once("] - ") {
            let msg = msg.to_owned();
            let mut level = LogLevel::parse(level);
            if msg.contains("Uncaught") || msg.starts_with("Unhandled") {
                level = LogLevel::Error;
            }
            return Some(LogLine {
                seq: 0,
                time,
                level,
                source: "game".into(),
                tag: Some("console".into()),
                frames: logs::parse_frames(&msg),
                text: msg,
            });
        }
    }
    // `2026-11-08 10:13:52.611 App[17513:34287752] message` (NSLog), or Capacitor's own lines.
    let (tag, msg) = match nslog(text) {
        Some((tag, msg)) => (Some(tag), msg),
        None => (
            Some("capacitor".to_owned()),
            text.trim_start_matches("⚡️").trim().to_owned(),
        ),
    };
    let lower = msg.to_ascii_lowercase();
    let level = if lower.contains("error") || lower.contains("fatal") {
        LogLevel::Error
    } else if lower.contains("warn") {
        LogLevel::Warn
    } else {
        LogLevel::Info
    };
    Some(LogLine {
        seq: 0,
        time,
        level,
        source: "ios".into(),
        tag,
        frames: Vec::new(),
        text: msg,
    })
}

/// `2026-11-08 10:13:52.611 App[17513:34287752] text` → (`App`, `text`).
fn nslog(line: &str) -> Option<(String, String)> {
    let mut parts = line.splitn(4, ' ');
    let date = parts.next()?;
    let clock = parts.next()?;
    let who = parts.next()?;
    let msg = parts.next()?;
    if !(date.len() == 10 && date.as_bytes().get(4) == Some(&b'-') && clock.contains(':')) {
        return None;
    }
    let tag = who.split('[').next()?.to_owned();
    Some((tag, msg.to_owned()))
}

/// The app's memory on a simulator (it's a process on this Mac).
#[must_use]
pub fn stats(device: &Device, target: &Target) -> DeviceStats {
    let mut stats = DeviceStats::default();
    if !is_simulator(device) || device.state != DeviceState::Online {
        return stats;
    }
    let Some(pid) = target
        .identity
        .app_id
        .as_deref()
        .and_then(|app| sim_pid(device.handle(), app))
    else {
        return stats;
    };
    let rss = Command::new("ps")
        .args(["-o", "rss=", "-p", &pid.to_string()])
        .stdin(Stdio::null())
        .output()
        .ok()
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .trim()
                .parse::<f64>()
                .ok()
        });
    stats.memory_mb = rss.map(|kb| (kb / 1024.0 * 10.0).round() / 10.0);
    stats
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_simulators_running_and_newest() {
        let text = r#"{"devices":{
          "com.apple.CoreSimulator.SimRuntime.iOS-26-5":[
            {"udid":"A","name":"iPhone 17 Pro","state":"Booted","isAvailable":true},
            {"udid":"B","name":"iPhone 17","state":"Shutdown","isAvailable":true}],
          "com.apple.CoreSimulator.SimRuntime.iOS-27-0":[
            {"udid":"C","name":"iPhone 18 Pro","state":"Shutdown","isAvailable":true},
            {"udid":"D","name":"iPad Pro","state":"Shutdown","isAvailable":false}],
          "com.apple.CoreSimulator.SimRuntime.watchOS-12-0":[
            {"udid":"E","name":"Apple Watch","state":"Booted","isAvailable":true}]}}"#;
        let d = parse_simctl(text);
        let ids: Vec<&str> = d.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(ids, ["sim:A", "sim:C"]);
        assert_eq!(d[0].kind, DeviceKind::Emulator);
        assert_eq!(d[0].os.as_deref(), Some("iOS 26.5"));
        assert_eq!(d[1].state, DeviceState::Off);
    }
}
