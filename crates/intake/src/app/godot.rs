//! `godot`: `.pck` packs (standalone, inside an APK's assets, or appended to an executable) are
//! listed and unpacked by Mosim itself; `.tres`/`.tscn` text resources become tables, one per
//! script class. Encrypted packs and binary resources (`.res`, `.scn`, `.ctex`) are listed as not
//! decoded (`gdre_tools` reads them).

use std::collections::BTreeMap;
use std::io::{Read as _, Seek as _, SeekFrom};
use std::path::Path;

use serde_json::Value;

use super::{Ctx, Decoder, Detected, Listing, NotDecoded, Outcome, Report, Step, ext};

pub struct Godot;
pub static GODOT: Godot = Godot;

impl Decoder for Godot {
    fn id(&self) -> &'static str {
        "godot"
    }

    fn detect(&self, files: &Listing) -> Option<Detected> {
        let pck = files.matching(|p| ext(p) == "pck");
        let godot_pck = pck.iter().any(|p| files.head(p, 4) == b"GDPC");
        let lib = files.any(|p| {
            p.contains("libgodot") || p.ends_with("project.godot") || p.ends_with("project.binary")
        });
        if !godot_pck && !lib {
            return None;
        }
        Some(Detected {
            plugin: "godot".to_owned(),
            label: "Godot".to_owned(),
            traits: Vec::new(),
        })
    }

    fn steps(&self, _: &Detected) -> Vec<Step> {
        vec![
            Step {
                name: "pck",
                version: "1",
                run: unpack_pck,
            },
            Step {
                name: "resources",
                version: "1",
                run: resources,
            },
        ]
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PckEntry {
    pub path: String,
    pub offset: u64,
    pub size: u64,
    pub encrypted: bool,
}

fn u32_at(f: &mut std::fs::File) -> std::io::Result<u32> {
    let mut b = [0u8; 4];
    f.read_exact(&mut b)?;
    Ok(u32::from_le_bytes(b))
}

fn u64_at(f: &mut std::fs::File) -> std::io::Result<u64> {
    let mut b = [0u8; 8];
    f.read_exact(&mut b)?;
    Ok(u64::from_le_bytes(b))
}

/// Where the pack starts: 0, or an executable's appended pack (`… | pck | u64 size | "GDPC"`).
fn pack_start(f: &mut std::fs::File) -> std::io::Result<Option<u64>> {
    let mut magic = [0u8; 4];
    f.seek(SeekFrom::Start(0))?;
    if f.read_exact(&mut magic).is_ok() && &magic == b"GDPC" {
        return Ok(Some(0));
    }
    let len = f.seek(SeekFrom::End(0))?;
    if len < 12 {
        return Ok(None);
    }
    f.seek(SeekFrom::End(-4))?;
    f.read_exact(&mut magic)?;
    if &magic != b"GDPC" {
        return Ok(None);
    }
    f.seek(SeekFrom::End(-12))?;
    let size = u64_at(f)?;
    Ok(len.checked_sub(size + 12))
}

/// The file table of a Godot 3/4 pack (format 1 and 2).
pub fn read_pck(path: &Path) -> std::result::Result<Vec<PckEntry>, String> {
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let start = pack_start(&mut f)
        .map_err(|e| e.to_string())?
        .ok_or("not a Godot pack")?;
    f.seek(SeekFrom::Start(start + 4))
        .map_err(|e| e.to_string())?;
    let io = |e: std::io::Error| e.to_string();
    let format = u32_at(&mut f).map_err(io)?;
    let _major = u32_at(&mut f).map_err(io)?;
    let _minor = u32_at(&mut f).map_err(io)?;
    let _patch = u32_at(&mut f).map_err(io)?;
    let (flags, base) = if format >= 2 {
        (u32_at(&mut f).map_err(io)?, u64_at(&mut f).map_err(io)?)
    } else {
        (0, 0)
    };
    if flags & 1 != 0 {
        return Err("the pack's directory is encrypted".to_owned());
    }
    f.seek(SeekFrom::Current(16 * 4)).map_err(io)?;
    let count = u32_at(&mut f).map_err(io)?;
    if count > 1_000_000 {
        return Err("not a Godot pack (file count)".to_owned());
    }
    let mut out = Vec::new();
    for _ in 0..count {
        let n = u32_at(&mut f).map_err(io)? as usize;
        if n > 4096 {
            return Err("bad path length".to_owned());
        }
        let mut name = vec![0u8; n];
        f.read_exact(&mut name).map_err(io)?;
        let path = String::from_utf8_lossy(&name)
            .trim_end_matches('\0')
            .trim_start_matches("res://")
            .to_owned();
        let offset = u64_at(&mut f).map_err(io)?;
        let size = u64_at(&mut f).map_err(io)?;
        f.seek(SeekFrom::Current(16)).map_err(io)?;
        let entry_flags = if format >= 2 {
            u32_at(&mut f).map_err(io)?
        } else {
            0
        };
        let offset = if format >= 2 {
            start + base + offset
        } else {
            start + offset
        };
        out.push(PckEntry {
            path,
            offset,
            size,
            encrypted: entry_flags & 1 != 0,
        });
    }
    Ok(out)
}

fn unpack_pck(cx: &Ctx<'_>) -> Outcome {
    let dest = cx.out.join("files");
    let _ = std::fs::remove_dir_all(&dest);
    let mut packs = cx.files.matching(|p| ext(p) == "pck" || ext(p) == "exe");
    packs.retain(|p| ext(p) == "pck" || read_pck(&cx.files.path(p)).is_ok());
    let mut report = Report::default();
    let mut files = 0u64;
    let mut encrypted = 0u64;
    for p in &packs {
        let path = cx.files.path(p);
        let entries = match read_pck(&path) {
            Ok(e) => e,
            Err(why) => {
                report.not_decoded.push(NotDecoded {
                    format: "pck".to_owned(),
                    files: 1,
                    reader: Some("gdre_tools (with the key from the executable)".to_owned()),
                    why,
                });
                continue;
            }
        };
        let Ok(mut f) = std::fs::File::open(&path) else {
            continue;
        };
        for e in entries {
            if e.encrypted {
                encrypted += 1;
                continue;
            }
            let rel = Path::new(&e.path);
            if rel.is_absolute()
                || rel
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                continue;
            }
            let target = dest.join(rel);
            if let Some(dir) = target.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            if f.seek(SeekFrom::Start(e.offset)).is_err() {
                continue;
            }
            let mut buf = vec![0u8; usize::try_from(e.size.min(512 * 1024 * 1024)).unwrap_or(0)];
            if f.read_exact(&mut buf).is_ok() && std::fs::write(&target, &buf).is_ok() {
                files += 1;
            }
        }
    }
    if encrypted > 0 {
        report.not_decoded.push(NotDecoded {
            format: "pck-encrypted".to_owned(),
            files: encrypted,
            reader: Some("gdre_tools with the build's encryption key".to_owned()),
            why: "encrypted files in the pack".to_owned(),
        });
    }
    let listing = Listing::new(&dest);
    let mut by_ext: BTreeMap<String, u64> = BTreeMap::new();
    for f in &listing.files {
        *by_ext.entry(ext(f)).or_default() += 1;
    }
    let count = |k: &[&str]| {
        k.iter()
            .map(|e| by_ext.get(*e).copied().unwrap_or(0))
            .sum::<u64>()
    };
    report.count("scenes", count(&["tscn", "scn"]));
    report.count("scripts", count(&["gd", "gdc"]));
    report.count("textures", count(&["ctex", "stex", "png"]));
    report.count(
        "audio",
        count(&["ogg", "wav", "mp3", "oggvorbisstr", "sample"]),
    );
    let binary = count(&["res", "scn", "ctex", "stex"]);
    if binary > 0 {
        report.not_decoded.push(NotDecoded {
            format: "godot-binary".to_owned(),
            files: binary,
            reader: Some("gdre_tools".to_owned()),
            why: "binary resources (.res .scn .ctex)".to_owned(),
        });
    }
    report.handled.push("pck".to_owned());
    // Scripts are text in Godot 4 (`.gd`); they are the code agents look up.
    let code = cx.source.join("raw/code");
    for f in listing.matching(|p| ext(p) == "gd") {
        let to = code.join(f.replace('/', "__"));
        let _ = std::fs::create_dir_all(&code);
        let _ = std::fs::copy(listing.path(f), to);
    }
    Outcome::Done(
        format!("{files} files from {} pack(s)", packs.len()),
        report,
    )
}

