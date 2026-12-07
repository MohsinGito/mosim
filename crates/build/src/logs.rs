//! Device logs (doc 16, Device › Logs): stack traces parsed into frames and mapped back to the
//! game's source. A dev build runs the dev server's modules, so a frame like
//! `http://localhost:5173/src/shop.ts?t=1:118:5` maps through the module's inline source map; a
//! release build's `https://localhost/assets/index-ab12.js:1:3456` maps through the build's
//! `symbols/sourcemaps/`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::devices::LogFrame;

/// Frames in a message or stack, top first (Chrome `at f (url:1:2)` and `f@url:1:2` forms).
#[must_use]
pub fn parse_frames(text: &str) -> Vec<LogFrame> {
    let re = regex::Regex::new(
        r"(?:at\s+(?:(?P<f1>[^\s(]+)\s+\()?|(?P<f2>[\w$.<>]*)@)(?P<url>(?:https?|file|capacitor|app|tauri)://[^\s()]+?|/[^\s():]+?):(?P<line>\d+):(?P<col>\d+)\)?",
    )
    .expect("valid regex");
    re.captures_iter(text)
        .filter_map(|c| {
            let func = c
                .name("f1")
                .or_else(|| c.name("f2"))
                .map(|m| m.as_str().to_owned())
                .filter(|f| !f.is_empty());
            Some(LogFrame {
                file: c.name("url")?.as_str().to_owned(),
                line: c.name("line")?.as_str().parse().ok()?,
                col: c.name("col")?.as_str().parse().ok()?,
                func,
                mapped: false,
                local: false,
            })
        })
        .take(20)
        .collect()
}

/// `Capacitor/Console` lines on Android: `File: http://localhost/x.js - Line 12 - Msg: hello`.
#[must_use]
pub fn capacitor_console(text: &str) -> Option<(String, Option<LogFrame>)> {
    let rest = text.strip_prefix("File: ")?;
    let (file, rest) = rest.split_once(" - Line ")?;
    let (line, msg) = rest.split_once(" - Msg: ")?;
    let frame = line.trim().parse().ok().map(|line| LogFrame {
        file: file.to_owned(),
        line,
        col: 1,
        func: None,
        mapped: false,
        local: false,
    });
    Some((msg.to_owned(), frame.filter(|f| !f.file.is_empty())))
}

/// Maps frames to the game's source, caching the maps it loads.
pub struct Resolver {
    root: PathBuf,
    /// The build's `symbols/sourcemaps/` (release builds).
    symbols: Option<PathBuf>,
    /// The dev server's origin the frames point at, reachable from this machine.
    dev_origin: Option<String>,
    maps: HashMap<String, Option<SourceMap>>,
}

impl Resolver {
    #[must_use]
    pub fn new(root: &Path, symbols: Option<PathBuf>, dev_origin: Option<String>) -> Self {
        Self {
            root: root.to_owned(),
            symbols,
            dev_origin,
            maps: HashMap::new(),
        }
    }

    pub fn resolve(&mut self, frames: &mut [LogFrame]) {
        for f in frames {
            self.resolve_one(f);
        }
    }

    fn resolve_one(&mut self, frame: &mut LogFrame) {
        if frame.mapped {
            return;
        }
        let Some(path) = url_path(&frame.file) else {
            return;
        };
        let key = path.clone();
        if !self.maps.contains_key(&key) {
            let map = self.load(&frame.file, &path);
            self.maps.insert(key.clone(), map);
        }
        if let Some(Some(map)) = self.maps.get(&key) {
            if let Some((source, line, col, name)) = map.lookup(frame.line, frame.col) {
                frame.file = self.project_path(&source).unwrap_or(source);
                frame.line = line;
                frame.col = col;
                if frame.func.is_none() {
                    frame.func = name;
                }
                frame.mapped = true;
            }
        }
        if let Some(local) = self.project_path(&frame.file) {
            frame.file = local;
            frame.local = true;
        }
    }

