//! The Android side of the Capacitor wrapper ([`crate::platform::capacitor`]): the Android
//! project patched from the target file on every build (identity, SDK levels, permissions,
//! orientation, version) and built with Gradle.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::sdk;
use crate::builder::Step;
use crate::platform::PackageCtx;
use crate::platform::capacitor;
use crate::target::{Profile, Target};
use crate::{Error, Result};

pub use capacitor::dir;

/// `apk` or `aab`.
#[must_use]
pub fn format(target: &Target, profile: Profile) -> &'static str {
    if profile == Profile::Dev {
        return "apk";
    }
    match target.setting_str(profile, "format") {
        Some("aab") => "aab",
        Some("apk") => "apk",
        _ if target.store.as_deref() == Some("google-play") => "aab",
        _ => "apk",
    }
}

fn gradle_task(target: &Target, profile: Profile) -> &'static str {
    match (profile, format(target, profile)) {
        (Profile::Dev, _) => "assembleDebug",
        (_, "aab") => "bundleRelease",
        _ => "assembleRelease",
    }
}

/// Where Gradle leaves the artifact.
#[must_use]
pub fn gradle_output(wrapper: &Path, target: &Target, profile: Profile) -> Vec<PathBuf> {
    let out = wrapper.join("android/app/build/outputs");
    match (profile, format(target, profile)) {
        (Profile::Dev, _) => vec![out.join("apk/debug/app-debug.apk")],
        (_, "aab") => vec![out.join("bundle/release/app-release.aab")],
        _ => vec![
            out.join("apk/release/app-release.apk"),
            out.join("apk/release/app-release-unsigned.apk"),
        ],
    }
}

fn int_setting(target: &Target, profile: Profile, key: &str, default: u32) -> u32 {
    target
        .setting(profile, key)
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .unwrap_or(default)
}

#[must_use]
pub fn min_sdk(target: &Target) -> u32 {
    int_setting(target, Profile::Release, "minSdk", 24)
}

#[must_use]
pub fn target_sdk(target: &Target) -> u32 {
    int_setting(target, Profile::Release, "targetSdk", sdk::COMPILE_SDK)
}

