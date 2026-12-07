//! Store and host accounts (doc 16, Accounts): connected once per user, kept in the OS keychain
//! as one secret per account (`account-<kind>`, its fields as JSON), or in CI as
//! `MOSIM_SECRET_ACCOUNT_<KIND>`. Mosim shows what each one is ("Play: service account
//! publisher@…") and never shows the secret again. Agents never get them.

use std::collections::BTreeMap;

use mosim_project::fsutil;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use super::Pipeline;
use crate::secrets::Secrets;
use crate::{Error, Result, toolchain};

/// One field of an account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AccountField {
    pub key: String,
    pub label: String,
    /// Kept in the keychain and never shown again (a password, a key file's text).
    pub secret: bool,
    /// Pasted text spanning lines (a JSON key, a `.p8`).
    pub multiline: bool,
    pub hint: String,
}

/// A kind of account Publish steps use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AccountKind {
    /// `google-play`, `app-store-connect`, `itch`…
    pub id: String,
    pub label: String,
    /// What it unlocks.
    pub can: String,
    /// Where to make one.
    pub url: String,
    pub fields: Vec<AccountField>,
}

fn field(key: &str, label: &str, secret: bool, multiline: bool, hint: &str) -> AccountField {
    AccountField {
        key: key.to_owned(),
        label: label.to_owned(),
        secret,
        multiline,
        hint: hint.to_owned(),
    }
}

/// Every account kind.
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn kinds() -> Vec<AccountKind> {
    let k = |id: &str, label: &str, can: &str, url: &str, fields: Vec<AccountField>| AccountKind {
        id: id.to_owned(),
        label: label.to_owned(),
        can: can.to_owned(),
        url: url.to_owned(),
        fields,
    };
    vec![
        k(
            "google-play",
            "Google Play",
            "Upload to tracks, roll out, sync in-app products, upload R8 mappings",
            "https://developers.google.com/android-publisher/getting_started",
            vec![field(
                "serviceAccount",
                "Service account JSON",
                true,
                true,
                "A Google Cloud service account invited to Play Console as Release manager",
            )],
        ),
        k(
            "app-store-connect",
            "App Store Connect",
            "Upload builds, TestFlight groups, submit for review, in-app purchases",
            "https://appstoreconnect.apple.com/access/integrations/api",
            vec![
                field(
                    "keyId",
                    "Key ID",
                    false,
                    false,
                    "From Users and Access › Integrations",
                ),
                field(
                    "issuerId",
                    "Issuer ID",
                    false,
                    false,
                    "Shown above the keys list",
                ),
                field(
                    "key",
                    "Private key (.p8)",
                    true,
                    true,
                    "The AuthKey_….p8 file's text",
                ),
            ],
        ),
        k(
            "itch",
            "itch.io",
            "Push builds to channels with butler",
            "https://itch.io/user/settings/api-keys",
            vec![field(
                "apiKey",
                "API key",
                true,
                false,
                "itch.io › Settings › API keys",
            )],
        ),
        k(
            "steam",
            "Steam",
            "Upload depots and set a branch live with steamcmd",
            "https://partner.steamgames.com/doc/sdk/uploading",
            vec![
                field(
                    "username",
                    "Build account",
                    false,
                    false,
                    "A Steam account with Edit App Metadata and Publish rights",
                ),
                field(
                    "password",
                    "Password",
                    true,
                    false,
                    "Steam Guard asks for a code the first time",
                ),
            ],
        ),
        k(
            "s3",
            "S3-compatible storage",
            "Upload web builds to S3, Cloudflare R2, Google Cloud Storage (interop) or MinIO",
            "https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html",
            vec![
                field("accessKeyId", "Access key id", false, false, ""),
                field("secretAccessKey", "Secret access key", true, false, ""),
                field("region", "Region", false, false, "us-east-1; auto for R2"),
                field(
                    "endpoint",
                    "Endpoint",
                    false,
                    false,
                    "Empty for AWS; https://<account>.r2.cloudflarestorage.com for R2",
                ),
            ],
        ),
        k(
            "cloudflare",
            "Cloudflare",
            "Deploy to Pages, purge the CDN cache",
            "https://dash.cloudflare.com/profile/api-tokens",
            vec![
                field(
                    "token",
                    "API token",
                    true,
                    false,
                    "Pages: Edit and Cache Purge permissions",
                ),
                field("accountId", "Account ID", false, false, ""),
            ],
        ),
        k(
            "netlify",
            "Netlify",
            "Deploy web builds to a site",
            "https://app.netlify.com/user/applications#personal-access-tokens",
            vec![field("token", "Personal access token", true, false, "")],
        ),
        k(
            "vercel",
            "Vercel",
            "Deploy web builds to a project",
            "https://vercel.com/account/tokens",
            vec![field("token", "Token", true, false, "")],
        ),
        k(
            "ftp",
            "FTP / SFTP",
            "Upload web builds to your own server",
            "https://everything.curl.dev/usingcurl/uploads",
            vec![
                field(
                    "host",
                    "Host",
                    false,
                    false,
                    "sftp://example.com or ftp://example.com",
                ),
                field("username", "User", false, false, ""),
                field("password", "Password", true, false, ""),
            ],
        ),
        k(
            "sentry",
            "Sentry",
            "Upload source maps, dSYMs and R8 mappings",
            "https://sentry.io/settings/account/api/auth-tokens/",
            vec![
                field(
                    "token",
                    "Auth token",
                    true,
                    false,
                    "Scopes: project:releases, project:write",
                ),
                field("org", "Organization slug", false, false, ""),
                field("project", "Project slug", false, false, ""),
            ],
        ),
        k(
            "firebase",
            "Firebase",
            "Set Remote Config values, upload Crashlytics symbols",
            "https://console.firebase.google.com/project/_/settings/serviceaccounts/adminsdk",
            vec![
                field(
                    "serviceAccount",
                    "Service account JSON",
                    true,
                    true,
                    "Firebase › Project settings › Service accounts",
                ),
                field("projectId", "Project ID", false, false, ""),
            ],
        ),
        k(
            "discord",
            "Discord",
            "Post release messages to a channel",
            "https://support.discord.com/hc/en-us/articles/228383668",
            vec![field(
                "webhook",
                "Webhook URL",
                true,
                false,
                "Channel › Integrations › Webhooks",
            )],
        ),
        k(
            "slack",
            "Slack",
            "Post release messages to a channel",
            "https://api.slack.com/messaging/webhooks",
            vec![field(
                "webhook",
                "Webhook URL",
                true,
                false,
                "An incoming webhook",
            )],
        ),
    ]
}

