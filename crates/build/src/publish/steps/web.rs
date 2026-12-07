//! Web hosts: `web.upload` (S3, Cloudflare R2, Google Cloud Storage's interop API, `MinIO`: any
//! S3 API, signed with AWS Signature V4), `cloudflare.pages`, `netlify`, `vercel`, `ftp` (FTP or
//! SFTP through curl), `cdn.purge` (Cloudflare) and `portal.zip` (`CrazyGames`, Poki).

use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use ring::hmac;
use serde_json::{Map, Value, json};
use sha2::Digest as _;

use super::{PublishStep, StepCtx, StepGroup, StepOutput, arg, need, require, version_line};
use crate::publish::http::{Request, encode};
use crate::target::{PlatformId, Target};
use crate::{Error, Result, format_bytes};

/// The folder of web files a run ships: the build's folder, or its zip unpacked.
fn web_files(ctx: &StepCtx<'_>) -> Result<PathBuf> {
    let artifact = ctx.artifact()?;
    if artifact.is_dir() {
        return Ok(artifact);
    }
    if artifact.extension().is_some_and(|e| e == "zip") {
        let into = ctx
            .project
            .local_dir()
            .join("build/publish-files")
            .join(&ctx.target.id);
        crate::toolchain::extract(&artifact, &into, false, None)?;
        return Ok(into);
    }
    Err(Error::Invalid(format!(
        "{} isn't a web build",
        artifact.display()
    )))
}

/// The build as a zip (hosts that take one): the artifact itself, or the folder zipped.
fn web_zip(ctx: &StepCtx<'_>) -> Result<PathBuf> {
    let artifact = ctx.artifact()?;
    if artifact.extension().is_some_and(|e| e == "zip") {
        return Ok(artifact);
    }
    let dest = ctx
        .project
        .local_dir()
        .join("build/publish-files")
        .join(format!("{}.zip", ctx.target.id));
    zip_dir(&artifact, &dest)?;
    Ok(dest)
}

fn zip_dir(dir: &Path, dest: &Path) -> Result<()> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| Error::io(parent.display().to_string(), e))?;
    }
    let file = std::fs::File::create(dest).map_err(|e| Error::io(dest.display().to_string(), e))?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for f in crate::report::measure(dir) {
        let data = std::fs::read(dir.join(&f.path)).map_err(|e| Error::io(f.path.clone(), e))?;
        zip.start_file(f.path.as_str(), opts)
            .map_err(|e| Error::Invalid(format!("zip: {e}")))?;
        zip.write_all(&data)
            .map_err(|e| Error::io(dest.display().to_string(), e))?;
    }
    zip.finish()
        .map_err(|e| Error::Invalid(format!("zip: {e}")))?;
    Ok(())
}

fn content_type(path: &str) -> &'static str {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "wasm" => "application/wasm",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "mp3" => "audio/mpeg",
        "ogg" | "oga" => "audio/ogg",
        "opus" => "audio/opus",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "txt" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        "webmanifest" => "application/manifest+json",
        _ => "application/octet-stream",
    }
}

/// Pages revalidate; hashed assets (`main-3f9a2c1b.js`) cache for a year; the rest an hour.
fn cache_control(path: &str) -> &'static str {
    let name = Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    let stem = name.split('.').next().unwrap_or("");
    let hashed = stem.rsplit(['-', '.', '_']).next().is_some_and(|h| {
        h.len() >= 8
            && h.chars().all(|c| c.is_ascii_alphanumeric())
            && h.chars().any(|c| c.is_ascii_digit())
    }) && stem.contains(['-', '_']);
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    if ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm") {
        "no-cache"
    } else if hashed {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=3600"
    }
}

// ---------------------------------------------------------------------------------------------
// S3 (Signature V4)

struct S3 {
    access: String,
    secret: String,
    region: String,
    endpoint: Option<String>,
    bucket: String,
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, key), data)
        .as_ref()
        .to_vec()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