    /// A map's source (`../src/shop.ts`, `/src/shop.ts`, `webpack:///src/x.ts`) as a project
    /// path, when that file exists.
    fn project_path(&self, source: &str) -> Option<String> {
        let mut s = source;
        for prefix in ["webpack:///", "file://", "vite:///"] {
            s = s.strip_prefix(prefix).unwrap_or(s);
        }
        if let Some(p) = url_path(s) {
            return self.existing(&p);
        }
        let trimmed = s.trim_start_matches("./");
        let trimmed = trimmed.trim_start_matches("../");
        self.existing(trimmed).or_else(|| {
            // An absolute path inside the project.
            Path::new(s)
                .strip_prefix(&self.root)
                .ok()
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .filter(|p| self.root.join(p).is_file())
        })
    }

    fn existing(&self, rel: &str) -> Option<String> {
        let rel = rel.trim_start_matches('/');
        (!rel.is_empty() && !rel.contains("..") && self.root.join(rel).is_file())
            .then(|| rel.to_owned())
    }

    fn load(&self, url: &str, path: &str) -> Option<SourceMap> {
        // A release build: its map is in the build's symbols.
        if let Some(symbols) = &self.symbols {
            let file = symbols.join(format!("{}.map", path.trim_start_matches('/')));
            if let Ok(text) = std::fs::read_to_string(&file) {
                return SourceMap::parse(&text);
            }
        }
        // A dev build: ask the dev server for the module and read its inline map.
        let origin = self.dev_origin.as_deref()?;
        if !url.starts_with("http://localhost") && !url.starts_with("http://127.0.0.1") {
            return None;
        }
        let query = url
            .split_once('?')
            .map(|(_, q)| format!("?{}", q.split(':').next().unwrap_or("")))
            .unwrap_or_default();
        let body = fetch(&format!("{}{path}{query}", origin.trim_end_matches('/')))?;
        let inline = body
            .rsplit_once("sourceMappingURL=data:application/json;base64,")?
            .1
            .split_whitespace()
            .next()?;
        let json = base64(inline)?;
        SourceMap::parse(&String::from_utf8_lossy(&json))
    }
}

/// `http://localhost:5173/src/shop.ts?t=1` → `/src/shop.ts`.
fn url_path(url: &str) -> Option<String> {
    let rest = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
        .or_else(|| url.strip_prefix("capacitor://"))
        // Desktop shells serve the build from their own schemes.
        .or_else(|| url.strip_prefix("app://"))
        .or_else(|| url.strip_prefix("tauri://"))?;
    let path = &rest[rest.find('/')?..];
    let path = path.split(['?', '#']).next().unwrap_or(path);
    Some(path.to_owned())
}

fn fetch(url: &str) -> Option<String> {
    let out = Command::new("curl")
        .args(["-s", "--fail", "--max-time", "3", url])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

fn base64(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => u32::from(c - b'A'),
            b'a'..=b'z' => u32::from(c - b'a') + 26,
            b'0'..=b'9' => u32::from(c - b'0') + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return None,
        })
    };
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut acc = 0u32;
    let mut bits = 0u32;
    for c in s.bytes().filter(|c| *c != b'=') {
        acc = (acc << 6) | val(c)?;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(u8::try_from((acc >> bits) & 0xff).ok()?);
        }
    }
    Some(out)
}

/// A decoded source map (v3): per generated line, segments of
/// `(generated col, source, original line, original col, name)`, all 0-based.
pub struct SourceMap {
    sources: Vec<String>,
    names: Vec<String>,
    lines: Vec<Vec<[i64; 5]>>,
}