#[must_use]
pub fn kind(id: &str) -> Option<AccountKind> {
    kinds().into_iter().find(|k| k.id == id)
}

/// The secret an account lives in.
#[must_use]
pub fn secret_name(kind: &str) -> String {
    format!("account-{kind}")
}

/// What Mosim may show about a connected account (no secrets), per machine.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AccountInfo {
    pub kind: String,
    /// "service account publisher@game.iam.gserviceaccount.com", "key ABC123".
    pub summary: String,
    pub connected: f64,
}

fn info_path() -> std::path::PathBuf {
    toolchain::home().join("accounts.json")
}

/// Accounts connected on this machine (their summaries; the secrets are in the keychain).
#[must_use]
pub fn connected() -> BTreeMap<String, AccountInfo> {
    fsutil::read_json(&info_path()).unwrap_or_default()
}

/// The account's fields from the keychain (or `MOSIM_SECRET_ACCOUNT_<KIND>` in CI).
pub fn read(secrets: &dyn Secrets, kind_id: &str) -> Result<Map<String, Value>> {
    let label = kind(kind_id).map_or_else(|| kind_id.to_owned(), |k| k.label);
    let raw = secrets.get(&secret_name(kind_id)).ok_or_else(|| {
        Error::Invalid(format!(
            "{label} isn't connected: Build › Publish › Accounts (in CI: {})",
            crate::secrets::env_name(&secret_name(kind_id))
        ))
    })?;
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(map)) => Ok(map),
        _ => Err(Error::Invalid(format!(
            "{label}'s saved account isn't readable: connect it again"
        ))),
    }
}