/// `20261108T142233Z` and `20261108`.
fn amz_now() -> (String, String) {
    let secs = i64::try_from(crate::now_ms() / 1000).unwrap_or(0);
    let (y, mo, d) = crate::run::civil(secs.div_euclid(86_400));
    let s = secs.rem_euclid(86_400);
    let date = format!("{y:04}{mo:02}{d:02}");
    (
        format!("{date}T{:02}{:02}{:02}Z", s / 3600, (s % 3600) / 60, s % 60),
        date,
    )
}

impl S3 {
    /// The object's URL (path-style for a custom endpoint, virtual-hosted on AWS).
    fn url(&self, key: &str) -> (String, String, String) {
        let path_key: String = key.split('/').map(encode).collect::<Vec<_>>().join("/");
        if let Some(ep) = &self.endpoint {
            let ep = ep.trim_end_matches('/');
            let host = ep.split("://").nth(1).unwrap_or(ep).to_owned();
            let path = format!("/{}/{}", encode(&self.bucket), path_key);
            (format!("{ep}{path}"), host, path)
        } else {
            let host = format!("{}.s3.{}.amazonaws.com", self.bucket, self.region);
            let path = format!("/{path_key}");
            (format!("https://{host}{path}"), host, path)
        }
    }

    /// Signs a request (unsigned payload, allowed over HTTPS).
    fn sign(
        &self,
        method: &str,
        host: &str,
        path: &str,
        query: &str,
        extra: &[(String, String)],
    ) -> Vec<(String, String)> {
        let (amz_date, date) = amz_now();
        let mut headers: Vec<(String, String)> = vec![
            ("host".into(), host.to_owned()),
            ("x-amz-content-sha256".into(), "UNSIGNED-PAYLOAD".into()),
            ("x-amz-date".into(), amz_date.clone()),
        ];
        headers.extend(
            extra
                .iter()
                .map(|(k, v)| (k.to_ascii_lowercase(), v.trim().to_owned())),
        );
        headers.sort();
        let signed = headers
            .iter()
            .map(|(k, _)| k.as_str())
            .collect::<Vec<_>>()
            .join(";");
        let canonical_headers = headers.iter().fold(String::new(), |mut out, (k, v)| {
            let _ = writeln!(out, "{k}:{v}");
            out
        });
        let canonical =
            format!("{method}\n{path}\n{query}\n{canonical_headers}\n{signed}\nUNSIGNED-PAYLOAD");
        let scope = format!("{date}/{}/s3/aws4_request", self.region);
        let to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
            hex(&sha2::Sha256::digest(canonical.as_bytes()))
        );
        let k = hmac_sha256(format!("AWS4{}", self.secret).as_bytes(), date.as_bytes());
        let k = hmac_sha256(&k, self.region.as_bytes());
        let k = hmac_sha256(&k, b"s3");
        let k = hmac_sha256(&k, b"aws4_request");
        let sig = hex(&hmac_sha256(&k, to_sign.as_bytes()));
        let mut out: Vec<(String, String)> =
            headers.into_iter().filter(|(k, _)| k != "host").collect();
        out.push((
            "Authorization".into(),
            format!(
                "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed}, Signature={sig}",
                self.access
            ),
        ));
        out
    }
}

