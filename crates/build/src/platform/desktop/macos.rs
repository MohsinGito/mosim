//! macOS signing and notarization (doc 16, Platforms › macOS): the certificate the app is
//! signed with (a Developer ID for everyone, Apple Development for this Mac and the team's), and
//! notarization with `notarytool` then stapling. Credentials stay in the keychain: notarization
//! uses a `notarytool` keychain profile the user stores once, so Mosim never holds a password.

use std::path::Path;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::builder::Step;
use crate::target::Target;
use crate::{Error, toolchain};

/// The `notarytool` keychain profile the doctor suggests creating.
pub const NOTARY_PROFILE: &str = "mosim-notary";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CertKind {
    /// Developer ID Application: runs on every Mac, can be notarized.
    DeveloperId,
    /// Apple Development: runs on this Mac (and the team's registered ones).
    Development,
    Other,
}

/// A code-signing identity in the login keychain.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SignIdentity {
    /// `Developer ID Application: Cosy Games (N3MLJQ2JYA)`.
    pub name: String,
    pub kind: CertKind,
}

impl SignIdentity {
    /// The name without its kind: what electron-builder's `identity` wants.
    #[must_use]
    pub fn short(&self) -> &str {
        self.name
            .split_once(": ")
            .map_or(self.name.as_str(), |(_, rest)| rest)
    }
}

