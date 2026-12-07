//! `generic`: the fallback that always runs. Any zip or binary gives its images, audio, video,
//! fonts, JSON/CSV tables and readable scripts; everything else is listed as not decoded by format.

use std::collections::BTreeMap;

use super::{Ctx, Decoder, Detected, Listing, NotDecoded, Outcome, Report, Step, ext};

pub struct Generic;
pub static GENERIC: Generic = Generic;

/// Sample images kept for contact sheets.
const SAMPLE_IMAGES: usize = 160;

const IMAGES: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp", "tga"];
const AUDIO: &[&str] = &["ogg", "mp3", "wav", "m4a", "aac", "flac", "opus", "caf"];
const VIDEO: &[&str] = &["mp4", "webm", "mov", "m4v", "usm"];
const FONTS: &[&str] = &["ttf", "otf", "fnt", "woff", "woff2"];
const SCRIPTS: &[&str] = &["js", "lua", "py", "cs", "gd", "ts", "luac"];
/// Data-ish formats worth naming when nothing read them.
const DATA: &[(&str, &str)] = &[
    ("bytes", "binary data (engine tables?)"),
    ("bin", "binary data"),
    ("dat", "binary data"),
    ("bundle", "asset bundles"),
    ("ab", "asset bundles"),
    ("unity3d", "Unity bundles"),
    ("assets", "Unity asset files"),
    ("resource", "Unity resource files"),
    ("jsc", "encrypted scripts"),
    ("pck", "packages"),
    ("pak", "packages"),
    ("bnk", "Wwise sound banks"),
    ("wem", "Wwise sounds"),
    ("bank", "FMOD sound banks"),
    ("astc", "compressed textures"),
    ("ktx", "compressed textures"),
    ("pkm", "compressed textures"),
    ("ctex", "Godot textures"),
    ("stex", "Godot textures"),
    ("uasset", "Unreal assets"),
    ("skel", "Spine skeletons"),
    ("db", "databases"),
    ("sqlite", "databases"),
    ("pb", "protobuf data"),
    ("fb", "flatbuffers data"),
    ("xml", "XML"),
    ("plist", "property lists"),
];

impl Decoder for Generic {
    fn id(&self) -> &'static str {
        "generic"
    }

    fn detect(&self, _files: &Listing) -> Option<Detected> {
        Some(Detected {
            plugin: "generic".to_owned(),
            label: "Files".to_owned(),
            traits: Vec::new(),
        })
    }

    fn steps(&self, _: &Detected) -> Vec<Step> {
        vec![
            Step {
                name: "assets",
                version: "2",
                run: assets,
            },
            Step {
                name: "tables",
                version: "1",
                run: tables,
            },
        ]
    }
}

fn assets(cx: &Ctx<'_>) -> Outcome {
    let mut report = Report::default();
    let mut by_ext: BTreeMap<String, u64> = BTreeMap::new();
    let mut images = Vec::new();
    for f in &cx.files.files {
        *by_ext.entry(ext(f)).or_default() += 1;
        if IMAGES.contains(&ext(f).as_str()) {
            images.push(f.as_str());
        }
    }
    let n = |list: &[&str]| -> u64 {
        list.iter()
            .map(|e| by_ext.get(*e).copied().unwrap_or(0))
            .sum()
    };
    report.count("images", n(IMAGES));
    report.count("audio", n(AUDIO));
    report.count("video", n(VIDEO));
    report.count("fonts", n(FONTS));
    report.count("scripts", n(SCRIPTS));
    for (format, what) in DATA {
        if let Some(&count) = by_ext.get(*format) {
            report.not_decoded.push(NotDecoded {
                format: (*format).to_owned(),
                files: count,
                reader: None,
                why: (*what).to_owned(),
            });
        }
    }
    // Wwise packages and banks hide behind any extension: sniff their magic.
    let mut wwise = 0u64;
    for f in &cx.files.files {
        let e = ext(f);
        if matches!(e.as_str(), "pck" | "bnk" | "") || f.to_ascii_lowercase().contains("wwise") {
            let head = cx.files.head(f, 4);
            if head == b"AKPK" || head == b"BKHD" {
                wwise += 1;
            }
        }
    }
    if wwise > 0 {
        report.count("audio_packages", wwise);
        report.not_decoded.push(NotDecoded {
            format: "wwise".to_owned(),
            files: wwise,
            reader: Some("vgmstream (study: audio_decode.py)".to_owned()),
            why: "Wwise sound packages and banks".to_owned(),
        });
    }
    // Sample images, spread over the tree, bigger than icons.
    let mut picked: Vec<&str> = images
        .iter()
        .copied()
        .filter(|f| {
            imagesize::size(cx.files.path(f)).is_ok_and(|s| s.width >= 64 && s.height >= 64)
        })
        .collect();
    if picked.len() > SAMPLE_IMAGES {
        #[allow(clippy::cast_precision_loss)]
        let step = picked.len() as f64 / SAMPLE_IMAGES as f64;
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            clippy::cast_precision_loss
        )]
        let spread: Vec<&str> = (0..SAMPLE_IMAGES)
            .map(|i| picked[(i as f64 * step) as usize])
            .collect();
        picked = spread;
    }
    report.images = picked.iter().map(|f| cx.rel(&cx.files.path(f))).collect();
    let total = cx.files.files.len();
    let detail = format!("{total} files · {} images · {} sounds", n(IMAGES), n(AUDIO));
    Outcome::Done(detail, report)
}

fn tables(cx: &Ctx<'_>) -> Outcome {
    let mut report = Report::default();
    let dir = cx.tables();
    let _ = std::fs::remove_dir_all(&dir);
    let mut n = 0u64;
    let mut used = std::collections::HashSet::new();
    for f in &cx.files.files {
        let e = ext(f);
        if !matches!(e.as_str(), "json" | "csv" | "tsv") {
            continue;
        }
        let path = cx.files.path(f);
        if std::fs::metadata(&path).map_or(true, |m| m.len() < 8) {
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        let text = String::from_utf8_lossy(&bytes);
        let rows = if e == "json" {
            serde_json::from_str::<serde_json::Value>(&text)
                .ok()
                .and_then(|v| super::rows_of_json(&v))
        } else {
            super::rows_of_csv(&text)
        };
        let Some(rows) = rows else { continue };
        // Engine asset serializations (Cocos `import/`), not tables.
        if rows
            .first()
            .is_some_and(|r| r.get("__type__").is_some() || r.get("__id__").is_some())
        {
            continue;
        }
        let stem = f
            .rsplit('/')
            .next()
            .unwrap_or(f)
            .rsplit_once('.')
            .map_or(f.as_str(), |(s, _)| s);
        let mut name = stem.to_owned();
        let mut k = 2;
        while !used.insert(name.clone()) {
            name = format!("{stem}_{k}");
            k += 1;
        }
        if super::write_table(&dir, &name, &rows).is_ok() {
            report.coverage.push(super::Coverage {
                table: name,
                rows: rows.len() as u64,
                bytes_left: 0,
                ok: true,
            });
            n += 1;
        }
    }
    report.handled.extend(["json".to_owned(), "csv".to_owned()]);
    Outcome::Done(format!("{n} JSON/CSV tables"), report)
}
