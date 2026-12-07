//! `unreal` (best effort): `.pak` files are listed and unpacked with `repak` when it is on PATH;
//! CSV/JSON `DataTable` exports inside them become tables through the generic reader. Cooked
//! `.uasset` `DataTables` need the game's mappings and stay listed as not decoded.

use std::process::Command;
use std::time::Duration;

use super::{Ctx, Decoder, Detected, Listing, NotDecoded, Outcome, Report, Step, ext};

pub struct Unreal;
pub static UNREAL: Unreal = Unreal;

impl Decoder for Unreal {
    fn id(&self) -> &'static str {
        "unreal"
    }

    fn detect(&self, files: &Listing) -> Option<Detected> {
        let paks = files.any(|p| ext(p) == "pak" && files.head(p, 4) != *b"GDPC");
        let lib = files.any(|p| {
            let n = p.rsplit('/').next().unwrap_or(p);
            n.starts_with("libUE4") || n.starts_with("libUnreal") || p.contains("/Engine/Binaries/")
        });
        if !paks && !lib {
            return None;
        }
        Some(Detected {
            plugin: "unreal".to_owned(),
            label: "Unreal".to_owned(),
            traits: Vec::new(),
        })
    }

    fn steps(&self, _: &Detected) -> Vec<Step> {
        vec![Step {
            name: "pak",
            version: "1",
            run: pak,
        }]
    }
}

fn pak(cx: &Ctx<'_>) -> Outcome {
    let paks = cx.files.matching(|p| ext(p) == "pak");
    let missing = |why: &str| NotDecoded {
        format: "pak".to_owned(),
        files: paks.len() as u64,
        reader: Some("repak (github.com/trumank/repak)".to_owned()),
        why: why.to_owned(),
    };
    let Some(repak) = crate::tools::locate("repak") else {
        return Outcome::Skip(
            "Unreal .pak files need repak. Install it from Start.".to_owned(),
            Report {
                not_decoded: vec![missing("repak isn't installed")],
                needs: vec!["repak".to_owned()],
                ..Report::default()
            },
        );
    };
    let dest = cx.out.join("files");
    let _ = std::fs::remove_dir_all(&dest);
    let mut report = Report::default();
    let mut listed = 0usize;
    let mut failed = Vec::new();
    for p in &paks {
        let path = cx.files.path(p);
        match super::run_tool(
            Command::new(&repak).arg("list").arg(&path),
            Duration::from_secs(300),
        ) {
            Ok(out) => listed += out.lines().count(),
            Err(e) => {
                failed.push(e);
                continue;
            }
        }
        if let Err(e) = super::run_tool(
            Command::new(&repak)
                .arg("unpack")
                .arg("--output")
                .arg(&dest)
                .arg(&path),
            Duration::from_secs(3600),
        ) {
            failed.push(e);
        }
    }
    if !failed.is_empty() {
        report.not_decoded.push(missing(&format!(
            "{} pak(s) not read (encrypted? needs the AES key): {}",
            failed.len(),
            failed.first().cloned().unwrap_or_default()
        )));
    }
    // DataTables exported as CSV/JSON inside the pak: the generic reader's shapes.
    let listing = Listing::new(&dest);
    let out = cx.tables();
    let mut n = 0;
    for f in listing.matching(|p| matches!(ext(p).as_str(), "csv" | "json")) {
        let Ok(text) = std::fs::read_to_string(listing.path(f)) else {
            continue;
        };
        let rows = if ext(f) == "csv" {
            super::rows_of_csv(&text)
        } else {
            serde_json::from_str(&text)
                .ok()
                .and_then(|v| super::rows_of_json(&v))
        };
        if let Some(rows) = rows {
            let name = f
                .rsplit('/')
                .next()
                .unwrap_or(f)
                .rsplit_once('.')
                .map_or(f, |(s, _)| s);
            if super::write_table(&out, name, &rows).is_ok() {
                n += 1;
                report.coverage.push(super::Coverage {
                    table: name.to_owned(),
                    rows: rows.len() as u64,
                    bytes_left: 0,
                    ok: true,
                });
            }
        }
    }
    let uassets = listing.matching(|p| ext(p) == "uasset").len();
    report.count("assets", uassets as u64);
    if uassets > 0 {
        report.not_decoded.push(NotDecoded {
            format: "uasset".to_owned(),
            files: uassets as u64,
            reader: Some("FModel / CUE4Parse with the game's mappings".to_owned()),
            why: "cooked assets (DataTables, widgets)".to_owned(),
        });
    }
    report.handled.push("pak".to_owned());
    Outcome::Done(
        format!("{listed} files in {} pak(s), {n} tables", paks.len()),
        report,
    )
}
