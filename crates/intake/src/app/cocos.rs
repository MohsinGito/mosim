//! `cocos`: Cocos Creator 2/3 and Cocos2d-x JS builds. Scripts: `.jsc` decrypted with the XXTEA key
//! found in the engine library (each candidate string is tried; the length check rejects wrong
//! keys), `SystemJS` bundles split one module a file. Tables: the config pack (XOR-ed, zlib, JSON
//! rows), with column names from the game's `Config*` classes. Assets: the `import/` JSON for
//! prefabs, sprite frames, animation clips (with durations) and particle systems.

use std::collections::BTreeMap;
use std::io::Read as _;
use std::path::Path;

use regex::Regex;
use serde_json::Value;

use super::{
    Clip, Coverage, Ctx, Decoder, Detected, Listing, NotDecoded, Outcome, Report, Step, ext,
};

pub struct Cocos;
pub static COCOS: Cocos = Cocos;

const MODULE: &str = "System.register(\"chunks:///_virtual/";

impl Decoder for Cocos {
    fn id(&self) -> &'static str {
        "cocos"
    }

    fn detect(&self, files: &Listing) -> Option<Detected> {
        let lib = files.any(|p| {
            let n = p.rsplit('/').next().unwrap_or(p);
            n.starts_with("libcocos") && n.ends_with(".so")
        });
        let creator3 = files.any(|p| {
            p.contains("cocos-js/") || p.ends_with("/settings.json") && p.contains("src/")
        });
        let creator2 = files.any(|p| {
            p.ends_with("src/settings.js") || p.contains("/import/") && p.contains("assets/")
        });
        let jsc = files.any(|p| ext(p) == "jsc");
        if !(lib || creator3 || creator2 || jsc) {
            return None;
        }
        let label = if creator3 {
            "Cocos Creator 3"
        } else if creator2 {
            "Cocos Creator 2"
        } else {
            "Cocos2d-x"
        };
        let mut traits = Vec::new();
        if jsc {
            traits.push("encrypted scripts (.jsc)".to_owned());
        }
        Some(Detected {
            plugin: "cocos".to_owned(),
            label: label.to_owned(),
            traits,
        })
    }

    fn steps(&self, _: &Detected) -> Vec<Step> {
        vec![
            Step {
                name: "scripts",
                version: "1",
                run: scripts,
            },
            Step {
                name: "pack",
                version: "1",
                run: pack,
            },
            Step {
                name: "assets",
                version: "1",
                run: assets,
            },
        ]
    }
}

// ---------------------------------------------------------------------------------------------
// XXTEA (Cocos' `xxtea.c`: little-endian words, key padded to 16 bytes, last word = length)

fn words(bytes: &[u8]) -> Vec<u32> {
    bytes
        .chunks(4)
        .map(|c| {
            let mut w = [0u8; 4];
            w[..c.len()].copy_from_slice(c);
            u32::from_le_bytes(w)
        })
        .collect()
}

#[allow(clippy::many_single_char_names)]
fn xxtea_decrypt_words(v: &mut [u32], k: &[u32; 4]) {
    const DELTA: u32 = 0x9e37_79b9;
    let n = v.len();
    if n < 2 {
        return;
    }
    let mx = |sum: u32, y: u32, z: u32, p: usize, e: u32| {
        ((z >> 5 ^ y << 2).wrapping_add(y >> 3 ^ z << 4))
            ^ ((sum ^ y).wrapping_add(k[(p & 3) ^ e as usize] ^ z))
    };
    let rounds = 6 + 52 / u32::try_from(n).unwrap_or(u32::MAX);
    let mut sum = rounds.wrapping_mul(DELTA);
    let mut y = v[0];
    for _ in 0..rounds {
        let e = (sum >> 2) & 3;
        for p in (1..n).rev() {
            let z = v[p - 1];
            v[p] = v[p].wrapping_sub(mx(sum, y, z, p, e));
            y = v[p];
        }
        let z = v[n - 1];
        v[0] = v[0].wrapping_sub(mx(sum, y, z, 0, e));
        y = v[0];
        sum = sum.wrapping_sub(DELTA);
    }
}