/// `.tres`/`.tscn` → `{ section: { key: value } }`. Values stay as Godot writes them, with
/// numbers, strings and booleans made JSON.
fn parse_resource(text: &str) -> (Option<String>, BTreeMap<String, Value>) {
    let mut class = None;
    let mut props = BTreeMap::new();
    let mut in_resource = false;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with("[gd_resource") {
            class = attr(line, "script_class").or_else(|| attr(line, "type"));
            continue;
        }
        if line.starts_with('[') {
            in_resource = line.starts_with("[resource");
            continue;
        }
        if !in_resource {
            continue;
        }
        if let Some((k, v)) = line.split_once(" = ") {
            let v = v.trim();
            let value = if let Ok(n) = v.parse::<i64>() {
                Value::from(n)
            } else if let Ok(f) = v.parse::<f64>() {
                Value::from(f)
            } else if v == "true" || v == "false" {
                Value::Bool(v == "true")
            } else if v.starts_with('"') && v.ends_with('"') && v.len() >= 2 {
                Value::String(v[1..v.len() - 1].to_owned())
            } else {
                Value::String(v.to_owned())
            };
            props.insert(k.trim().to_owned(), value);
        }
    }
    (class, props)
}

fn attr(line: &str, name: &str) -> Option<String> {
    let at = line.find(&format!("{name}=\""))? + name.len() + 2;
    Some(line[at..].split('"').next()?.to_owned())
}