/// Valid code-signing identities, Developer ID first.
#[must_use]
pub fn identities() -> Vec<SignIdentity> {
    if !cfg!(target_os = "macos") {
        return Vec::new();
    }
    toolchain::cached("macos.identities", || {
        Command::new("security")
            .args(["find-identity", "-v", "-p", "codesigning"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()
            .map(|o| parse_identities(&String::from_utf8_lossy(&o.stdout)))
            .unwrap_or_default()
    })
}

/// `  1) FD76E2… "Apple Development: Mohsin Iqbal (3Y94SV5PMP)"` lines.
#[must_use]
pub fn parse_identities(text: &str) -> Vec<SignIdentity> {
    let mut out: Vec<SignIdentity> = text
        .lines()
        .filter_map(|l| {
            let name = l.split_once('"')?.1.rsplit_once('"')?.0.to_owned();
            let kind = if name.starts_with("Developer ID Application:") {
                CertKind::DeveloperId
            } else if name.starts_with("Apple Development:") || name.starts_with("Mac Developer:") {
                CertKind::Development
            } else {
                CertKind::Other
            };
            Some(SignIdentity { name, kind })
        })
        .collect();
    out.dedup_by(|a, b| a.name == b.name);
    out.sort_by_key(|i| match i.kind {
        CertKind::DeveloperId => 0,
        CertKind::Development => 1,
        CertKind::Other => 2,
    });
    out
}

/// The identity a target signs with: `signing.identity` when set (`-` is ad hoc), else the
/// first Developer ID, else Apple Development. `None` signs ad hoc (this Mac only).
#[must_use]
pub fn identity_for(target: &Target) -> Option<SignIdentity> {
    let all = identities();
    match target
        .signing
        .get("identity")
        .and_then(Value::as_str)
        .map(str::trim)
    {
        Some("-") => None,
        Some(name) if !name.is_empty() => Some(
            all.into_iter()
                .find(|i| i.name == name || i.short() == name)
                .unwrap_or_else(|| SignIdentity {
                    name: name.to_owned(),
                    kind: if name.starts_with("Developer ID") {
                        CertKind::DeveloperId
                    } else {
                        CertKind::Development
                    },
                }),
        ),
        _ => all.into_iter().find(|i| i.kind != CertKind::Other),
    }
}

/// The `notarytool` keychain profile (`signing.notaryProfile`).
#[must_use]
pub fn notary_profile(target: &Target) -> Option<String> {
    target
        .signing
        .get("notaryProfile")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(str::to_owned)
}

/// The command that stores the profile (it asks for the Apple ID, team and an app-specific
/// password, and keeps them in the keychain).
#[must_use]
pub fn store_credentials_command(profile: &str) -> String {
    format!("xcrun notarytool store-credentials {profile}")
}

/// Notarizes and staples what `find` returns once the build exists (a `.dmg`, `.zip` or
/// `.pkg`), plus the `.app` that `find_app` returns. Blocking; output goes to the log.
pub fn notarize_steps(
    profile: &str,
    find: impl Fn() -> Option<std::path::PathBuf> + Send + Sync + 'static,
    find_app: impl Fn() -> Option<std::path::PathBuf> + Send + Sync + 'static,
) -> Vec<Step> {
    let find = std::sync::Arc::new(find);
    let submit = {
        let find = std::sync::Arc::clone(&find);
        let profile = profile.to_owned();
        Step::func(
            "Notarize",
            format!("xcrun notarytool submit … --keychain-profile {profile} --wait"),
            move |line| {
                let file = find().ok_or_else(|| {
                    Error::Invalid("nothing to notarize: the build left no .dmg or .zip".into())
                })?;
                line(&format!(
                    "uploading {} to Apple (a few minutes)",
                    file.display()
                ));
                let out = Command::new("xcrun")
                    .args(["notarytool", "submit"])
                    .arg(&file)
                    .args(["--keychain-profile", &profile, "--wait"])
                    .stdin(Stdio::null())
                    .output()
                    .map_err(|e| Error::Invalid(format!("notarytool: {e}")))?;
                let text = format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                for l in text.lines().filter(|l| !l.trim().is_empty()) {
                    line(l.trim_end());
                }
                if !out.status.success() || !notarized(&text) {
                    return Err(Error::Invalid(notary_error(&text)));
                }
                Ok(())
            },
        )
    };
    let staple = Step::func("Staple", "xcrun stapler staple", move |line| {
        let mut targets: Vec<std::path::PathBuf> = find_app().into_iter().collect();
        targets.extend(find().filter(|f| f.extension().is_some_and(|e| e == "dmg" || e == "pkg")));
        for t in targets {
            let ok = Command::new("xcrun")
                .args(["stapler", "staple"])
                .arg(&t)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success());
            if !ok {
                return Err(Error::Invalid(format!("could not staple {}", t.display())));
            }
            line(&format!("stapled {}", t.display()));
        }
        Ok(())
    });
    vec![submit, staple]
}

/// `status: Accepted` in `notarytool submit --wait` output.
#[must_use]
pub fn notarized(output: &str) -> bool {
    output
        .lines()
        .any(|l| l.trim().eq_ignore_ascii_case("status: Accepted"))
}

/// What went wrong, in one line, with what to do.
#[must_use]
pub fn notary_error(output: &str) -> String {
    if output.contains("No Keychain password item found")
        || output.contains("profile") && output.contains("not found")
    {
        return format!(
            "No notarization credentials in the keychain: run `{}` once in a terminal",
            store_credentials_command(NOTARY_PROFILE)
        );
    }
    if output.contains("status: Invalid") {
        return "Apple rejected the app: run `xcrun notarytool log <id> --keychain-profile …` for the reasons (usually an unsigned binary or a missing hardened runtime)".into();
    }
    output
        .lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty())
        .unwrap_or("notarization failed")
        .to_owned()
}

/// Whether `app` is signed, and by whom (`codesign -dv`).
#[must_use]
pub fn signed_by(app: &Path) -> Option<String> {
    let out = Command::new("codesign")
        .args(["-dv", "--verbose=2"])
        .arg(app)
        .stdin(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stderr);
    text.lines()
        .find_map(|l| l.strip_prefix("Authority="))
        .map(str::to_owned)
        .or_else(|| {
            text.contains("Signature=adhoc")
                .then(|| "ad hoc".to_owned())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_identities_developer_id_first() {
        let text = "  1) FD76E284 \"Apple Development: Mo Iqbal (3Y94SV5PMP)\"\n  2) 2BE05B5E \"Developer ID Application: Cosy Games (N3MLJQ2JYA)\"\n     2 valid identities found\n";
        let ids = parse_identities(text);
        assert_eq!(ids.len(), 2);
        assert_eq!(ids[0].kind, CertKind::DeveloperId);
        assert_eq!(ids[0].short(), "Cosy Games (N3MLJQ2JYA)");
        assert_eq!(ids[1].kind, CertKind::Development);
    }
}