fn s3_from(ctx: &StepCtx<'_>, args: &Map<String, Value>) -> Result<S3> {
    let a = ctx.account("s3")?;
    let get = |k: &str| {
        a.get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    Ok(S3 {
        access: crate::publish::accounts::need(&a, "s3", "accessKeyId")?.to_owned(),
        secret: crate::publish::accounts::need(&a, "s3", "secretAccessKey")?.to_owned(),
        region: get("region").unwrap_or_else(|| "us-east-1".into()),
        endpoint: get("endpoint"),
        bucket: need(args, "bucket")?.to_owned(),
    })
}

/// `web.upload`.
pub struct WebUpload;

impl PublishStep for WebUpload {
    fn id(&self) -> &'static str {
        "web.upload"
    }
    fn group(&self) -> StepGroup {
        StepGroup::WebHosts
    }
    fn summary(&self) -> &'static str {
        "Uploads the web build to S3-compatible storage (S3, R2, GCS, MinIO) with cache headers"
    }
    fn args(&self) -> &'static str {
        "bucket, prefix?"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("s3")
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        t: &Target,
        args: &Map<String, Value>,
    ) -> Vec<String> {
        let mut out = require(args, &["bucket"]);
        if t.platform != PlatformId::Web {
            out.push(format!("{} isn't a web target", t.id));
        }
        out
    }
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        format!(
            "Upload {} to s3://{}/{}",
            version_line(vars),
            arg(args, "bucket").unwrap_or("?"),
            arg(args, "prefix").unwrap_or("")
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let s3 = s3_from(ctx, args)?;
        let prefix = arg(args, "prefix")
            .unwrap_or("")
            .trim_matches('/')
            .to_owned();
        let files = if ctx.pending() {
            Vec::new()
        } else {
            crate::report::measure(&web_files(ctx)?)
        };
        let total: u64 = files.iter().map(|f| f.bytes).sum();
        if ctx.dry {
            let (url, host, path) = s3.url("");
            let path = path.trim_end_matches('/').to_owned();
            let path = if path.is_empty() {
                "/".to_owned()
            } else {
                path
            };
            let query = "list-type=2&max-keys=1";
            let headers = s3.sign("GET", &host, &path, query, &[]);
            let base = url.trim_end_matches('/');
            let mut req = Request::get(format!("{base}?{query}"));
            for (k, v) in headers {
                req = req.header(&k, v);
            }
            let res = ctx.http().send(&req)?;
            if !res.ok() {
                return Err(Error::Invalid(format!(
                    "the bucket said HTTP {}: {}",
                    res.status,
                    res.text().chars().take(200).collect::<String>()
                )));
            }
            return Ok(StepOutput::said(format!(
                "the bucket answers: will upload {} files ({})",
                files.len(),
                format_bytes(total)
            )));
        }
        let dir = web_files(ctx)?;
        for (i, f) in files.iter().enumerate() {
            let key = if prefix.is_empty() {
                f.path.clone()
            } else {
                format!("{prefix}/{}", f.path)
            };
            let (url, host, path) = s3.url(&key);
            let extra = vec![
                ("Content-Type".to_owned(), content_type(&f.path).to_owned()),
                (
                    "Cache-Control".to_owned(),
                    cache_control(&f.path).to_owned(),
                ),
            ];
            let headers = s3.sign("PUT", &host, &path, "", &extra);
            let mut req = Request::new("PUT", url);
            req.body = crate::publish::http::Body::File(dir.join(&f.path));
            for (k, v) in headers {
                req = req.header(&k, v);
            }
            let res = ctx.http().send(&req)?;
            if !res.ok() {
                return Err(Error::Invalid(format!(
                    "{key}: HTTP {} {}",
                    res.status,
                    res.text().chars().take(200).collect::<String>()
                )));
            }
            if i % 25 == 0 || i + 1 == files.len() {
                ctx.say(&format!("{}/{} {}", i + 1, files.len(), key));
            }
        }
        Ok(StepOutput::said(format!(
            "uploaded {} files ({})",
            files.len(),
            format_bytes(total)
        )))
    }
}

// ---------------------------------------------------------------------------------------------
// Cloudflare, Netlify, Vercel

const CLOUDFLARE: &str = "https://api.cloudflare.com/client/v4";

/// `cloudflare.pages`.
pub struct CloudflarePages;