/// Decrypts Cocos `.jsc` bytes; `None` when the key is wrong (the stored length doesn't fit).
#[must_use]
pub fn xxtea_decrypt(data: &[u8], key: &[u8]) -> Option<Vec<u8>> {
    if data.len() < 8 || data.len() % 4 != 0 {
        return None;
    }
    let mut padded = [0u8; 16];
    let n = key.len().min(16);
    padded[..n].copy_from_slice(&key[..n]);
    let kw = words(&padded);
    let k = [kw[0], kw[1], kw[2], kw[3]];
    let mut v = words(data);
    xxtea_decrypt_words(&mut v, &k);
    let len = *v.last()? as usize;
    let max = (v.len() - 1) * 4;
    if len < max.saturating_sub(3) || len > max {
        return None;
    }
    let mut out: Vec<u8> = v.iter().flat_map(|w| w.to_le_bytes()).collect();
    out.truncate(len);
    if out.starts_with(&[0x1f, 0x8b]) {
        let mut text = Vec::new();
        flate2::read::GzDecoder::new(&out[..])
            .read_to_end(&mut text)
            .ok()?;
        return Some(text);
    }
    Some(out)
}

/// Printable strings (8–64 bytes) in a binary: XXTEA key candidates.
fn strings(bytes: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let mut start = None;
    for (i, &b) in bytes.iter().enumerate() {
        let printable = (0x21..0x7f).contains(&b);
        match (printable, start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                if (8..=64).contains(&(i - s)) {
                    out.push(&bytes[s..i]);
                }
                start = None;
            }
            _ => {}
        }
    }
    out
}

fn looks_like_js(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(&bytes[..bytes.len().min(4096)]) else {
        return false;
    };
    text.contains("function")
        || text.contains("var ")
        || text.contains("System.register")
        || text.contains("=>")
        || text.contains("require(")
}

/// Finds the XXTEA key for a `.jsc` among the engine library's strings.
fn find_key(lib: &[u8], sample: &[u8]) -> Option<Vec<u8>> {
    let mut seen = std::collections::HashSet::new();
    strings(lib)
        .into_iter()
        .filter(|s| seen.insert(*s))
        .find(|key| xxtea_decrypt(sample, key).is_some_and(|js| looks_like_js(&js)))
        .map(<[u8]>::to_vec)
}

