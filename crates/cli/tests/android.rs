//! Android end to end with fake tools (doc 16, Tests): a fake SDK (`adb`, `emulator`), JDK and
//! Gradle, so no real toolchain or device is needed. Covers detection, the device list, a
//! screenshot, and a release build through the Capacitor wrapper into an AAB.
#![cfg(unix)]

use std::io::Write as _;
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::process::Command;

use mosim_build::target::{self, PlatformId};
use mosim_project::init::{InitOptions, init};
use serde_json::Value;

fn script(path: &Path, body: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

struct Fake {
    _dir: tempfile::TempDir,
    root: PathBuf,
    game: PathBuf,
}

/// A fake SDK, JDK and `npx`, and a game with an Android target for Google Play.
fn fake() -> Fake {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_owned();
    let sdk = root.join("sdk");
    script(
        &sdk.join("platform-tools/adb"),
        r#"case "$*" in
  "devices -l") printf 'List of devices attached\nemulator-5554          device product:sdk model:sdk_gphone64 device:emu64a transport_id:1\nR5CT1  unauthorized usb:1-1 transport_id:2\n\n' ;;
  *"emu avd name"*) printf 'Mosim_Phone\r\nOK\r\n' ;;
  *"getprop ro.build.version.release"*) echo 15 ;;
  *"exec-out screencap -p"*) printf '\211PNG\r\n\032\nfake' ;;
  *) echo "adb $*" >> "$ADB_LOG" ;;
esac"#,
    );
    script(
        &sdk.join("emulator/emulator"),
        r#"[ "$1" = "-list-avds" ] && printf 'Mosim_Phone\nOld_Tablet\n'"#,
    );
    script(
        &sdk.join("cmdline-tools/latest/bin/sdkmanager"),
        "echo sdkmanager",
    );
    for p in ["platforms/android-36", "build-tools/35.0.0", "licenses"] {
        std::fs::create_dir_all(sdk.join(p)).unwrap();
    }
    std::fs::write(sdk.join("licenses/android-sdk-license"), "x").unwrap();
    script(
        &root.join("jdk/bin/java"),
        r#"echo 'openjdk version "21.0.5" 2024-10-15' >&2"#,
    );
    script(&root.join("bin/npx"), r#"echo "npx $*""#);

    // An AAB is a zip: the web build sits in base/assets/public/.
    let aab = root.join("fixture.aab");
    {
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&aab).unwrap());
        let opts = zip::write::SimpleFileOptions::default();
        zip.start_file("base/assets/public/index.html", opts)
            .unwrap();
        zip.write_all(b"<html></html>").unwrap();
        zip.start_file("base/dex/classes.dex", opts).unwrap();
        zip.write_all(&[0u8; 2048]).unwrap();
        zip.finish().unwrap();
    }

    let game = root.join("game");
    std::fs::create_dir_all(&game).unwrap();
    let project = init(
        &game,
        InitOptions {
            name: Some("Wren Hollow".into()),
            engine: None,
        },
    )
    .unwrap();
    std::fs::write(
        game.join("package.json"),
        r#"{"name":"lw","version":"1.4.0"}"#,
    )
    .unwrap();
    let mut t = target::create(&project, PlatformId::Android, None, Some("google-play")).unwrap();
    assert_eq!(t.id, "android-google-play");
    t.settings.insert(
        "buildCmd".into(),
        "mkdir -p dist && echo '<html></html>' > dist/index.html".into(),
    );
    target::save(&project, t).unwrap();

    // The wrapper as `cap add android` leaves it (npm and cap are faked here).
    let wrapper = game.join(".mosim/local/build/wrapper/android-google-play");
    let android = wrapper.join("android");
    std::fs::create_dir_all(wrapper.join("node_modules/@capacitor/android")).unwrap();
    std::fs::write(
        wrapper.join("node_modules/@capacitor/android/package.json"),
        "{}",
    )
    .unwrap();
    std::fs::create_dir_all(android.join("app/src/main/res/values")).unwrap();
    std::fs::write(
        android.join("variables.gradle"),
        "ext {\n    minSdkVersion = 22\n    compileSdkVersion = 36\n    targetSdkVersion = 36\n}",
    )
    .unwrap();
    std::fs::write(
        android.join("app/build.gradle"),
        "android {\n    defaultConfig {\n        applicationId \"com.getcapacitor.app\"\n        versionCode 1\n        versionName \"1.0\"\n    }\n    buildTypes {\n        release {\n            minifyEnabled false\n        }\n    }\n}\n",
    )
    .unwrap();
    std::fs::write(
        android.join("app/src/main/AndroidManifest.xml"),
        "<manifest>\n    <uses-permission android:name=\"android.permission.INTERNET\" />\n</manifest>\n",
    )
    .unwrap();
    script(
        &android.join("gradlew"),
        r#"echo "gradle $* JAVA_HOME=$JAVA_HOME"
mkdir -p app/build/outputs/bundle/release
cp "$FAKE_AAB" app/build/outputs/bundle/release/app-release.aab"#,
    );
    Fake {
        _dir: dir,
        root,
        game,
    }
}