impl PublishStep for CloudflarePages {
    fn id(&self) -> &'static str {
        "cloudflare.pages"
    }
    fn group(&self) -> StepGroup {
        StepGroup::WebHosts
    }
    fn summary(&self) -> &'static str {
        "Deploys the web build to a Cloudflare Pages project (wrangler)"
    }
    fn args(&self) -> &'static str {
        "project, branch?"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("cloudflare")
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        _t: &Target,
        args: &Map<String, Value>,
    ) -> Vec<String> {
        require(args, &["project"])
    }
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        format!(
            "Deploy {} to Cloudflare Pages · {}",
            version_line(vars),
            arg(args, "project").unwrap_or("?")
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let project = need(args, "project")?.to_owned();
        let a = ctx.account("cloudflare")?;
        let token = crate::publish::accounts::need(&a, "cloudflare", "token")?.to_owned();
        let account = crate::publish::accounts::need(&a, "cloudflare", "accountId")?.to_owned();
        if ctx.dry {
            let info = ctx
                .http()
                .send(
                    &Request::get(format!(
                        "{CLOUDFLARE}/accounts/{account}/pages/projects/{}",
                        encode(&project)
                    ))
                    .bearer(&token),
                )?
                .expect_json("Cloudflare Pages")?;
            return Ok(StepOutput::said(format!(
                "Cloudflare has the project: will deploy to {}",
                info["result"]["subdomain"].as_str().unwrap_or(&project)
            )));
        }
        let dir = web_files(ctx)?;
        let npx = super::find_tool("npx", &[], "install Node from https://nodejs.org")?;
        let mut cmd_args = vec![
            "--yes".into(),
            "wrangler@4".into(),
            "pages".into(),
            "deploy".into(),
            dir.display().to_string(),
            "--project-name".into(),
            project.clone(),
            "--commit-dirty=true".into(),
        ];
        if let Some(b) = arg(args, "branch") {
            cmd_args.extend(["--branch".into(), b.to_owned()]);
        }
        let lines = ctx.exec(
            &npx,
            &cmd_args,
            &[
                ("CLOUDFLARE_API_TOKEN".into(), token),
                ("CLOUDFLARE_ACCOUNT_ID".into(), account),
            ],
            None,
        )?;
        let url = lines.iter().rev().find_map(|l| {
            l.split_whitespace()
                .find(|w| w.starts_with("https://"))
                .map(str::to_owned)
        });
        let mut out = StepOutput::said(format!("deployed to Pages · {project}"));
        if let Some(u) = url {
            out = out.link(u);
        }
        Ok(out)
    }
}

const NETLIFY: &str = "https://api.netlify.com/api/v1";

/// `netlify`.
pub struct Netlify;

impl PublishStep for Netlify {
    fn id(&self) -> &'static str {
        "netlify"
    }
    fn group(&self) -> StepGroup {
        StepGroup::WebHosts
    }
    fn summary(&self) -> &'static str {
        "Deploys the web build to a Netlify site (a zip deploy; `draft: true` for a preview URL)"
    }
    fn args(&self) -> &'static str {
        "site (id or name.netlify.app), draft?: bool"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("netlify")
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        _t: &Target,
        args: &Map<String, Value>,
    ) -> Vec<String> {
        require(args, &["site"])
    }
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        format!(
            "Deploy {} to Netlify · {}",
            version_line(vars),
            arg(args, "site").unwrap_or("?")
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let site = need(args, "site")?.to_owned();
        let token = crate::publish::accounts::need(&ctx.account("netlify")?, "netlify", "token")?
            .to_owned();
        let info = ctx
            .http()
            .send(&Request::get(format!("{NETLIFY}/sites/{}", encode(&site))).bearer(&token))?
            .expect_json("Netlify (the site)")?;
        let id = info["id"].as_str().unwrap_or(&site).to_owned();
        if ctx.dry {
            return Ok(StepOutput::said(format!(
                "Netlify has {}: will deploy",
                info["ssl_url"].as_str().unwrap_or(&site)
            )));
        }
        let zip = web_zip(ctx)?;
        let draft = args.get("draft").and_then(Value::as_bool).unwrap_or(false);
        let deploy = ctx
            .http()
            .send(
                &Request::post(format!(
                    "{NETLIFY}/sites/{id}/deploys{}",
                    if draft { "?draft=true" } else { "" }
                ))
                .bearer(&token)
                .file(zip, "application/zip"),
            )?
            .expect_json("Netlify (deploy)")?;
        let url = deploy["deploy_ssl_url"]
            .as_str()
            .or_else(|| deploy["ssl_url"].as_str())
            .unwrap_or("")
            .to_owned();
        Ok(StepOutput::said(format!("deployed {}", deploy["id"].as_str().unwrap_or(""))).link(url))
    }
}

