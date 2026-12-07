//! Packing a playable: its page (`src/index.html`, built with the project's Vite when the page
//! has module scripts) becomes one HTML file with every script, style, picture and sound inside
//! it, then one file per network with the network's own tags and install call, checked against
//! its rules. Sizes are measured from the files made.

use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::Command;

use base64::Engine as _;
use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::networks::{self, Network, NetworkPackage};
use super::{OUT, PlayableDoc, PlayableState, SRC, dir, open};
use crate::error::{Error, Result};
use crate::studio::destinations::ExportCheck;

/// The live view's file in `out/`.
pub const PREVIEW: &str = "playable.html";
/// What the last pack made, in `out/`.
pub const RECORD: &str = "files.json";
/// Where Vite builds to, in `out/`.
const BUILD: &str = ".build";
const HELPER: &str = include_str!("helper.js");

/// What a packed file is made of, in bytes (measured from what's inside it).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SizeParts {
    #[ts(type = "number")]
    pub pictures: u64,
    #[ts(type = "number")]
    pub sound: u64,
    #[ts(type = "number")]
    pub video: u64,
    #[ts(type = "number")]
    pub fonts: u64,
    /// Everything else: code, styles, the page.
    #[ts(type = "number")]
    pub code: u64,
}

/// One network's file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PackedFile {
    pub network: String,
    /// Project-relative.
    pub path: String,
    #[ts(type = "number")]
    pub bytes: u64,
    /// Files in it (a zip's count; 1 for an HTML file).
    pub files: u32,
    pub parts: SizeParts,
    pub checks: Vec<ExportCheck>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PackOutcome {
    pub state: PlayableState,
    /// Things worth knowing (files left outside, links to the internet).
    pub notes: Vec<String>,
}

fn io(path: &Path, e: &std::io::Error) -> Error {
    Error::Invalid(format!("{}: {e}", path.display()))
}

fn mime(path: &str) -> &'static str {
    let ext = path
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "json" => "application/json",
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        _ => "application/octet-stream",
    }
}

fn remote(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://") || url.starts_with("//")
}

/// A local file a page or style names, inside `root` (never outside it).
fn local(root: &Path, from: &Path, url: &str) -> Option<PathBuf> {
    if remote(url) || url.starts_with("data:") || url.starts_with('#') || url.is_empty() {
        return None;
    }
    let clean = url.split(['?', '#']).next().unwrap_or_default();
    let rel = clean.trim_start_matches("./");
    let path = if let Some(abs) = rel.strip_prefix('/') {
        root.join(abs)
    } else {
        from.join(rel)
    };
    let path = path.canonicalize().ok()?;
    let root = root.canonicalize().ok()?;
    (path.starts_with(&root) && path.is_file()).then_some(path)
}