impl SourceMap {
    #[must_use]
    pub fn parse(json: &str) -> Option<Self> {
        let v: serde_json::Value = serde_json::from_str(json).ok()?;
        let root = v["sourceRoot"].as_str().unwrap_or("");
        let strings = |key: &str| -> Vec<String> {
            v[key]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|s| s.as_str().unwrap_or("").to_owned())
                        .collect()
                })
                .unwrap_or_default()
        };
        let sources = strings("sources")
            .into_iter()
            .map(|s| {
                if root.is_empty() {
                    s
                } else {
                    format!("{}/{s}", root.trim_end_matches('/'))
                }
            })
            .collect();
        let names = strings("names");
        let mappings = v["mappings"].as_str()?;
        let mut lines = Vec::new();
        let (mut src, mut oline, mut ocol, mut name) = (0i64, 0i64, 0i64, 0i64);
        for line in mappings.split(';') {
            let mut col = 0i64;
            let mut segs = Vec::new();
            for seg in line.split(',').filter(|s| !s.is_empty()) {
                let f = vlq(seg)?;
                col += f[0];
                if f.len() >= 4 {
                    src += f[1];
                    oline += f[2];
                    ocol += f[3];
                    if f.len() >= 5 {
                        name += f[4];
                    }
                    segs.push([col, src, oline, ocol, if f.len() >= 5 { name } else { -1 }]);
                }
            }
            lines.push(segs);
        }
        Some(Self {
            sources,
            names,
            lines,
        })
    }

    /// The original `(source, line, col, name)` for a 1-based generated line and column.
    #[must_use]
    pub fn lookup(&self, line: u32, col: u32) -> Option<(String, u32, u32, Option<String>)> {
        let segs = self
            .lines
            .get(usize::try_from(line).ok()?.checked_sub(1)?)?;
        let col = i64::from(col.saturating_sub(1));
        let seg = segs
            .iter()
            .take_while(|s| s[0] <= col)
            .last()
            .or_else(|| segs.first())?;
        let source = self.sources.get(usize::try_from(seg[1]).ok()?)?.clone();
        let name = usize::try_from(seg[4])
            .ok()
            .and_then(|i| self.names.get(i).cloned());
        Some((
            source,
            u32::try_from(seg[2] + 1).ok()?,
            u32::try_from(seg[3] + 1).ok()?,
            name,
        ))
    }
}

fn vlq(seg: &str) -> Option<Vec<i64>> {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = Vec::new();
    let mut value = 0i64;
    let mut shift = 0;
    for c in seg.bytes() {
        let digit = i64::try_from(CHARS.iter().position(|&x| x == c)?).ok()?;
        value += (digit & 31) << shift;
        if digit & 32 != 0 {
            shift += 5;
        } else {
            let negative = value & 1 == 1;
            let v = value >> 1;
            out.push(if negative { -v } else { v });
            value = 0;
            shift = 0;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_a_release_frame_through_symbols() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("src")).unwrap();
        std::fs::write(dir.path().join("src/shop.ts"), "x").unwrap();
        let symbols = dir.path().join("symbols");
        std::fs::create_dir_all(symbols.join("assets")).unwrap();
        // Generated 1:1 (col 0) ← src/shop.ts line 3 col 5; generated 1:11 ← line 4 col 1.
        std::fs::write(
            symbols.join("assets/index.js.map"),
            r#"{"version":3,"sources":["../src/shop.ts"],"names":["buy"],"mappings":"AAEIA,UACJ"}"#,
        )
        .unwrap();
        let mut r = Resolver::new(dir.path(), Some(symbols), None);
        let mut frames = parse_frames("at f (https://localhost/assets/index.js:1:12)");
        r.resolve(&mut frames);
        let f = &frames[0];
        assert!(f.mapped && f.local, "{f:?}");
        assert_eq!(f.file, "src/shop.ts");
        assert_eq!((f.line, f.col), (4, 1));

        let mut frames = parse_frames("at https://localhost/assets/index.js:1:2");
        r.resolve(&mut frames);
        assert_eq!((frames[0].line, frames[0].col), (3, 5));
        assert_eq!(frames[0].func.as_deref(), Some("buy"));
    }
}