/// `vercel`.
pub struct Vercel;

impl PublishStep for Vercel {
    fn id(&self) -> &'static str {
        "vercel"
    }
    fn group(&self) -> StepGroup {
        StepGroup::WebHosts
    }
    fn summary(&self) -> &'static str {
        "Deploys the web build to a Vercel project (production unless `preview: true`)"
    }
    fn args(&self) -> &'static str {
        "project (id), team? (id), preview?: bool"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("vercel")
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        _t: &Target,
        args: &Map<String, Value>,
    ) -> Vec<String> {
        require(args, &["project"])
    }
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        format!(
            "Deploy {} to Vercel · {}",
            version_line(vars),
            arg(args, "project").unwrap_or("?")
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let project = need(args, "project")?.to_owned();
        let token =
            crate::publish::accounts::need(&ctx.account("vercel")?, "vercel", "token")?.to_owned();
        let team = arg(args, "team").map(str::to_owned);
        let q = team
            .as_deref()
            .map(|t| format!("?teamId={}", encode(t)))
            .unwrap_or_default();
        let info = ctx
            .http()
            .send(
                &Request::get(format!(
                    "https://api.vercel.com/v9/projects/{}{q}",
                    encode(&project)
                ))
                .bearer(&token),
            )?
            .expect_json("Vercel (the project)")?;
        if ctx.dry {
            return Ok(StepOutput::said(format!(
                "Vercel has {}: will deploy",
                info["name"].as_str().unwrap_or(&project)
            )));
        }
        let dir = web_files(ctx)?;
        let npx = super::find_tool("npx", &[], "install Node from https://nodejs.org")?;
        let mut cmd_args = vec![
            "--yes".into(),
            "vercel@latest".into(),
            "deploy".into(),
            dir.display().to_string(),
            "--yes".into(),
        ];
        if !args
            .get("preview")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            cmd_args.push("--prod".into());
        }
        let mut env = vec![
            ("VERCEL_TOKEN".to_owned(), token),
            (
                "VERCEL_PROJECT_ID".to_owned(),
                info["id"].as_str().unwrap_or(&project).to_owned(),
            ),
        ];
        if let Some(t) = team.or_else(|| info["accountId"].as_str().map(str::to_owned)) {
            env.push(("VERCEL_ORG_ID".to_owned(), t));
        }
        let lines = ctx.exec(&npx, &cmd_args, &env, None)?;
        let url = lines.iter().rev().find_map(|l| {
            l.split_whitespace()
                .find(|w| w.starts_with("https://"))
                .map(str::to_owned)
        });
        let mut out = StepOutput::said("deployed to Vercel");
        if let Some(u) = url {
            out = out.link(u);
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------------------------------------
// FTP / SFTP, CDN purge, portals

/// Runs curl with a config on stdin (credentials stay off the command line).
fn curl_config(ctx: &mut StepCtx<'_>, config: &str) -> Result<Vec<String>> {
    let mut child = Command::new("curl")
        .args(["--config", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Error::io("curl", e))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(config.as_bytes());
    }
    let out = child.wait_with_output().map_err(|e| Error::io("curl", e))?;
    let lines: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::to_owned)
        .collect();
    if !out.status.success() {
        return Err(Error::Invalid(
            String::from_utf8_lossy(&out.stderr).trim().to_owned(),
        ));
    }
    for l in lines.iter().take(20) {
        ctx.say(l);
    }
    Ok(lines)
}

