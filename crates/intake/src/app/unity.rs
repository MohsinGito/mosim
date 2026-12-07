//! `unity`: IL2CPP and Mono builds, HybridCLR/ILRuntime hot code, Luban tables, `YooAsset` and
//! Addressables bundles (plain, XOR-ed or offset), Spine, Wwise/FMOD. Assets are read by `UnityPy`
//! (`unity_scan.py`); code by `Cpp2IL` + ilspycmd when installed; Luban tables by the study's
//! `luban_decode.py`, which interprets the game's own decompiled readers (never runs them).

use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use mosim_project::fsutil;

use super::{Ctx, Decoder, Detected, Listing, NotDecoded, Outcome, Report, Step, ext, python};

pub struct Unity;
pub static UNITY: Unity = Unity;

/// `2022.3.10f1` from the first bytes of Unity's data files.
fn version(files: &Listing) -> Option<String> {
    let candidates = files.matching(|p| {
        let name = p.rsplit('/').next().unwrap_or(p).to_ascii_lowercase();
        matches!(
            name.as_str(),
            "globalgamemanagers" | "data.unity3d" | "unity default resources" | "maindata"
        ) || name == "level0"
    });
    for f in candidates {
        let head = files.head(f, 64 * 1024);
        let text = String::from_utf8_lossy(&head);
        for (i, _) in text.match_indices("20") {
            let s: String = text[i..]
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '.')
                .collect();
            let parts: Vec<&str> = s.split('.').collect();
            if parts.len() == 3
                && parts[0].len() == 4
                && parts[1].chars().all(|c| c.is_ascii_digit())
                && parts[2].chars().next().is_some_and(|c| c.is_ascii_digit())
                && parts[2].chars().any(|c| matches!(c, 'f' | 'p' | 'b' | 'a'))
            {
                return Some(s);
            }
        }
    }
    None
}

impl Decoder for Unity {
    fn id(&self) -> &'static str {
        "unity"
    }

    fn detect(&self, files: &Listing) -> Option<Detected> {
        let il2cpp = files.any(|p| {
            p.ends_with("libil2cpp.so")
                || p.ends_with("global-metadata.dat")
                || p.contains("UnityFramework.framework")
                || p.ends_with("GameAssembly.dll")
        });
        let mono = files.any(|p| p.ends_with("Managed/Assembly-CSharp.dll"));
        let unity = il2cpp
            || mono
            || files.any(|p| {
                p.ends_with("libunity.so")
                    || p.ends_with("globalgamemanagers")
                    || p.ends_with("data.unity3d")
                    || p.ends_with("UnityPlayer.dll")
            });
        if !unity {
            return None;
        }
        let mut label = "Unity".to_owned();
        if let Some(v) = version(files) {
            label = format!("Unity {v}");
        }
        label.push_str(if il2cpp { " IL2CPP" } else { " Mono" });
        let mut traits = Vec::new();
        let lower = |p: &str| p.to_ascii_lowercase();
        if files.any(|p| lower(p).contains("hybridclr") || p.ends_with(".dll.bytes")) {
            traits.push("HybridCLR".to_owned());
        }
        if files.any(|p| lower(p).contains("ilruntime")) {
            traits.push("ILRuntime".to_owned());
        }
        if files.any(|p| {
            let l = lower(p);
            l.contains("luban")
                || l.ends_with(".g.bytes")
                || (l.contains("/tb") && l.ends_with(".bytes"))
        }) {
            traits.push("Luban tables".to_owned());
        }
        if files.any(|p| p.contains("/yoo/") || p.contains("PackageManifest_")) {
            traits.push("YooAsset".to_owned());
        }
        if files.any(|p| p.contains("/aa/") && p.ends_with("catalog.json")) {
            traits.push("Addressables".to_owned());
        }
        if files.any(|p| matches!(ext(p).as_str(), "bnk" | "wem")) {
            traits.push("Wwise".to_owned());
        }
        if files.any(|p| ext(p) == "bank") {
            traits.push("FMOD".to_owned());
        }
        if files.any(|p| lower(p).contains("spine") || ext(p) == "skel") {
            traits.push("Spine".to_owned());
        }
        Some(Detected {
            plugin: "unity".to_owned(),
            label,
            traits,
        })
    }

    fn steps(&self, _: &Detected) -> Vec<Step> {
        vec![
            Step {
                name: "assets",
                version: "4",
                run: assets,
            },
            Step {
                name: "code",
                version: "1",
                run: code,
            },
            Step {
                name: "luban",
                version: "1",
                run: luban,
            },
            Step {
                name: "text",
                version: "1",
                run: text,
            },
        ]
    }
}

