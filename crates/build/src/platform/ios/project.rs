//! The iOS side of the Capacitor wrapper: the generated Xcode project (`ios/App/`) patched from
//! the target on every build (bundle id, version, build number, team, minimum iOS, device
//! family, name, orientations, icon), and the export options an `.ipa` is made with.

use std::path::Path;

use serde_json::Value;

use crate::target::{Profile, Target};
use crate::{Error, Result};

/// Capacitor 8's template targets iOS 15.
pub const MIN_IOS: &str = "15.0";

/// `1.4.0-beta.1` → `1.4.0`: Apple's version is three numbers.
#[must_use]
pub fn marketing_version(version: &str) -> String {
    version
        .split(['-', '+'])
        .next()
        .unwrap_or(version)
        .to_owned()
}

/// The team the target signs with (`signing.team`).
#[must_use]
pub fn team(target: &Target) -> Option<String> {
    target
        .signing
        .get("team")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_owned)
}

#[must_use]
pub fn min_ios(target: &Target) -> String {
    target
        .setting_str(Profile::Release, "minIos")
        .unwrap_or(MIN_IOS)
        .to_owned()
}

/// `TARGETED_DEVICE_FAMILY`: `1` iPhone, `2` iPad.
#[must_use]
pub fn device_family(target: &Target) -> &'static str {
    match target.setting_str(Profile::Release, "devices") {
        Some("iphone") => "1",
        Some("ipad") => "2",
        _ => "1,2",
    }
}

/// What the patch needs besides the target.
pub struct PatchCtx<'a> {
    pub target: &'a Target,
    pub build: u32,
    /// The dev server is loaded over plain HTTP: allow local networking.
    pub dev_server: bool,
    /// The one 1024 px source icon (a PNG), when the target has one.
    pub icon: Option<&'a Path>,
}

/// Applies the target to `ios/App`; returns what changed, one line each.
pub fn patch(app: &Path, ctx: &PatchCtx<'_>) -> Result<Vec<String>> {
    let target = ctx.target;
    let read =
        |p: &Path| std::fs::read_to_string(p).map_err(|e| Error::io(p.display().to_string(), e));
    let write =
        |p: &Path, s: &str| std::fs::write(p, s).map_err(|e| Error::io(p.display().to_string(), e));
    let mut changes = Vec::new();
    let app_id = target
        .identity
        .app_id
        .clone()
        .unwrap_or_else(|| "com.mosim.game".into());
    let version = marketing_version(&target.identity.version);
    let team = team(target);

    let pbx = app.join("App.xcodeproj/project.pbxproj");
    let text = read(&pbx)?;
    let mut out = text.clone();
    out = set_build_setting(&out, "PRODUCT_BUNDLE_IDENTIFIER", &app_id);
    out = set_build_setting(&out, "MARKETING_VERSION", &version);
    out = set_build_setting(
        &out,
        "CURRENT_PROJECT_VERSION",
        &ctx.build.max(1).to_string(),
    );
    out = set_build_setting(&out, "IPHONEOS_DEPLOYMENT_TARGET", &min_ios(target));
    out = set_build_setting(
        &out,
        "TARGETED_DEVICE_FAMILY",
        &format!("\"{}\"", device_family(target)),
    );
    out = set_team(&out, team.as_deref());
    if out != text {
        write(&pbx, &out)?;
        changes.push(format!(
            "{app_id} · {version} ({}) · iOS {}+{}",
            ctx.build.max(1),
            min_ios(target),
            team.as_deref()
                .map_or_else(String::new, |t| format!(" · team {t}"))
        ));
    }

    let plist = app.join("App/Info.plist");
    let text = read(&plist)?;
    let mut out = set_plist_string(&text, "CFBundleDisplayName", &target.identity.name);
    let (phone, pad) = orientations(target.identity.orientation.as_deref());
    out = set_plist_array(&out, "UISupportedInterfaceOrientations", &phone);
    out = set_plist_array(&out, "UISupportedInterfaceOrientations~ipad", &pad);
    // An iPad app that locks its orientation must opt out of multitasking.
    let locked = pad.len() < 4;
    out = set_plist_raw(&out, "UIRequiresFullScreen", locked.then_some("<true/>"));
    // The App Store's export compliance question, answered once in the target.
    let encryption = target
        .setting(Profile::Release, "usesEncryption")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    out = set_plist_raw(
        &out,
        "ITSAppUsesNonExemptEncryption",
        Some(if encryption { "<true/>" } else { "<false/>" }),
    );
    // What the player reads when the game asks for a device feature (settings.usage).
    for (key, text) in crate::capabilities::ios_usage_keys(target) {
        out = match text {
            Some(text) => set_plist_string(&out, key, &text),
            None => set_plist_raw(&out, key, None),
        };
    }
    out = set_plist_raw(
        &out,
        "NSAppTransportSecurity",
        ctx.dev_server
            .then_some("<dict>\n\t\t<key>NSAllowsLocalNetworking</key>\n\t\t<true/>\n\t</dict>"),
    );
    if out != text {
        write(&plist, &out)?;
        changes.push(format!(
            "name: {} · orientation: {}",
            target.identity.name,
            target.identity.orientation.as_deref().unwrap_or("any")
        ));
    }

    if let Some(icon) = ctx.icon {
        let dest = app.join("App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png");
        let new = std::fs::read(icon).map_err(|e| Error::io(icon.display().to_string(), e))?;
        if !new.starts_with(b"\x89PNG") {
            return Err(Error::Invalid(format!(
                "{} isn't a PNG: iOS icons are one 1024 px PNG",
                icon.display()
            )));
        }
        if std::fs::read(&dest).ok().as_deref() != Some(new.as_slice()) {
            std::fs::write(&dest, &new).map_err(|e| Error::io(dest.display().to_string(), e))?;
            changes.push("icon".into());
        }
    }
    if changes.is_empty() {
        changes.push("Xcode project already matches the target".into());
    }
    Ok(changes)
}