fn resources(cx: &Ctx<'_>) -> Outcome {
    let roots = [cx.out.join("files"), cx.files.root.clone()];
    let mut by_class: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for root in &roots {
        let listing = Listing::new(root);
        for f in listing.matching(|p| ext(p) == "tres") {
            let Ok(text) = std::fs::read_to_string(listing.path(f)) else {
                continue;
            };
            let (class, props) = parse_resource(&text);
            if props.is_empty() {
                continue;
            }
            let mut row = serde_json::Map::new();
            row.insert("file".to_owned(), Value::String(f.to_owned()));
            row.extend(props);
            by_class
                .entry(class.unwrap_or_else(|| "Resource".to_owned()))
                .or_default()
                .push(Value::Object(row));
        }
    }
    let out = cx.tables();
    let _ = std::fs::remove_dir_all(&out);
    let mut report = Report::default();
    for (class, rows) in &by_class {
        if super::write_table(&out, class, rows).is_ok() {
            report.coverage.push(super::Coverage {
                table: class.clone(),
                rows: rows.len() as u64,
                bytes_left: 0,
                ok: true,
            });
        }
    }
    report.handled.push("tres".to_owned());
    Outcome::Done(format!("{} resource tables", by_class.len()), report)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A format-2 pack with one file.
    pub fn tiny_pck(path: &Path, name: &str, body: &[u8]) {
        let mut b = Vec::new();
        b.extend(b"GDPC");
        for v in [2u32, 4, 2, 0, 0] {
            b.extend(v.to_le_bytes());
        }
        let header_len = 4 + 5 * 4 + 8 + 64 + 4;
        let entry_len = 4 + name.len() + 8 + 8 + 16 + 4;
        let base = (header_len + entry_len) as u64;
        b.extend(base.to_le_bytes());
        b.extend([0u8; 64]);
        b.extend(1u32.to_le_bytes());
        b.extend(u32::try_from(name.len()).unwrap().to_le_bytes());
        b.extend(name.as_bytes());
        b.extend(0u64.to_le_bytes());
        b.extend((body.len() as u64).to_le_bytes());
        b.extend([0u8; 16]);
        b.extend(0u32.to_le_bytes());
        b.extend(body);
        std::fs::write(path, b).unwrap();
    }

    #[test]
    fn packs_and_resources_are_read() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("game.pck");
        tiny_pck(&p, "res://items/sword.tres", b"[gd_resource type=\"Resource\" script_class=\"Item\"]\n\n[resource]\nname = \"Sword\"\nprice = 120\n");
        let entries = read_pck(&p).unwrap();
        assert_eq!(entries[0].path, "items/sword.tres");
        let text = std::fs::read(&p).unwrap();
        let e = &entries[0];
        let body = &text[usize::try_from(e.offset).unwrap()..][..usize::try_from(e.size).unwrap()];
        let (class, props) = parse_resource(&String::from_utf8_lossy(body));
        assert_eq!(class.as_deref(), Some("Item"));
        assert_eq!(props["price"], 120);
    }
}