fn scripts(cx: &Ctx<'_>) -> Outcome {
    let code = cx.source.join("raw/code");
    let _ = std::fs::remove_dir_all(&code);
    if let Err(e) = std::fs::create_dir_all(&code) {
        return Outcome::Failed(e.to_string());
    }
    let mut report = Report::default();
    let mut detail = Vec::new();
    let jsc = cx.files.matching(|p| ext(p) == "jsc");
    let mut js: Vec<(String, Vec<u8>)> = Vec::new();
    if !jsc.is_empty() {
        let libs = cx.files.matching(|p| {
            let n = p.rsplit('/').next().unwrap_or(p);
            n.starts_with("libcocos") && n.ends_with(".so")
        });
        let sample = jsc
            .iter()
            .filter_map(|p| std::fs::read(cx.files.path(p)).ok())
            .filter(|b| b.len() >= 64)
            .min_by_key(Vec::len);
        let key = sample.and_then(|s| {
            libs.iter()
                .filter_map(|l| std::fs::read(cx.files.path(l)).ok())
                .find_map(|lib| find_key(&lib, &s))
        });
        match key {
            Some(key) => {
                let mut ok = 0;
                for p in &jsc {
                    if let Some(text) = std::fs::read(cx.files.path(p))
                        .ok()
                        .and_then(|b| xxtea_decrypt(&b, &key))
                    {
                        js.push((p.trim_end_matches(".jsc").to_owned() + ".js", text));
                        ok += 1;
                    }
                }
                detail.push(format!("{ok} of {} .jsc decrypted", jsc.len()));
                report.handled.push("jsc".to_owned());
            }
            None => report.not_decoded.push(NotDecoded {
                format: "jsc".to_owned(),
                files: jsc.len() as u64,
                reader: Some(
                    "xxtea key in libcocos2djs.so (not found among its strings)".to_owned(),
                ),
                why: "encrypted scripts".to_owned(),
            }),
        }
    }
    for p in cx.files.matching(|p| ext(p) == "js") {
        if let Ok(b) = std::fs::read(cx.files.path(p)) {
            js.push((p.to_owned(), b));
        }
    }
    // One file per SystemJS module (Creator 3), else the scripts as they are.
    let mut modules = 0;
    let mut kept = 0;
    for (path, bytes) in &js {
        let text = String::from_utf8_lossy(bytes);
        if text.contains(MODULE) {
            let starts: Vec<usize> = text.match_indices(MODULE).map(|(i, _)| i).collect();
            for (k, &a) in starts.iter().enumerate() {
                let after = &text[a + MODULE.len()..];
                let name = after.split('"').next().unwrap_or("module");
                let body = &text[a..starts.get(k + 1).copied().unwrap_or(text.len())];
                let file: String = name
                    .chars()
                    .map(|c| {
                        if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                            c
                        } else {
                            '_'
                        }
                    })
                    .collect();
                let _ = std::fs::write(code.join(format!("{file}.js")), body);
                modules += 1;
            }
        } else if bytes.len() > 200 && !path.contains("cocos-js/") && !path.contains("/cocos2d") {
            let flat = path.replace('/', "__");
            let _ = std::fs::write(code.join(flat), bytes);
            kept += 1;
        }
    }
    report.count("scripts", modules + kept);
    detail.push(format!(
        "{modules} modules, {kept} script files in raw/code"
    ));
    Outcome::Done(detail.join(" · "), report)
}

// ---------------------------------------------------------------------------------------------
// The config pack

struct PackEntry<'a> {
    name: String,
    blob: &'a [u8],
}

/// `int16 ? | int16 count | count × (uint16 nameLen | name | int32 len | bytes)`, big-endian.
fn read_pack(buf: &[u8]) -> Option<Vec<PackEntry<'_>>> {
    if buf.len() < 16 {
        return None;
    }
    let count = i16::from_be_bytes([buf[2], buf[3]]);
    if count < 1 {
        return None;
    }
    let mut out = Vec::new();
    let mut p = 4usize;
    for _ in 0..count {
        let n = u16::from_be_bytes(buf.get(p..p + 2)?.try_into().ok()?) as usize;
        p += 2;
        let name = std::str::from_utf8(buf.get(p..p + n)?).ok()?;
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return None;
        }
        p += n;
        let len = i32::from_be_bytes(buf.get(p..p + 4)?.try_into().ok()?);
        p += 4;
        let len = usize::try_from(len).ok()?;
        let blob = buf.get(p..p + len)?;
        p += len;
        out.push(PackEntry {
            name: name.to_owned(),
            blob,
        });
    }
    Some(out)
}

/// Each byte `b → 255 & !(key ^ b)`, zlib, then `int32 rows | rows × (uint16 len | JSON array)`.
fn read_table(blob: &[u8], key: u8) -> Option<Vec<Value>> {
    let bytes: Vec<u8> = blob.iter().map(|b| !(key ^ b)).collect();
    if bytes.first() != Some(&0x78) {
        return None;
    }
    let mut raw = Vec::new();
    flate2::read::ZlibDecoder::new(&bytes[..])
        .read_to_end(&mut raw)
        .ok()?;
    let rows = usize::try_from(i32::from_be_bytes(raw.get(0..4)?.try_into().ok()?)).ok()?;
    let mut out = Vec::with_capacity(rows);
    let mut p = 4;
    for _ in 0..rows {
        let n = u16::from_be_bytes(raw.get(p..p + 2)?.try_into().ok()?) as usize;
        p += 2;
        out.push(serde_json::from_slice(raw.get(p..p + n)?).ok()?);
        p += n;
    }
    Some(out)
}