fn mosim(f: &Fake, args: &[&str]) -> (bool, String) {
    let path = format!(
        "{}:{}",
        f.root.join("bin").display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let out = Command::new(env!("CARGO_BIN_EXE_mosim"))
        .args(args)
        .arg("-C")
        .arg(&f.game)
        .env("ANDROID_HOME", f.root.join("sdk"))
        .env_remove("ANDROID_SDK_ROOT")
        .env("JAVA_HOME", f.root.join("jdk"))
        .env("MOSIM_DATA_DIR", f.root.join("data"))
        .env("ANDROID_AVD_HOME", f.root.join("avd"))
        .env("ADB_LOG", f.root.join("adb.log"))
        .env("FAKE_AAB", f.root.join("fixture.aab"))
        .env("PATH", path)
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    if !out.status.success() {
        eprintln!("{}", String::from_utf8_lossy(&out.stderr));
    }
    (out.status.success(), text)
}

#[test]
fn finds_the_toolchain_and_devices() {
    let f = fake();
    let (_, text) = mosim(&f, &["toolchain", "--json"]);
    let tools: Vec<Value> = serde_json::from_str(&text).unwrap();
    let state = |id: &str| {
        tools
            .iter()
            .find(|t| t["id"] == id)
            .map(|t| t["state"].as_str().unwrap().to_owned())
    };
    assert_eq!(state("jdk").as_deref(), Some("ok"));
    assert_eq!(state("android-sdk").as_deref(), Some("ok"));
    assert_eq!(state("android-packages").as_deref(), Some("ok"));
    // Emulator packages aren't there, but a virtual device and the binary are.
    assert_eq!(state("android-emulator").as_deref(), Some("ok"));

    let (ok, text) = mosim(&f, &["device", "list", "--json"]);
    assert!(ok);
    let devices: Vec<Value> = serde_json::from_str(&text).unwrap();
    let find = |id: &str| devices.iter().find(|d| d["id"] == id).cloned();
    let emu = find("android:emulator-5554").expect("the running emulator");
    assert_eq!(emu["name"], "Mosim Phone");
    assert_eq!(emu["os"], "Android 15");
    assert_eq!(emu["kind"], "emulator");
    assert_eq!(find("android:R5CT1").unwrap()["state"], "unauthorized");
    assert_eq!(find("avd:Old_Tablet").unwrap()["state"], "off");
    assert!(
        find("avd:Mosim_Phone").is_none(),
        "a running AVD isn't listed as off"
    );

    let (ok, text) = mosim(&f, &["show", "device:mosim-phone"]);
    assert!(ok, "{text}");
    assert_eq!(
        text.trim(),
        ".mosim/local/show/device-mosim-phone/frame.png"
    );
    let shot = f.game.join(text.trim());
    assert!(std::fs::read(shot).unwrap().starts_with(b"\x89PNG"));
}