/// One field of an account, required.
pub fn need<'a>(account: &'a Map<String, Value>, kind_id: &str, key: &str) -> Result<&'a str> {
    account
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            Error::Invalid(format!(
                "the {kind_id} account has no {key}: connect it again"
            ))
        })
}

/// Checks a new account's fields and says what it is (shown, never the secret).
pub fn describe(kind_id: &str, fields: &Map<String, Value>) -> Result<String> {
    let k = kind(kind_id).ok_or_else(|| Error::Invalid(format!("no account kind {kind_id:?}")))?;
    for f in &k.fields {
        let ok = fields
            .get(&f.key)
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        let optional = f.key == "endpoint" || f.key == "region";
        if !ok && !optional {
            return Err(Error::Invalid(format!("{}: {} is empty", k.label, f.label)));
        }
    }
    let s = |key: &str| {
        fields
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned()
    };
    Ok(match kind_id {
        "google-play" | "firebase" => {
            let sa: Value = serde_json::from_str(&s("serviceAccount")).map_err(|_| {
                Error::Invalid("the service account isn't JSON: paste the whole file".into())
            })?;
            let email = sa["client_email"].as_str().ok_or_else(|| {
                Error::Invalid("the JSON has no client_email: is it a service account key?".into())
            })?;
            super::auth::pem_der(sa["private_key"].as_str().unwrap_or(""))?;
            if kind_id == "firebase" {
                format!("{email} · project {}", s("projectId"))
            } else {
                format!("service account {email}")
            }
        }
        "app-store-connect" => {
            super::auth::appstore_token(&s("keyId"), &s("issuerId"), &s("key"))?;
            format!("API key {}", s("keyId"))
        }
        "steam" => format!("build account {}", s("username")),
        "s3" => format!(
            "key {}…{}",
            s("accessKeyId").chars().take(4).collect::<String>(),
            if s("endpoint").is_empty() {
                String::new()
            } else {
                format!(" · {}", s("endpoint"))
            }
        ),
        "cloudflare" => format!("account {}", s("accountId")),
        "ftp" => format!("{}@{}", s("username"), s("host")),
        "sentry" => format!("{}/{}", s("org"), s("project")),
        "discord" | "slack" => {
            let url = s("webhook");
            if !url.starts_with("https://") {
                return Err(Error::Invalid(
                    "the webhook URL starts with https://".into(),
                ));
            }
            format!("webhook to {}", url.split('/').nth(2).unwrap_or(""))
        }
        _ => format!("{} connected", k.label),
    })
}

/// Records a connected account's summary (the caller stored the secret).
pub fn remember(kind_id: &str, summary: Option<String>) -> Result<BTreeMap<String, AccountInfo>> {
    let mut all = connected();
    match summary {
        Some(summary) => {
            all.insert(
                kind_id.to_owned(),
                AccountInfo {
                    kind: kind_id.to_owned(),
                    summary,
                    #[allow(clippy::cast_precision_loss)]
                    connected: crate::now_ms() as f64,
                },
            );
        }
        None => {
            all.remove(kind_id);
        }
    }
    fsutil::write_json(&info_path(), &all)?;
    Ok(all)
}

/// The account kinds a pipeline's steps need.
#[must_use]
pub fn needed(pipeline: &Pipeline) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for s in &pipeline.steps {
        if let Some(step) = super::steps::get(&s.uses)
            && let Some(k) = step.account(&s.args)
            && !out.iter().any(|o| o == k)
        {
            out.push(k.to_owned());
        }
    }
    out
}

/// The accounts a pipeline needs that aren't connected here.
#[must_use]
pub fn missing(pipeline: &Pipeline, connected: &BTreeMap<String, AccountInfo>) -> Vec<String> {
    needed(pipeline)
        .into_iter()
        .filter(|k| !connected.contains_key(k))
        .collect()
}