#[derive(Clone)]
enum ColKind {
    Raw,
    Text,
    Xor(i64),
    Big,
}

/// Column names from each `Config*` class: `get col(){return this._data[i]}` (with `^KEY`,
/// `BigNumber(...)` and text getters).
fn schemas(code: &str) -> BTreeMap<String, BTreeMap<usize, (String, ColKind)>> {
    let consts_re = Regex::new(r#"\w\("([A-Z][A-Z0-9_]*)",(\d+)\)"#).expect("regex");
    let consts: BTreeMap<&str, i64> = consts_re
        .captures_iter(code)
        .filter_map(|c| Some((c.get(1)?.as_str(), c[2].parse().ok()?)))
        .collect();
    let name_re = Regex::new(r#"this\.name="([^"]+)",this\.clazz=\w+"#).expect("regex");
    let local_re = Regex::new(r"(\w+)=\w+\.([A-Z][A-Z0-9_]*)\b").expect("regex");
    let getter_re =
        Regex::new(r"get (\w+)\(\)\{return (\w+\()?this\._data\[(\d+)\]\)?(?:\^(\w+))?")
            .expect("regex");
    let mut out = BTreeMap::new();
    for module in code.split("System.register(").skip(1) {
        let Some(name) = name_re.captures(module).map(|c| c[1].to_owned()) else {
            continue;
        };
        let locals: BTreeMap<&str, i64> = local_re
            .captures_iter(module)
            .filter_map(|c| Some((c.get(1)?.as_str(), *consts.get(c.get(2)?.as_str())?)))
            .collect();
        let mut cols = BTreeMap::new();
        for g in getter_re.captures_iter(module) {
            let col = g[1].to_owned();
            let wrap = g.get(2).map(|m| m.as_str());
            let idx: usize = g[3].parse().unwrap_or(0);
            let kind = match (g.get(4).and_then(|x| locals.get(x.as_str())), wrap) {
                (Some(k), _) => ColKind::Xor(*k),
                (None, Some("BigNumber(")) => ColKind::Big,
                (None, Some(w)) if ["Str", "Lang", "Text"].iter().any(|t| w.contains(t)) => {
                    ColKind::Text
                }
                _ => ColKind::Raw,
            };
            cols.insert(idx, (col, kind));
        }
        if !cols.is_empty() {
            out.insert(name, cols);
        }
    }
    out
}

/// `BigNumber` cells: base-1e9 chunks, each XOR-ed with a key from the `BigNumber` module.
fn big_number(code: &str) -> Option<(i64, f64)> {
    let module = code
        .split("System.register(")
        .find(|m| m.contains("this._nums[0]^"))?;
    let var = Regex::new(r"this\._nums\[0\]\^(\w+)")
        .ok()?
        .captures(module)?[1]
        .to_owned();
    let key: i64 = Regex::new(&format!(r"\b{}=(\d+)", regex::escape(&var)))
        .ok()?
        .captures(module)?[1]
        .parse()
        .ok()?;
    let base: f64 = Regex::new(r"=(1e\d+)").ok()?.captures(module)?[1]
        .parse()
        .ok()?;
    Some((key, base))
}

#[allow(clippy::too_many_lines)]
fn pack(cx: &Ctx<'_>) -> Outcome {
    let code_dir = cx.source.join("raw/code");
    let code: String = crate::stamp::walk(&code_dir)
        .iter()
        .filter(|p| p.extension().is_some_and(|e| e == "js"))
        .filter_map(|p| std::fs::read_to_string(p).ok())
        .collect::<Vec<_>>()
        .join("\n");
    let key_hint = Regex::new(r"\]=255&~\((\d+)\^\w+\)")
        .expect("regex")
        .captures(&code)
        .and_then(|c| c[1].parse::<u8>().ok());
    let mut candidates: Vec<&str> = cx.files.matching(|p| {
        matches!(ext(p).as_str(), "bin" | "bytes")
            && std::fs::metadata(Path::new(p)).map_or(true, |_| true)
    });
    candidates.sort_by_key(|p| {
        std::cmp::Reverse(std::fs::metadata(cx.files.path(p)).map_or(0, |m| m.len()))
    });
    let mut found = None;
    for p in candidates.iter().take(50) {
        let Ok(bytes) = std::fs::read(cx.files.path(p)) else {
            continue;
        };
        if bytes.len() < 10_000 {
            continue;
        }
        let Some(entries) = read_pack(&bytes) else {
            continue;
        };
        let first = entries[0].blob;
        let keys: Vec<u8> = key_hint.into_iter().chain(0..=255).collect();
        if let Some(k) = keys.into_iter().find(|k| read_table(first, *k).is_some()) {
            found = Some(((*p).to_owned(), bytes, k));
            break;
        }
    }
    let Some((pack_path, bytes, key)) = found else {
        return Outcome::Skip(
            "no config pack (some builds keep plain JSON in import/, read by the generic step)"
                .to_owned(),
            Report::default(),
        );
    };
    let entries = read_pack(&bytes).unwrap_or_default();
    let schemas = schemas(&code);
    let big = big_number(&code);
    let mut decoded: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut report = Report::default();
    for e in &entries {
        match read_table(e.blob, key) {
            Some(rows) => {
                decoded.insert(e.name.clone(), rows);
            }
            None => report.coverage.push(Coverage {
                table: e.name.clone(),
                rows: 0,
                bytes_left: e.blob.len() as u64,
                ok: false,
            }),
        }
    }
    // Language table: id → English text.
    let strings: BTreeMap<i64, String> = decoded
        .get("Language_en")
        .or_else(|| decoded.get("Language"))
        .into_iter()
        .flatten()
        .filter_map(|r| Some((r.get(0)?.as_i64()?, r.get(1)?.as_str()?.to_owned())))
        .collect();
    let out = cx.tables();
    let _ = std::fs::remove_dir_all(&out);
    let mut named = 0;
    for (name, rows) in &decoded {
        let cols = schemas.get(name);
        named += usize::from(cols.is_some());
        let objects: Vec<Value> = rows
            .iter()
            .map(|r| {
                let cells = r.as_array().cloned().unwrap_or_else(|| vec![r.clone()]);
                Value::Object(
                    cells
                        .into_iter()
                        .enumerate()
                        .map(|(i, v)| {
                            let (col, kind) = cols
                                .and_then(|c| c.get(&i).cloned())
                                .unwrap_or_else(|| (format!("c{i}"), ColKind::Raw));
                            let v = match kind {
                                ColKind::Text => v
                                    .as_i64()
                                    .and_then(|id| strings.get(&id))
                                    .map_or(v, |s| Value::String(s.clone())),
                                ColKind::Xor(k) => v.as_i64().map_or(v, |n| Value::from(n ^ k)),
                                ColKind::Big => match (&v, big) {
                                    (Value::Array(parts), Some((k, base))) => {
                                        let mut n = 0.0;
                                        let mut m = 1.0;
                                        #[allow(clippy::cast_precision_loss)]
                                        for x in parts {
                                            n += (x.as_i64().unwrap_or(0) ^ k) as f64 * m;
                                            m *= base;
                                        }
                                        Value::from(n)
                                    }
                                    _ => v,
                                },
                                ColKind::Raw => v,
                            };
                            (col, v)
                        })
                        .collect(),
                )
            })
            .collect();
        if super::write_table(&out, name, &objects).is_ok() {
            report.coverage.push(Coverage {
                table: name.clone(),
                rows: objects.len() as u64,
                bytes_left: 0,
                ok: true,
            });
        }
    }
    report
        .handled
        .extend(["bin".to_owned(), "bytes".to_owned()]);
    if strings.is_empty() {
        report
            .notes
            .push("No Language table: text columns stay as ids.".to_owned());
    }
    Outcome::Done(
        format!(
            "{} tables from {pack_path} (key {key}), {named} with column names",
            decoded.len()
        ),
        report,
    )
}

// ---------------------------------------------------------------------------------------------
// Assets

fn assets(cx: &Ctx<'_>) -> Outcome {
    let mut report = Report::default();
    let name_re = Regex::new(r#""_name"\s*:\s*"([^"]*)""#).expect("regex");
    let dur_re = Regex::new(r#""_duration"\s*:\s*([\d.]+)"#).expect("regex");
    let imports = cx
        .files
        .matching(|p| p.contains("/import/") && ext(p) == "json");
    for p in imports.iter().take(80_000) {
        let Ok(text) = std::fs::read_to_string(cx.files.path(p)) else {
            continue;
        };
        let has = |t: &str| text.contains(&format!("\"{t}\""));
        if has("cc.Prefab") {
            report.count("prefabs", 1);
            if has("cc.Canvas") || has("cc.Widget") {
                let name = name_re
                    .captures(&text)
                    .map(|c| c[1].to_ascii_lowercase())
                    .unwrap_or_default();
                let popup = ["popup", "pop", "dialog", "tips", "alert"]
                    .iter()
                    .any(|w| name.contains(w));
                report.count(if popup { "popups" } else { "ui_screens" }, 1);
            }
        }
        report.count("sprites", text.matches("\"cc.SpriteFrame\"").count() as u64);
        report.count("audio", u64::from(has("cc.AudioClip")));
        if has("cc.ParticleSystem") || has("cc.ParticleSystem2D") {
            report.count("effects", 1);
        }
        if has("cc.AnimationClip") {
            report.count("clips", 1);
            if let (Some(n), Some(d)) = (name_re.captures(&text), dur_re.captures(&text)) {
                let secs: f64 = d[1].parse().unwrap_or(0.0);
                report.clips.push(Clip {
                    name: n[1].to_owned(),
                    duration: (secs * 1000.0 * 10.0).round() / 10.0,
                    curve: None,
                    cite: format!("cocos/{}", p.rsplit('/').next().unwrap_or(p)),
                });
            }
        }
    }
    let binary = cx.files.matching(|p| ext(p) == "cconb").len();
    if binary > 0 {
        report.not_decoded.push(NotDecoded {
            format: "cconb".to_owned(),
            files: binary as u64,
            reader: Some("cc.deserialize (CCON binary)".to_owned()),
            why: "Cocos binary assets".to_owned(),
        });
    }
    Outcome::Done(
        format!(
            "{} asset files · {} prefabs · {} clips",
            imports.len(),
            report.counts.get("prefabs").copied().unwrap_or(0),
            report.clips.len()
        ),
        report,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_pack_tables_get_column_names() {
        use std::io::Write as _;
        // One table, key 32: rows [1001, 3, "Gold"], [1002, 9, "Gems"].
        let mut raw = Vec::new();
        raw.extend(2i32.to_be_bytes());
        for row in [r"[1001,3,7]", r"[1002,9,8]"] {
            raw.extend(u16::try_from(row.len()).unwrap().to_be_bytes());
            raw.extend(row.as_bytes());
        }
        let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        z.write_all(&raw).unwrap();
        let blob: Vec<u8> = z.finish().unwrap().iter().map(|b| !(32 ^ b)).collect();
        let mut pack = vec![0, 0, 0, 1];
        pack.extend(4u16.to_be_bytes());
        pack.extend(b"Item");
        pack.extend(i32::try_from(blob.len()).unwrap().to_be_bytes());
        pack.extend(&blob);
        let entries = read_pack(&pack).unwrap();
        let rows = read_table(entries[0].blob, 32).unwrap();
        assert_eq!(rows[1][0], 1002);
        let code = r#"System.register("chunks:///_virtual/ConfigItem.ts",[],function(){this.name="Item",this.clazz=X; get id(){return this._data[0]} get price(){return this._data[1]^K}})"#;
        let s = schemas(code);
        assert_eq!(s["Item"][&0].0, "id");
        assert_eq!(s["Item"][&1].0, "price");
    }
}