fn data_url(path: &Path) -> Result<String> {
    let bytes = std::fs::read(path).map_err(|e| io(path, &e))?;
    Ok(format!(
        "data:{};base64,{}",
        mime(&path.to_string_lossy()),
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// Puts the pictures and fonts a style names (`url(...)`) inside it.
fn inline_css(root: &Path, from: &Path, css: &str, notes: &mut Vec<String>) -> Result<String> {
    let re = regex::Regex::new(r#"url\(\s*['"]?([^'")]+)['"]?\s*\)"#).expect("valid regex");
    let mut out = String::with_capacity(css.len());
    let mut last = 0;
    for c in re.captures_iter(css) {
        let (all, url) = (c.get(0).expect("match"), &c[1]);
        out.push_str(&css[last..all.start()]);
        if let Some(p) = local(root, from, url) {
            let _ = write!(out, "url(\"{}\")", data_url(&p)?);
        } else {
            if remote(url) {
                notes.push(format!("A style loads {url} from the internet"));
            }
            out.push_str(all.as_str());
        }
        last = all.end();
    }
    out.push_str(&css[last..]);
    Ok(out)
}

fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let re = regex::Regex::new(&format!(r#"(?i)\s{name}\s*=\s*["']([^"']*)["']"#)).ok()?;
    re.captures(tag).and_then(|c| c.get(1)).map(|m| m.as_str())
}

fn without(tag: &str, names: &[&str]) -> String {
    let mut out = tag.to_owned();
    for n in names {
        let re = regex::Regex::new(&format!(r#"(?i)\s{n}(\s*=\s*["'][^"']*["'])?"#))
            .expect("valid regex");
        out = re.replace_all(&out, "").into_owned();
    }
    out
}

/// One HTML page with everything it loads from `root` inside it: scripts, styles, and the
/// pictures, sounds and fonts the page and its styles name. What it loads from the internet is
/// left as is and noted.
pub fn inline_page(root: &Path, notes: &mut Vec<String>) -> Result<String> {
    let index = root.join("index.html");
    let html = std::fs::read_to_string(&index).map_err(|e| io(&index, &e))?;
    // Scripts.
    let script = regex::Regex::new(r"(?is)<script\b([^>]*)>\s*</script>").expect("valid regex");
    let mut out = String::with_capacity(html.len());
    let mut last = 0;
    for c in script.captures_iter(&html) {
        let (all, attrs) = (c.get(0).expect("match"), &c[1]);
        out.push_str(&html[last..all.start()]);
        last = all.end();
        let Some(src) = attr(attrs, "src") else {
            out.push_str(all.as_str());
            continue;
        };
        if let Some(p) = local(root, root, src) {
            let code = std::fs::read_to_string(&p).map_err(|e| io(&p, &e))?;
            let keep = without(attrs, &["src", "crossorigin", "defer", "async"]);
            let _ = write!(
                out,
                "<script{keep}>{}</script>",
                code.replace("</script", "<\\/script")
            );
        } else {
            if remote(src) {
                notes.push(format!("A script loads {src} from the internet"));
            } else {
                notes.push(format!("{src} isn't in the playable's folder"));
            }
            out.push_str(all.as_str());
        }
    }
    out.push_str(&html[last..]);
    // Styles, then every other file a tag names.
    let link = regex::Regex::new(r"(?is)<link\b[^>]*>").expect("valid regex");
    let html = out;
    let mut out = String::with_capacity(html.len());
    let mut last = 0;
    for m in link.find_iter(&html) {
        out.push_str(&html[last..m.start()]);
        last = m.end();
        let tag = m.as_str();
        let rel = attr(tag, "rel").unwrap_or_default().to_ascii_lowercase();
        let href = attr(tag, "href").unwrap_or_default();
        match local(root, root, href) {
            Some(p) if rel == "stylesheet" => {
                let css = std::fs::read_to_string(&p).map_err(|e| io(&p, &e))?;
                let from = p
                    .parent()
                    .map_or_else(|| root.to_path_buf(), Path::to_path_buf);
                let css = inline_css(root, &from, &css, notes)?;
                let _ = write!(out, "<style>{css}</style>");
            }
            Some(p) => {
                out.push_str(&tag.replacen(href, &data_url(&p)?, 1));
            }
            None => {
                if remote(href) && rel != "preconnect" && rel != "dns-prefetch" {
                    notes.push(format!("A link loads {href} from the internet"));
                }
                out.push_str(tag);
            }
        }
    }
    out.push_str(&html[last..]);
    inline_files(root, &out, notes)
}

/// Puts the pictures, sounds and videos tags name, and what inline styles name, inside the page.
fn inline_files(root: &Path, html: &str, notes: &mut Vec<String>) -> Result<String> {
    let media = regex::Regex::new(
        r#"(?is)(<(?:img|audio|video|source|input)\b[^>]*?\ssrc\s*=\s*)["']([^"']+)["']"#,
    )
    .expect("valid regex");
    let mut out = String::with_capacity(html.len());
    let mut last = 0;
    for c in media.captures_iter(html) {
        let (all, head, src) = (c.get(0).expect("match"), &c[1], &c[2]);
        out.push_str(&html[last..all.start()]);
        last = all.end();
        if let Some(p) = local(root, root, src) {
            let _ = write!(out, "{head}\"{}\"", data_url(&p)?);
        } else {
            if remote(src) {
                notes.push(format!("The page loads {src} from the internet"));
            }
            out.push_str(all.as_str());
        }
    }
    out.push_str(&html[last..]);
    // Inline styles in the page.
    let style = regex::Regex::new(r"(?is)(<style\b[^>]*>)(.*?)(</style>)").expect("valid regex");
    let html = out;
    let mut out = String::with_capacity(html.len());
    let mut last = 0;
    for c in style.captures_iter(&html) {
        let all = c.get(0).expect("match");
        out.push_str(&html[last..all.start()]);
        last = all.end();
        out.push_str(&c[1]);
        out.push_str(&inline_css(root, root, &c[2], notes)?);
        out.push_str(&c[3]);
    }
    out.push_str(&html[last..]);
    Ok(out)
}

/// What's inside a page, by kind: the `data:` files in it, the rest code.
fn parts_of(html: &str) -> SizeParts {
    let re = regex::Regex::new(r"data:([a-z]+)/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+")
        .expect("valid regex");
    let mut p = SizeParts::default();
    let mut inside = 0u64;
    for c in re.captures_iter(html) {
        let n = c.get(0).map_or(0, |m| m.as_str().len()) as u64;
        inside += n;
        match &c[1] {
            "image" => p.pictures += n,
            "audio" => p.sound += n,
            "video" => p.video += n,
            "font" => p.fonts += n,
            _ => inside -= n,
        }
    }
    p.code = (html.len() as u64).saturating_sub(inside);
    p
}

fn orientation(doc: &PlayableDoc) -> (&'static str, u8) {
    match doc.orientation.as_str() {
        "landscape" => ("landscape", 2),
        "both" => ("portrait,landscape", 0),
        _ => ("portrait", 1),
    }
}

/// The page for one network (`None` = Studio's live view): the network's tags, then the
/// settings and Mosim's helper, at the top of `<head>`; the network's closing tags at the end
/// of `<body>`.
fn wrap(page: &str, doc: &PlayableDoc, net: Option<&Network>) -> String {
    let (orient, _) = orientation(doc);
    let store = doc
        .store
        .ios
        .clone()
        .or_else(|| doc.store.android.clone())
        .unwrap_or_default();
    let boot = serde_json::json!({
        "network": net.map_or("preview", |n| n.id.as_str()),
        "doc": doc,
        "store": store,
    });
    let boot = serde_json::to_string(&boot)
        .unwrap_or_default()
        .replace("</", "<\\/");
    let helper = HELPER.replace("// {install}", net.map_or("", |n| n.install.as_str()));
    let mut head = String::new();
    for t in net.map(|n| n.head.as_slice()).unwrap_or_default() {
        head.push_str(&t.replace("{orientation}", orient));
    }
    let _ = write!(
        head,
        "<script>window.__mosimPlayable={boot};</script><script>{helper}</script>"
    );
    let mut page = page.to_owned();
    let open_head = regex::Regex::new(r"(?i)<head(\s[^>]*)?>").expect("valid regex");
    match open_head.find(&page).map(|m| m.end()) {
        Some(end) => page.insert_str(end, &head),
        None => page.insert_str(0, &format!("<head>{head}</head>")),
    }
    let tail: String = net.map(|n| n.body_end.concat()).unwrap_or_default();
    if !tail.is_empty() {
        match find_ci(&page, "</body>") {
            Some(i) => page.insert_str(i, &tail),
            None => page.push_str(&tail),
        }
    }
    page
}

fn find_ci(text: &str, needle: &str) -> Option<usize> {
    text.to_ascii_lowercase().find(needle)
}

fn mb(bytes: u64) -> String {
    #[allow(clippy::cast_precision_loss)]
    let m = bytes as f64 / (1024.0 * 1024.0);
    format!("{m:.1} MB")
}

fn checks(net: &Network, bytes: u64, files: u32, remote_notes: &[String]) -> Vec<ExportCheck> {
    let mut out = Vec::new();
    if let Some(max) = net.max_bytes {
        out.push(ExportCheck {
            label: format!("File {} (up to {})", mb(bytes), mb(max)),
            ok: bytes <= max,
        });
    }
    if let Some(max) = net.max_files {
        out.push(ExportCheck {
            label: format!("{files} files (up to {max})"),
            ok: files <= max,
        });
    }
    out.push(ExportCheck {
        label: if remote_notes.is_empty() {
            "Everything is inside the file".into()
        } else {
            "Loads things from the internet".into()
        },
        ok: remote_notes.is_empty(),
    });
    out
}

/// Builds the page with the project's Vite (when it has it and the page uses module scripts)
/// into `out/.build`. Answers the folder to inline from.
fn build(project: &Project, src: &Path, out: &Path) -> Result<PathBuf> {
    let index = std::fs::read_to_string(src.join("index.html")).unwrap_or_default();
    let vite = project.root().join("node_modules/vite/bin/vite.js");
    if !index.contains("type=\"module\"") && !index.contains("type='module'") {
        return Ok(src.to_path_buf());
    }
    if !vite.is_file() {
        return Err(Error::Invalid(
            "the playable's page uses module scripts: install the game's packages (with Vite) first"
                .into(),
        ));
    }
    let node = which::which("node").map_err(|_| Error::Invalid("node isn't installed".into()))?;
    let dist = out.join(BUILD);
    let config = out.join(".vite.config.mjs");
    let q = |p: &Path| serde_json::to_string(&p.to_string_lossy()).unwrap_or_default();
    let text = format!(
        r#"// Made by Mosim to pack this playable into one file. Remade on every pack.
import {{ defineConfig, loadConfigFromFile, mergeConfig }} from "vite";
const own = await loadConfigFromFile({{ command: "build", mode: "production" }}, undefined, {src}).catch(() => null);
export default mergeConfig(own?.config ?? {{}}, defineConfig({{
  root: {src}, base: "./", publicDir: false, logLevel: "warn", clearScreen: false,
  build: {{
    outDir: {dist}, emptyOutDir: true, assetsInlineLimit: 1e12, cssCodeSplit: false,
    modulePreload: false, reportCompressedSize: false, copyPublicDir: false,
    rollupOptions: {{ output: {{ inlineDynamicImports: true }} }},
  }},
}}));
"#,
        src = q(src),
        dist = q(&dist),
    );
    fsutil::write_atomic(&config, text.as_bytes())?;
    let run = Command::new(node)
        .arg(&vite)
        .arg("build")
        .arg("--config")
        .arg(&config)
        .current_dir(project.root())
        .env("NODE_ENV", "production")
        .output()
        .map_err(|e| Error::Invalid(format!("couldn't run Vite: {e}")))?;
    if !run.status.success() {
        let err = String::from_utf8_lossy(&run.stderr);
        let tail: Vec<&str> = err.lines().rev().take(12).collect();
        return Err(Error::Invalid(format!(
            "Vite couldn't build the playable:\n{}",
            tail.into_iter().rev().collect::<Vec<_>>().join("\n")
        )));
    }
    Ok(dist)
}

/// Packs a playable: the live view's file and one file per network it's for (or just
/// `only`). Answers its state and what's worth knowing.
pub fn pack(project: &Project, id: &str, only: Option<&[String]>) -> Result<PackOutcome> {
    let d = dir(project, id)?;
    let state = open(project, id)?;
    let src = d.join(SRC);
    if !src.join("index.html").is_file() {
        return Err(Error::Invalid(format!(
            "the playable isn't made yet: its page goes in .mosim/studio/{id}/{SRC}/index.html"
        )));
    }
    let out = d.join(OUT);
    std::fs::create_dir_all(&out).map_err(|e| io(&out, &e))?;
    let from = build(project, &src, &out)?;
    let mut notes = Vec::new();
    let page = inline_page(&from, &mut notes)?;
    let remote_notes: Vec<String> = notes
        .iter()
        .filter(|n| n.contains("internet"))
        .cloned()
        .collect();
    let doc = &state.doc;
    fsutil::write_atomic(&out.join(PREVIEW), wrap(&page, doc, None).as_bytes())?;

    let mut files: Vec<PackedFile> = state
        .files
        .iter()
        .filter(|f| {
            doc.networks.contains(&f.network) && only.is_some_and(|o| !o.contains(&f.network))
        })
        .cloned()
        .collect();
    for n in &doc.networks {
        if only.is_some_and(|o| !o.contains(n)) {
            continue;
        }
        let net = networks::get(n).ok_or_else(|| Error::Invalid(format!("no ad network {n}")))?;
        let html = wrap(&page, doc, Some(&net));
        let parts = parts_of(&html);
        let (path, bytes, count) = match net.package {
            NetworkPackage::Html => {
                let p = out.join(format!("{id}-{}.html", net.id));
                fsutil::write_atomic(&p, html.as_bytes())?;
                (p, html.len() as u64, 1u32)
            }
            NetworkPackage::Zip => {
                let p = out.join(format!("{id}-{}.zip", net.id));
                let mut entries = vec![("index.html".to_owned(), html.into_bytes())];
                if net.id == "tiktok" {
                    let (_, code) = orientation(doc);
                    entries.push((
                        "config.json".to_owned(),
                        format!("{{\"playable_orientation\":{code}}}").into_bytes(),
                    ));
                }
                let bytes = zip(&p, &entries)?;
                (p, bytes, u32::try_from(entries.len()).unwrap_or(u32::MAX))
            }
        };
        files.push(PackedFile {
            network: net.id.clone(),
            path: project.relative(&path).unwrap_or_default(),
            bytes,
            files: count,
            parts,
            checks: checks(&net, bytes, count, &remote_notes),
        });
    }
    files.sort_by_key(|f| doc.networks.iter().position(|n| n == &f.network));
    // Files for networks it's no longer for go.
    for e in std::fs::read_dir(&out).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let ext = Path::new(&name)
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase);
        let packed =
            name.starts_with(&format!("{id}-")) && matches!(ext.as_deref(), Some("html" | "zip"));
        if packed && !files.iter().any(|f| f.path.ends_with(&format!("/{name}"))) {
            let _ = std::fs::remove_file(e.path());
        }
    }
    fsutil::write_json(&out.join(RECORD), &files)?;
    Ok(PackOutcome {
        state: open(project, id)?,
        notes,
    })
}

fn zip(path: &Path, entries: &[(String, Vec<u8>)]) -> Result<u64> {
    let file = std::fs::File::create(path).map_err(|e| io(path, &e))?;
    let mut z = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, bytes) in entries {
        z.start_file(name.as_str(), options)
            .map_err(|e| Error::Invalid(format!("zip: {e}")))?;
        z.write_all(bytes).map_err(|e| io(path, &e))?;
    }
    z.finish()
        .map_err(|e| Error::Invalid(format!("zip: {e}")))?;
    Ok(std::fs::metadata(path).map_err(|e| io(path, &e))?.len())
}