fn cq(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// `ftp`.
pub struct Ftp;

impl PublishStep for Ftp {
    fn id(&self) -> &'static str {
        "ftp"
    }
    fn group(&self) -> StepGroup {
        StepGroup::WebHosts
    }
    fn summary(&self) -> &'static str {
        "Uploads the web build to your server over FTP or SFTP"
    }
    fn args(&self) -> &'static str {
        "path (remote folder)"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("ftp")
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        _t: &Target,
        args: &Map<String, Value>,
    ) -> Vec<String> {
        require(args, &["path"])
    }
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        format!(
            "Upload {} to {}",
            version_line(vars),
            arg(args, "path").unwrap_or("?")
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let a = ctx.account("ftp")?;
        let host = crate::publish::accounts::need(&a, "ftp", "host")?
            .trim_end_matches('/')
            .to_owned();
        let user = format!(
            "{}:{}",
            crate::publish::accounts::need(&a, "ftp", "username")?,
            crate::publish::accounts::need(&a, "ftp", "password")?
        );
        let path = need(args, "path")?.trim_matches('/').to_owned();
        let base = format!("{host}/{path}/");
        let mut config = format!("silent\nshow-error\nuser = {}\n", cq(&user));
        if ctx.dry {
            let _ = write!(config, "list-only\nurl = {}\n", cq(&base));
            curl_config(ctx, &config)?;
            return Ok(StepOutput::said(format!(
                "the server answers: will upload to {base}"
            )));
        }
        let dir = web_files(ctx)?;
        let files = crate::report::measure(&dir);
        config.push_str("ftp-create-dirs\n");
        for f in &files {
            let url = format!(
                "{base}{}",
                f.path.split('/').map(encode).collect::<Vec<_>>().join("/")
            );
            let _ = write!(
                config,
                "upload-file = {}\nurl = {}\n",
                cq(&dir.join(&f.path).display().to_string()),
                cq(&url)
            );
        }
        curl_config(ctx, &config)?;
        Ok(StepOutput::said(format!(
            "uploaded {} files to {base}",
            files.len()
        )))
    }
}

/// `cdn.purge`.
pub struct CdnPurge;

impl PublishStep for CdnPurge {
    fn id(&self) -> &'static str {
        "cdn.purge"
    }
    fn group(&self) -> StepGroup {
        StepGroup::WebHosts
    }
    fn summary(&self) -> &'static str {
        "Purges a Cloudflare zone's cache so players get the new build"
    }
    fn args(&self) -> &'static str {
        "zone (zone id)"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("cloudflare")
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        _t: &Target,
        args: &Map<String, Value>,
    ) -> Vec<String> {
        require(args, &["zone"])
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        format!(
            "Purge the CDN cache · zone {}",
            arg(args, "zone").unwrap_or("?")
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let zone = need(args, "zone")?.to_owned();
        let token =
            crate::publish::accounts::need(&ctx.account("cloudflare")?, "cloudflare", "token")?
                .to_owned();
        if ctx.dry {
            let z = ctx
                .http()
                .send(
                    &Request::get(format!("{CLOUDFLARE}/zones/{}", encode(&zone))).bearer(&token),
                )?
                .expect_json("Cloudflare (the zone)")?;
            return Ok(StepOutput::said(format!(
                "will purge {}",
                z["result"]["name"].as_str().unwrap_or(&zone)
            )));
        }
        ctx.http()
            .send(
                &Request::post(format!("{CLOUDFLARE}/zones/{}/purge_cache", encode(&zone)))
                    .bearer(&token)
                    .json(&json!({ "purge_everything": true })),
            )?
            .expect_json("Cloudflare (purge)")?;
        Ok(StepOutput::said("cache purged"))
    }
}