fn assets(cx: &Ctx<'_>) -> Outcome {
    if !python::has_module("UnityPy") {
        return Outcome::Skip(
            "Reading Unity assets needs UnityPy (the research Python). Install it from Start."
                .to_owned(),
            Report {
                needs: vec!["unitypy".to_owned()],
                not_decoded: vec![NotDecoded {
                    format: "unity-assets".to_owned(),
                    files: cx
                        .files
                        .matching(|p| {
                            matches!(ext(p).as_str(), "assets" | "bundle" | "ab" | "unity3d" | "")
                        })
                        .len() as u64,
                    reader: Some("UnityPy".to_owned()),
                    why: "UnityPy isn't installed".to_owned(),
                }],
                ..Report::default()
            },
        );
    }
    let _ = std::fs::remove_dir_all(cx.out.join("tables"));
    let out = cx.out.clone();
    if let Err(e) = std::fs::create_dir_all(&out) {
        return Outcome::Failed(e.to_string());
    }
    match python::run(
        "unity_scan.py",
        &[&cx.files.root, &out],
        Duration::from_secs(4 * 3600),
    ) {
        Ok(stdout) => {
            let mut report: Report =
                fsutil::read_json(&out.join("scan.report.json")).unwrap_or_default();
            report.images = report
                .images
                .iter()
                .map(|p| cx.rel(std::path::Path::new(p)))
                .collect();
            let _ = std::fs::remove_file(out.join("scan.report.json"));
            Outcome::Done(
                stdout.trim().lines().last().unwrap_or("read").to_owned(),
                report,
            )
        }
        Err(e) => Outcome::Failed(e),
    }
}

/// `raw/code/`: C# from the game's assemblies. Mono ships them; IL2CPP needs `Cpp2IL` first.
fn code(cx: &Ctx<'_>) -> Outcome {
    let code_dir = cx.source.join("raw/code");
    let il2cpp = cx.files.any(|p| p.ends_with("global-metadata.dat"));
    // Both at once, so one Install gets the whole step going.
    let mut missing = Vec::new();
    if crate::tools::locate("ilspycmd").is_none() {
        missing.push("ilspycmd");
    }
    if il2cpp && crate::tools::locate("cpp2il").is_none() {
        missing.push("cpp2il");
    }
    if !missing.is_empty() {
        let report = Report {
            needs: missing.iter().map(|t| (*t).to_owned()).collect(),
            ..Report::default()
        };
        return Outcome::Skip(
            format!(
                "Reading the game's code needs {} (Luban and MonoBehaviour tables need it). Install from Start.",
                missing
                    .iter()
                    .map(|t| crate::tools::spec(t).map_or(*t, |s| s.label))
                    .collect::<Vec<_>>()
                    .join(" and ")
            ),
            report,
        );
    }
    let mut dlls: Vec<PathBuf> = cx
        .files
        .matching(|p| {
            (p.contains("Managed/") && p.ends_with(".dll") && !p.contains("/System"))
                || p.ends_with(".dll.bytes")
        })
        .iter()
        .map(|p| cx.files.path(p))
        .collect();
    if il2cpp {
        let Some(cpp2il) = crate::tools::locate("cpp2il") else {
            return Outcome::Failed("Cpp2IL went missing".to_owned());
        };
        let dummy = cx.out.join("dummydll");
        let game = cx.files.root.clone();
        if let Err(e) = super::run_tool(
            Command::new(cpp2il)
                .arg("--game-path")
                .arg(&game)
                .args(["--output-as", "dummydll", "--output-to"])
                .arg(&dummy),
            Duration::from_secs(3600),
        ) {
            return Outcome::Failed(format!("Cpp2IL: {e}"));
        }
        dlls.extend(
            crate::stamp::walk(&dummy)
                .into_iter()
                .filter(|p| p.extension().is_some_and(|e| e == "dll")),
        );
    }
    let mut n = 0;
    for dll in &dlls {
        let name = dll
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        if name.starts_with("Unity") || name.starts_with("System") || name.starts_with("mscorlib") {
            continue;
        }
        let out = code_dir.join(&name);
        let Some(mut ilspy) = crate::tools::command("ilspycmd") else {
            return Outcome::Failed("ilspycmd went missing".to_owned());
        };
        if super::run_tool(
            ilspy.arg("-p").arg("-o").arg(&out).arg(dll),
            Duration::from_secs(1800),
        )
        .is_ok()
        {
            n += 1;
        }
    }
    let mut report = Report::default();
    let cs = crate::stamp::walk(&code_dir)
        .iter()
        .filter(|p| p.extension().is_some_and(|e| e == "cs"))
        .count();
    report.count("code_files", cs as u64);
    Outcome::Done(format!("{n} assemblies → {cs} C# files"), report)
}