/// `INTERNET`, `VIBRATE`: the target's permissions (INTERNET always: the `WebView` needs it).
pub fn permissions(target: &Target) -> Vec<String> {
    let mut out = vec!["INTERNET".to_owned()];
    if let Some(list) = target.settings.get("permissions").and_then(Value::as_array) {
        for p in list.iter().filter_map(Value::as_str) {
            let p = p
                .trim()
                .trim_start_matches("android.permission.")
                .to_owned();
            if !p.is_empty() && !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out
}

/// The steps that turn the web build into an APK or AAB.
#[allow(clippy::too_many_lines)]
pub fn steps(ctx: &PackageCtx<'_>) -> Result<Vec<Step>> {
    let target = ctx.target.clone();
    let profile = ctx.profile;
    let app_id = target.identity.app_id.clone().ok_or_else(|| {
        Error::Invalid("Android needs an app id like com.studio.game (Settings › Identity)".into())
    })?;
    let wrapper = dir(ctx.project, &target.id);
    let dev_url = capacitor::dev_url(ctx)?;
    let sdk = sdk::sdk()
        .ok_or_else(|| Error::Invalid("no Android SDK: install it in Build › Setup".into()))?;
    if sdk::jdk().is_none_or(|j| !sdk::jdk_fits(&j.version)) {
        return Err(Error::Invalid(format!(
            "Android builds need JDK {} to {}: install it in Build › Setup",
            sdk::JDK_MAJOR,
            sdk::JDK_MAX
        )));
    }
    let env = sdk::env();
    let mut steps = Vec::new();

    let prepare = {
        let wrapper = wrapper.clone();
        let built = ctx.built.map(Path::to_path_buf);
        let symbols = ctx.symbols.to_owned();
        let target = target.clone();
        let dev_url = dev_url.clone();
        Step::func(
            "Prepare wrapper",
            format!("write the Capacitor wrapper in {}", wrapper.display()),
            move |line| {
                capacitor::prepare(
                    &wrapper,
                    "android",
                    &target,
                    profile,
                    built.as_deref(),
                    &symbols,
                    dev_url.as_deref(),
                )?;
                line(&match &dev_url {
                    Some(url) => format!("loads {}", url.split('?').next().unwrap_or(url)),
                    None => "web build copied into www/".to_owned(),
                });
                Ok(())
            },
        )
    };
    steps.push(prepare);

    steps.extend(
        capacitor::npm_steps(&wrapper, "android", wrapper.join("android/app").is_dir())
            .into_iter()
            .map(|s| with_env(s, &env)),
    );

    let patch = {
        let wrapper = wrapper.clone();
        let target = target.clone();
        let build = ctx.build;
        let sdk_root = sdk.root.clone();
        Step::func(
            "Patch Android project",
            format!(
                "set {app_id} {} ({build}) in the Android project",
                target.identity.version
            ),
            move |line| {
                for change in patch(&wrapper.join("android"), &target, profile, build, &sdk_root)? {
                    line(&change);
                }
                Ok(())
            },
        )
    };
    steps.push(patch);

    let gradlew = if cfg!(windows) {
        "gradlew.bat".to_owned()
    } else {
        "./gradlew".to_owned()
    };
    steps.push(with_env(
        Step::shell(
            "Gradle",
            format!(
                "{gradlew} --console=plain {}",
                gradle_task(&target, profile)
            ),
            wrapper.join("android"),
        ),
        &env,
    ));
    Ok(steps)
}

fn with_env(mut step: Step, env: &[(String, String)]) -> Step {
    step.env.extend(env.iter().cloned());
    step
}

/// Applies the target to the generated Android project; returns what changed, one line each.
pub fn patch(
    android: &Path,
    target: &Target,
    profile: Profile,
    build: u32,
    sdk_root: &Path,
) -> Result<Vec<String>> {
    let mut changes = Vec::new();
    let read =
        |p: &Path| std::fs::read_to_string(p).map_err(|e| Error::io(p.display().to_string(), e));
    let write =
        |p: &Path, s: &str| std::fs::write(p, s).map_err(|e| Error::io(p.display().to_string(), e));
    let app_id = target
        .identity
        .app_id
        .clone()
        .unwrap_or_else(|| "com.mosim.game".into());

    // SDK location (Gradle also reads ANDROID_HOME; this keeps Android Studio happy).
    let local = android.join("local.properties");
    let sdk_line = format!(
        "sdk.dir={}\n",
        sdk_root
            .display()
            .to_string()
            .replace('\\', "\\\\")
            .replace(':', "\\:")
    );
    if std::fs::read_to_string(&local).ok().as_deref() != Some(sdk_line.as_str()) {
        write(&local, &sdk_line)?;
    }

    // SDK levels.
    let vars = android.join("variables.gradle");
    if vars.is_file() {
        let mut text = read(&vars)?;
        let target_sdk = target_sdk(target);
        for (key, value) in [
            ("minSdkVersion", min_sdk(target)),
            ("compileSdkVersion", target_sdk.max(sdk::COMPILE_SDK)),
            ("targetSdkVersion", target_sdk),
        ] {
            text = set_assignment(&text, key, &value.to_string());
        }
        if text != read(&vars)? {
            write(&vars, &text)?;
            changes.push(format!(
                "SDK: min {} · target {target_sdk}",
                min_sdk(target)
            ));
        }
    }

    // Id, version and signing.
    let gradle = android.join("app/build.gradle");
    let mut text = read(&gradle)?;
    let before = text.clone();
    text = set_gradle_value(&text, "applicationId", &format!("\"{app_id}\""));
    text = set_gradle_value(&text, "versionCode", &build.max(1).to_string());
    text = set_gradle_value(
        &text,
        "versionName",
        &format!("\"{}\"", target.identity.version),
    );
    // Without an upload key, release APKs are signed with the debug key so devices take them;
    // the checks say Play needs the real one.
    let debug_signed = profile != Profile::Dev && target.signing.get("release").is_none();
    text = set_release_signing(&text, debug_signed);
    if text != before {
        write(&gradle, &text)?;
        changes.push(format!(
            "{app_id} · {} ({})",
            target.identity.version,
            build.max(1)
        ));
    }

    // Name.
    let strings = android.join("app/src/main/res/values/strings.xml");
    if strings.is_file() {
        let text = read(&strings)?;
        let mut out = text.clone();
        for key in ["app_name", "title_activity_main"] {
            out = set_xml_string(&out, key, &target.identity.name);
        }
        if out != text {
            write(&strings, &out)?;
            changes.push(format!("name: {}", target.identity.name));
        }
    }

    // Permissions and orientation.
    let manifest = android.join("app/src/main/AndroidManifest.xml");
    let text = read(&manifest)?;
    let mut out = set_permissions(&text, &permissions(target));
    out = set_orientation(&out, target.identity.orientation.as_deref());
    if out != text {
        write(&manifest, &out)?;
        changes.push(format!("permissions: {}", permissions(target).join(", ")));
    }
    if changes.is_empty() {
        changes.push("Android project already matches the target".into());
    }
    Ok(changes)
}

/// `key = value` in `variables.gradle`.
fn set_assignment(text: &str, key: &str, value: &str) -> String {
    let re = regex::Regex::new(&format!(r"(?m)^(\s*{key}\s*=\s*)\S+")).expect("valid regex");
    re.replace(text, format!("${{1}}{value}").as_str())
        .into_owned()
}

/// `key value` (Groovy) in `defaultConfig`.
fn set_gradle_value(text: &str, key: &str, value: &str) -> String {
    let re = regex::Regex::new(&format!(r"(?m)^(\s*{key}\s+)\S+")).expect("valid regex");
    re.replace(text, format!("${{1}}{value}").as_str())
        .into_owned()
}

const DEBUG_SIGNING: &str =
    "            signingConfig signingConfigs.debug // mosim: no upload key yet";

fn set_release_signing(text: &str, debug: bool) -> String {
    let has = text.contains(DEBUG_SIGNING);
    if debug && !has {
        if let Some(i) = text.find("release {") {
            let at = i + "release {".len();
            return format!("{}\n{DEBUG_SIGNING}{}", &text[..at], &text[at..]);
        }
    }
    if !debug && has {
        return text.replace(&format!("\n{DEBUG_SIGNING}"), "");
    }
    text.to_owned()
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\'', "\\'")
        .replace('"', "\\\"")
}

fn set_xml_string(text: &str, key: &str, value: &str) -> String {
    let re = regex::Regex::new(&format!(r#"(<string name="{key}">)[^<]*(</string>)"#))
        .expect("valid regex");
    re.replace(
        text,
        format!("${{1}}{}${{2}}", xml_escape(value).replace('$', "$$")).as_str(),
    )
    .into_owned()
}

/// Replaces the manifest's `uses-permission` lines with `permissions`.
fn set_permissions(text: &str, permissions: &[String]) -> String {
    let re = regex::Regex::new(r#"(?m)^\s*<uses-permission android:name="[^"]+"\s*/>\n?"#)
        .expect("valid regex");
    let stripped = re.replace_all(text, "").into_owned();
    let lines = permissions.iter().fold(String::new(), |mut out, p| {
        use std::fmt::Write as _;
        let _ = writeln!(
            out,
            "    <uses-permission android:name=\"android.permission.{p}\" />"
        );
        out
    });
    match stripped.rfind("</manifest>") {
        Some(i) => format!("{}{lines}{}", &stripped[..i], &stripped[i..]),
        None => stripped,
    }
}

fn set_orientation(text: &str, orientation: Option<&str>) -> String {
    let re = regex::Regex::new(r#"\s*android:screenOrientation="[^"]*""#).expect("valid regex");
    let text = re.replace_all(text, "").into_owned();
    let value = match orientation {
        Some("portrait") => "sensorPortrait",
        Some("landscape") => "sensorLandscape",
        _ => return text,
    };
    text.replacen(
        "android:name=\".MainActivity\"",
        &format!(
            "android:name=\".MainActivity\"\n            android:screenOrientation=\"{value}\""
        ),
        1,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn target() -> Target {
        serde_json::from_value(json!({
            "id": "android", "platform": "android", "builder": "web", "store": "google-play",
            "identity": { "name": "Wren Hollow", "appId": "com.cosy.wrenhollow", "version": "1.4.0", "orientation": "portrait" },
            "settings": { "minSdk": 26, "targetSdk": 35, "permissions": ["VIBRATE", "INTERNET"] }
        }))
        .unwrap()
    }

    #[test]
    fn patches_the_template() {
        let dir = tempfile::tempdir().unwrap();
        let android = dir.path();
        std::fs::create_dir_all(android.join("app/src/main/res/values")).unwrap();
        std::fs::write(
            android.join("variables.gradle"),
            "ext {\n    minSdkVersion = 24\n    compileSdkVersion = 36\n    targetSdkVersion = 36\n}",
        )
        .unwrap();
        std::fs::write(
            android.join("app/build.gradle"),
            "android {\n    defaultConfig {\n        applicationId \"com.getcapacitor.app\"\n        versionCode 1\n        versionName \"1.0\"\n    }\n    buildTypes {\n        release {\n            minifyEnabled false\n        }\n    }\n}\n",
        )
        .unwrap();
        std::fs::write(
            android.join("app/src/main/res/values/strings.xml"),
            "<resources>\n    <string name=\"app_name\">x</string>\n    <string name=\"title_activity_main\">x</string>\n</resources>",
        )
        .unwrap();
        std::fs::write(
            android.join("app/src/main/AndroidManifest.xml"),
            "<manifest>\n        <activity\n            android:name=\".MainActivity\"\n            android:exported=\"true\">\n        </activity>\n    <!-- Permissions -->\n\n    <uses-permission android:name=\"android.permission.INTERNET\" />\n</manifest>\n",
        )
        .unwrap();

        let t = target();
        let changes = patch(android, &t, Profile::Release, 52, Path::new("/sdk")).unwrap();
        assert!(changes.len() >= 3, "{changes:?}");
        let gradle = std::fs::read_to_string(android.join("app/build.gradle")).unwrap();
        assert!(gradle.contains("applicationId \"com.cosy.wrenhollow\""));
        assert!(gradle.contains("versionCode 52"));
        assert!(gradle.contains("versionName \"1.4.0\""));
        assert!(gradle.contains(DEBUG_SIGNING));
        let vars = std::fs::read_to_string(android.join("variables.gradle")).unwrap();
        assert!(vars.contains("minSdkVersion = 26") && vars.contains("targetSdkVersion = 35"));
        assert!(vars.contains("compileSdkVersion = 36"));
        let manifest =
            std::fs::read_to_string(android.join("app/src/main/AndroidManifest.xml")).unwrap();
        assert_eq!(manifest.matches("uses-permission").count(), 2);
        assert!(manifest.contains("android.permission.VIBRATE"));
        assert!(manifest.contains("sensorPortrait"));
        let strings =
            std::fs::read_to_string(android.join("app/src/main/res/values/strings.xml")).unwrap();
        assert!(strings.contains(">Wren Hollow<"));

        // A second patch changes nothing.
        let again = patch(android, &t, Profile::Release, 52, Path::new("/sdk")).unwrap();
        assert_eq!(
            again,
            vec!["Android project already matches the target".to_owned()]
        );
    }
}