/// `KEY = value;` everywhere in the project (Capacitor's project has one target, App).
fn set_build_setting(text: &str, key: &str, value: &str) -> String {
    let re = regex::Regex::new(&format!(r"(?m)^(\s*{key} = )[^;]*;")).expect("valid regex");
    re.replace_all(
        text,
        format!("${{1}}{};", value.replace('$', "$$")).as_str(),
    )
    .into_owned()
}

/// `DEVELOPMENT_TEAM` next to each `CODE_SIGN_STYLE = Automatic;` (the App target's configs).
fn set_team(text: &str, team: Option<&str>) -> String {
    let strip = regex::Regex::new(r"(?m)^\s*DEVELOPMENT_TEAM = [^;]*;\n").expect("valid regex");
    let text = strip.replace_all(text, "").into_owned();
    let Some(team) = team else {
        return text;
    };
    let re = regex::Regex::new(r"(?m)^(\s*)CODE_SIGN_STYLE = Automatic;\n").expect("valid regex");
    re.replace_all(
        &text,
        format!("${{1}}CODE_SIGN_STYLE = Automatic;\n${{1}}DEVELOPMENT_TEAM = {team};\n").as_str(),
    )
    .into_owned()
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// The plist's top-level `<key>key</key>` and its value, as a regex.
fn plist_entry(key: &str) -> regex::Regex {
    let key = regex::escape(key);
    regex::Regex::new(&format!(
        r"(?s)\n?[ \t]*<key>{key}</key>\s*(<string>[^<]*</string>|<true/>|<false/>|<array>.*?</array>|<dict>.*?</dict>)"
    ))
    .expect("valid regex")
}

/// Sets (or with `None` removes) a top-level plist entry to a raw XML value.
fn set_plist_raw(text: &str, key: &str, value: Option<&str>) -> String {
    let re = plist_entry(key);
    let stripped = re.replace(text, "").into_owned();
    let Some(value) = value else {
        return stripped;
    };
    let entry = format!("\t<key>{key}</key>\n\t{value}\n");
    // The top dict's end: the last `</dict>` before `</plist>`.
    match stripped.rfind("</dict>") {
        Some(i) => format!("{}{entry}{}", &stripped[..i], &stripped[i..]),
        None => stripped,
    }
}

fn set_plist_string(text: &str, key: &str, value: &str) -> String {
    let re = plist_entry(key);
    let current = re.captures(text).and_then(|c| c.get(1)).map(|m| m.as_str());
    let wanted = format!("<string>{}</string>", xml_escape(value));
    if current == Some(wanted.as_str()) {
        return text.to_owned();
    }
    set_plist_raw(text, key, Some(&wanted))
}

fn set_plist_array(text: &str, key: &str, items: &[&str]) -> String {
    let re = plist_entry(key);
    let current: Option<Vec<String>> = re.captures(text).and_then(|c| c.get(1)).map(|m| {
        regex::Regex::new(r"<string>([^<]*)</string>")
            .expect("valid regex")
            .captures_iter(m.as_str())
            .map(|c| c[1].to_owned())
            .collect()
    });
    if current.as_deref().is_some_and(|c| c == items) {
        return text.to_owned();
    }
    let body = items.iter().fold(String::new(), |mut s, i| {
        use std::fmt::Write as _;
        let _ = write!(s, "\n\t\t<string>{i}</string>");
        s
    });
    set_plist_raw(text, key, Some(&format!("<array>{body}\n\t</array>")))
}

/// iPhone and iPad orientations for `portrait`, `landscape` or any.
fn orientations(orientation: Option<&str>) -> (Vec<&'static str>, Vec<&'static str>) {
    const P: &str = "UIInterfaceOrientationPortrait";
    const PU: &str = "UIInterfaceOrientationPortraitUpsideDown";
    const LL: &str = "UIInterfaceOrientationLandscapeLeft";
    const LR: &str = "UIInterfaceOrientationLandscapeRight";
    match orientation {
        Some("portrait") => (vec![P], vec![P, PU]),
        Some("landscape") => (vec![LL, LR], vec![LL, LR]),
        _ => (vec![P, LL, LR], vec![P, PU, LL, LR]),
    }
}

/// `ExportOptions.plist` for `xcodebuild -exportArchive`.
#[must_use]
pub fn export_options(method: &str, team: &str, store: bool) -> String {
    let symbols = if store {
        "\t<key>uploadSymbols</key>\n\t<true/>\n"
    } else {
        ""
    };
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n\t<key>method</key>\n\t<string>{method}</string>\n\t<key>teamID</key>\n\t<string>{team}</string>\n\t<key>signingStyle</key>\n\t<string>automatic</string>\n\t<key>destination</key>\n\t<string>export</string>\n\t<key>manageAppVersionAndBuildNumber</key>\n\t<false/>\n{symbols}</dict>\n</plist>\n"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PBX: &str = "\t\t504EC3171FED79650016851F /* Debug */ = {\n\t\t\tbuildSettings = {\n\t\t\t\tCODE_SIGN_STYLE = Automatic;\n\t\t\t\tCURRENT_PROJECT_VERSION = 1;\n\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = 15.0;\n\t\t\t\tMARKETING_VERSION = 1.0;\n\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = com.mosim.test;\n\t\t\t\tTARGETED_DEVICE_FAMILY = \"1,2\";\n\t\t\t};\n\t\t};\n\t\t504EC3181FED79650016851F /* Release */ = {\n\t\t\tbuildSettings = {\n\t\t\t\tCODE_SIGN_STYLE = Automatic;\n\t\t\t\tCURRENT_PROJECT_VERSION = 1;\n\t\t\t\tMARKETING_VERSION = 1.0;\n\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = com.mosim.test;\n\t\t\t};\n\t\t};\n";

    const PLIST: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\">\n<dict>\n\t<key>CFBundleDisplayName</key>\n        <string>Test Game</string>\n\t<key>UIApplicationSceneManifest</key>\n\t<dict>\n\t\t<key>UISceneConfigurations</key>\n\t\t<dict>\n\t\t</dict>\n\t</dict>\n\t<key>UISupportedInterfaceOrientations</key>\n\t<array>\n\t\t<string>UIInterfaceOrientationPortrait</string>\n\t\t<string>UIInterfaceOrientationLandscapeLeft</string>\n\t\t<string>UIInterfaceOrientationLandscapeRight</string>\n\t</array>\n\t<key>UISupportedInterfaceOrientations~ipad</key>\n\t<array>\n\t\t<string>UIInterfaceOrientationPortrait</string>\n\t\t<string>UIInterfaceOrientationPortraitUpsideDown</string>\n\t\t<string>UIInterfaceOrientationLandscapeLeft</string>\n\t\t<string>UIInterfaceOrientationLandscapeRight</string>\n\t</array>\n</dict>\n</plist>\n";

    #[test]
    fn patches_the_template() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path();
        std::fs::create_dir_all(app.join("App.xcodeproj")).unwrap();
        std::fs::create_dir_all(app.join("App")).unwrap();
        std::fs::write(app.join("App.xcodeproj/project.pbxproj"), PBX).unwrap();
        std::fs::write(app.join("App/Info.plist"), PLIST).unwrap();
        let target: Target = serde_json::from_value(json!({
            "id": "ios", "platform": "ios", "builder": "web",
            "identity": { "name": "Wren & Hollow", "appId": "com.cosy.wrenhollow", "version": "1.4.0-beta.2", "orientation": "portrait" },
            "settings": { "minIos": "16.0", "devices": "iphone" },
            "signing": { "team": "N3MLJQ2JYA" }
        }))
        .unwrap();
        let ctx = PatchCtx {
            target: &target,
            build: 52,
            dev_server: true,
            icon: None,
        };
        let changes = patch(app, &ctx).unwrap();
        assert_eq!(changes.len(), 2, "{changes:?}");
        let pbx = std::fs::read_to_string(app.join("App.xcodeproj/project.pbxproj")).unwrap();
        assert_eq!(
            pbx.matches("PRODUCT_BUNDLE_IDENTIFIER = com.cosy.wrenhollow;")
                .count(),
            2
        );
        assert_eq!(pbx.matches("MARKETING_VERSION = 1.4.0;").count(), 2);
        assert_eq!(pbx.matches("CURRENT_PROJECT_VERSION = 52;").count(), 2);
        assert_eq!(pbx.matches("DEVELOPMENT_TEAM = N3MLJQ2JYA;").count(), 2);
        assert!(pbx.contains("IPHONEOS_DEPLOYMENT_TARGET = 16.0;"));
        assert!(pbx.contains("TARGETED_DEVICE_FAMILY = \"1\";"));
        let plist = std::fs::read_to_string(app.join("App/Info.plist")).unwrap();
        assert!(plist.contains("<string>Wren &amp; Hollow</string>"));
        assert!(plist.contains("NSAllowsLocalNetworking"));
        assert!(plist.contains("<key>UIRequiresFullScreen</key>\n\t<true/>"));
        assert!(plist.contains("<key>ITSAppUsesNonExemptEncryption</key>\n\t<false/>"));
        let phone = plist_entry("UISupportedInterfaceOrientations")
            .captures(&plist)
            .unwrap()[1]
            .to_owned();
        assert!(!phone.contains("Landscape"), "{phone}");
        // The scene manifest's nested dict survived.
        assert!(plist.contains("UISceneConfigurations"));
        assert!(plist.trim_end().ends_with("</dict>\n</plist>"));

        // Again: nothing to do. Then a release without a team drops it and the dev exception.
        assert_eq!(
            patch(app, &ctx).unwrap(),
            ["Xcode project already matches the target"]
        );
        let mut release = target.clone();
        release.signing.clear();
        let ctx = PatchCtx {
            target: &release,
            build: 52,
            dev_server: false,
            icon: None,
        };
        patch(app, &ctx).unwrap();
        let pbx = std::fs::read_to_string(app.join("App.xcodeproj/project.pbxproj")).unwrap();
        assert!(!pbx.contains("DEVELOPMENT_TEAM"));
        let plist = std::fs::read_to_string(app.join("App/Info.plist")).unwrap();
        assert!(!plist.contains("NSAppTransportSecurity"));
    }
}