/// A portal: its SDK's marker in the game's files and where uploads go.
fn portal(id: &str) -> Option<(&'static str, &'static [&'static str], &'static str)> {
    match id {
        "crazygames" => Some((
            "CrazyGames",
            &["sdk.crazygames.com", "CrazyGames.SDK", "crazygames-sdk"],
            "https://developer.crazygames.com/",
        )),
        "poki" => Some((
            "Poki",
            &["game-cdn.poki.com", "PokiSDK", "poki-sdk"],
            "https://developers.poki.com/",
        )),
        _ => None,
    }
}

/// `portal.zip`.
pub struct PortalZip;

impl PublishStep for PortalZip {
    fn id(&self) -> &'static str {
        "portal.zip"
    }
    fn group(&self) -> StepGroup {
        StepGroup::WebHosts
    }
    fn summary(&self) -> &'static str {
        "Checks the web zip for a portal (index.html at its root, the portal's SDK hooked up) and opens its upload page"
    }
    fn args(&self) -> &'static str {
        "portal: crazygames | poki"
    }
    fn check(
        &self,
        _p: &mosim_project::Project,
        t: &Target,
        args: &Map<String, Value>,
    ) -> Vec<String> {
        let mut out = Vec::new();
        match arg(args, "portal") {
            Some(p) if portal(p).is_some() => {}
            Some(p) => out.push(format!("portal {p:?}: crazygames or poki")),
            None => out.push("needs `portal`".into()),
        }
        if t.platform != PlatformId::Web {
            out.push(format!("{} isn't a web target", t.id));
        }
        out
    }
    fn describe(&self, args: &Map<String, Value>, vars: &Map<String, Value>) -> String {
        format!(
            "Make the {} zip of {}",
            arg(args, "portal")
                .and_then(portal)
                .map_or("portal", |p| p.0),
            version_line(vars)
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let id = need(args, "portal")?.to_owned();
        let (label, markers, url) =
            portal(&id).ok_or_else(|| Error::Invalid(format!("no portal {id:?}")))?;
        if ctx.pending() {
            return Ok(StepOutput::said(format!(
                "will check the new build for {label}'s SDK"
            )));
        }
        let dir = web_files(ctx)?;
        if !dir.join("index.html").is_file() {
            return Err(Error::Invalid(format!(
                "{label} wants index.html at the zip's root"
            )));
        }
        let hooked = crate::report::measure(&dir).iter().any(|f| {
            let ext = Path::new(&f.path)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("");
            matches!(ext, "html" | "js")
                && std::fs::read_to_string(dir.join(&f.path))
                    .is_ok_and(|t| markers.iter().any(|m| t.contains(m)))
        });
        if !hooked {
            return Err(Error::Invalid(format!(
                "the build doesn't load {label}'s SDK: hook it up (ads, gameplay start/stop) before uploading"
            )));
        }
        if ctx.dry {
            return Ok(StepOutput::said(format!(
                "{label}'s SDK is hooked up: will make the zip"
            )));
        }
        let zip = web_zip(ctx)?;
        let dest = ctx
            .project
            .local_dir()
            .join("build/portals")
            .join(format!("{id}-{}.zip", ctx.var_str("version")));
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| Error::io(parent.display().to_string(), e))?;
        }
        std::fs::copy(&zip, &dest).map_err(|e| Error::io(dest.display().to_string(), e))?;
        Ok(StepOutput::said(format!(
            "{} is ready: upload it on {label}'s developer portal",
            ctx.project.relative(&dest).unwrap_or_default()
        ))
        .link(url))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sigv4_matches_aws_example() {
        // AWS's documented signing-key example (Signature V4, "Examples of how to derive a signing key").
        let k = hmac_sha256(b"AWS4wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", b"20120215");
        let k = hmac_sha256(&k, b"us-east-1");
        let k = hmac_sha256(&k, b"iam");
        let k = hmac_sha256(&k, b"aws4_request");
        assert_eq!(
            hex(&k),
            "f4780e2d9f65fa895f9c67b32ce1baf0b0d8a43505a000a1a9e090d414db404d"
        );
    }
}