/// Luban binary tables, read with the game's decompiled readers.
fn luban(cx: &Ctx<'_>) -> Outcome {
    if !cx.detected.has("Luban tables") {
        return Outcome::Skip("no Luban tables".to_owned(), Report::default());
    }
    let tables_in = cx.out.join("luban");
    let mut bytes: Vec<String> = cx
        .files
        .matching(|p| p.ends_with(".bytes") && !p.ends_with(".dll.bytes"))
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
    bytes.retain(|p| {
        let l = p.to_ascii_lowercase();
        l.contains("/tb") || l.ends_with(".g.bytes") || l.contains("config")
    });
    let found = bytes.len() + std::fs::read_dir(&tables_in).map_or(0, Iterator::count);
    // The assembly whose code has Luban's `Tables` (`raw/code/<assembly>/Common/Tables.cs`).
    let code = crate::stamp::walk(&cx.source.join("raw/code"))
        .into_iter()
        .find(|p| p.ends_with("Common/Tables.cs"))
        .and_then(|p| {
            p.parent()
                .and_then(std::path::Path::parent)
                .map(std::path::Path::to_path_buf)
        })
        .unwrap_or_else(|| cx.source.join("raw/code"));
    if !code.join("Common/Tables.cs").is_file() {
        return Outcome::Skip(
            format!(
                "{found} Luban tables wait for the game's code (the code step) to name their columns."
            ),
            Report {
                not_decoded: vec![NotDecoded {
                    format: "luban".to_owned(),
                    files: found as u64,
                    reader: Some("Tb*/ByteBuf readers in the game's code".to_owned()),
                    why: "needs raw/code (Cpp2IL + ilspycmd)".to_owned(),
                }],
                ..Report::default()
            },
        );
    }
    // Plain `.bytes` files from the APK join the ones unity_scan pulled out of bundles.
    let _ = std::fs::create_dir_all(&tables_in);
    for p in &bytes {
        let name = p.rsplit('/').next().unwrap_or(p);
        let _ = std::fs::copy(cx.files.path(p), tables_in.join(name));
    }
    // Its own producer folder: the assets step clears `raw/unity/tables` when it runs.
    let out = cx.raw("luban").join("tables");
    match python::run(
        "luban_decode.py",
        &[&code, &tables_in, &out],
        Duration::from_secs(3600),
    ) {
        Ok(_) => {
            let mut report = Report::default();
            let status: serde_json::Value =
                fsutil::read_json(&out.join("_report.json")).unwrap_or_default();
            let mut ok = 0;
            if let Some(map) = status.as_object() {
                for (table, v) in map {
                    let good = v
                        .get("ok")
                        .and_then(serde_json::Value::as_bool)
                        .unwrap_or(v == "ok");
                    let rows = v
                        .get("rows")
                        .and_then(serde_json::Value::as_u64)
                        .unwrap_or(0);
                    let left = v
                        .get("left")
                        .and_then(serde_json::Value::as_u64)
                        .unwrap_or(0);
                    ok += u64::from(good);
                    report.coverage.push(super::Coverage {
                        table: table.rsplit('/').next().unwrap_or(table).to_owned(),
                        rows,
                        bytes_left: left,
                        ok: good,
                    });
                }
            }
            let _ = std::fs::rename(
                out.join("_report.json"),
                cx.raw("luban").join("report.json"),
            );
            report.handled.push("binary-textasset".to_owned());
            report.handled.push("bytes".to_owned());
            Outcome::Done(
                format!("{ok} of {} Luban tables decoded", report.coverage.len()),
                report,
            )
        }
        Err(e) => Outcome::Failed(format!("luban_decode: {e}")),
    }
}

/// English text for the tables (`text.g.bytes`: XXH64 keys) with the code's key templates.
fn text(cx: &Ctx<'_>) -> Outcome {
    // `en_US.text.g.bytes`: in the package, or pulled out of a bundle by the assets step.
    let is_text = |name: &str| {
        let l = name.to_ascii_lowercase();
        l.ends_with("text.g.bytes")
            && ["en_us", "en-us", "/en/", "english", "en."]
                .iter()
                .any(|m| l.contains(m))
    };
    let text_files: Vec<std::path::PathBuf> = cx
        .files
        .matching(is_text)
        .iter()
        .map(|p| cx.files.path(p))
        .chain(
            crate::stamp::walk(&cx.out.join("luban"))
                .into_iter()
                .filter(|p| p.file_name().is_some_and(|n| is_text(&n.to_string_lossy()))),
        )
        .collect();
    let luban_out = cx.raw("luban").join("tables");
    let code = cx.source.join("raw/code");
    let (Some(text), true, true) = (text_files.first(), code.is_dir(), luban_out.is_dir()) else {
        return Outcome::Skip(
            "no English text file with readable code and tables (Mosim joins text from tables.db instead)".to_owned(),
            Report::default(),
        );
    };
    let out = cx.out.join("text");
    match python::run(
        "lang.py",
        &[
            text,
            &code,
            std::path::Path::new("--tables"),
            &luban_out,
            std::path::Path::new("--out"),
            &out,
        ],
        Duration::from_secs(1800),
    ) {
        Ok(s) => Outcome::Done(
            s.trim().lines().last().unwrap_or("text joined").to_owned(),
            Report::default(),
        ),
        Err(e) => Outcome::Failed(format!("lang: {e}")),
    }
}
