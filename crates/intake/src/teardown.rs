//! Scan for references (doc 15, I3–I6): apps, videos, store pages and web games. Everything here
//! is tools: unpack → decoders → `index/tables.db` → digests → media → finding cards. Agents start
//! from the digests, never from raw files.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};

use crate::app::{self, Listing, Report};
use crate::media;
use crate::sources::{
    Digest, Finding, Source, SourceStep, StepStatus, human_bytes, plural, rel, source_dir, step,
};
use crate::systems;
use crate::tables;

/// Most sprite sheets per app (≤ 8 per area for the vision read).
const SPRITE_SHEETS: usize = 6;

/// `media/media.json`: what media steps made, for Start and the read job.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MediaIndex {
    /// Contact sheets of sprites, screenshots or video frames (source-relative).
    #[serde(default)]
    pub sheets: Vec<media::Sheet>,
    #[serde(default)]
    pub shots: Vec<String>,
    #[serde(default)]
    pub palette: Vec<String>,
    #[serde(default)]
    pub frames: usize,
    #[serde(default)]
    pub transitions: Vec<media::Transition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seconds: Option<f64>,
}

#[must_use]
pub fn media_index(project: &Project, id: &str) -> MediaIndex {
    fsutil::read_json(&source_dir(project, id).join("media/media.json")).unwrap_or_default()
}

fn save_media(dir: &Path, m: &MediaIndex) {
    let _ = fsutil::write_json(&dir.join("media/media.json"), m);
}

fn write_digest(
    project: &Project,
    dir: &Path,
    file: &str,
    heading: &str,
    slug: &str,
    body: &str,
    areas: Vec<String>,
) -> Option<Digest> {
    let path = dir.join("digests").join(file);
    fsutil::write_atomic(&path, body.as_bytes()).ok()?;
    Some(Digest {
        file: rel(project, &path),
        heading: heading.to_owned(),
        slug: slug.to_owned(),
        tokens: mosim_engine::util::estimate_tokens(body),
        areas,
        questions: Vec::new(),
    })
}

// ---------------------------------------------------------------------------------------------
// Apps

/// Unpacks and decodes an app (or a folder of a web game's files) and writes its tables,
/// digests, media and findings.
pub fn scan_files(project: &Project, source: &mut Source, root: &Path, mut steps: Vec<SourceStep>) {
    let dir = source_dir(project, &source.id);
    let listing = Listing::new(root);
    let scan = app::decode(&dir, &listing);
    steps.extend(scan.steps.iter().cloned());
    let label = app::engine_label(&scan.detected);
    let mut report = scan.report;
    dedupe_not_decoded(&mut report);

    // Index.
    let summary = match tables::build(&dir, &report.coverage) {
        Ok(s) => {
            steps.push(step(
                "index tables",
                StepStatus::Ok,
                format!("{} tables · {} rows", s.tables, s.rows),
            ));
            s
        }
        Err(e) => {
            steps.push(step("index tables", StepStatus::Failed, e));
            tables::Summary::default()
        }
    };

    // Media: sprite sheets and a palette.
    let mut media_ix = MediaIndex::default();
    let images: Vec<PathBuf> = report
        .images
        .iter()
        .map(|r| dir.join(r))
        .filter(|p| p.is_file())
        .collect();
    if !images.is_empty() {
        steps.push(sprite_sheets(project, &dir, &images, &mut media_ix));
    }
    save_media(&dir, &media_ix);
    let _ = fsutil::write_json(&dir.join("raw/report.json"), &report);

    // Digests (text digests of a web page stay; callers merge them).
    for area in AREA_SLUGS {
        let _ = std::fs::remove_file(dir.join("digests").join(format!("{area}.md")));
    }
    let (mut digests, systems_found) = system_digests(project, &dir, &source.id);
    let sheet_names: Vec<String> = media_ix
        .sheets
        .iter()
        .map(|s| s.file.display().to_string())
        .collect();
    for area in ["look", "ui", "feel", "audio", "story"] {
        if let Some(body) = systems::area_digest(area, &label, &report, &summary, &sheet_names)
            && let Some(d) = write_digest(
                project,
                &dir,
                &format!("{area}.md"),
                area,
                area,
                &body,
                vec![area.to_owned()],
            )
        {
            digests.push(d);
        }
    }
    // Earlier vision reads stay (they are paid for).
    digests.extend(read_digests(project, &dir));
    source.digests.retain(|d| {
        !d.slug.starts_with("sys-")
            && !d.slug.starts_with("read-")
            && !AREA_SLUGS.contains(&d.slug.as_str())
    });
    source.digests.extend(digests);
    source.engine = Some(label.clone());
    source.media = media_ix
        .sheets
        .iter()
        .map(|s| s.file.display().to_string())
        .collect();
    source.steps = steps;
    source.findings = app_findings(source, &label, &report, &summary, &systems_found, &media_ix);
}

/// Contact sheets and a palette of an app's sprites (or what waits for ffmpeg).
fn sprite_sheets(
    project: &Project,
    dir: &Path,
    images: &[PathBuf],
    media_ix: &mut MediaIndex,
) -> SourceStep {
    if !media::has_ffmpeg() {
        return crate::sources::needs_tool(
            "contact sheets",
            "ffmpeg",
            format!("{} sprites wait for ffmpeg to tile them", images.len()),
        );
    }
    let sheets = media::sheets(images, &dir.join("media"), "sprites", 30, SPRITE_SHEETS);
    media_ix.palette = media::palette_of(&images[..images.len().min(60)]).unwrap_or_default();
    let done = if sheets.is_empty() {
        step(
            "contact sheets",
            StepStatus::Failed,
            "ffmpeg couldn't tile the sprites",
        )
    } else {
        step(
            "contact sheets",
            StepStatus::Ok,
            format!(
                "{} sheets of {} sprites",
                sheets.len(),
                images.len().min(SPRITE_SHEETS * 30)
            ),
        )
    };
    media_ix.sheets = sheets
        .into_iter()
        .map(|mut s| {
            s.file = PathBuf::from(rel(project, &s.file));
            s
        })
        .collect();
    done
}

/// Slugs of the tools' area digests.
const AREA_SLUGS: [&str; 5] = ["look", "ui", "feel", "audio", "story"];

/// One digest per routed system (`digests/systems/<id>.md`), replacing earlier ones.
fn system_digests(
    project: &Project,
    dir: &Path,
    source_id: &str,
) -> (Vec<Digest>, Vec<systems::Route>) {
    let _ = std::fs::remove_dir_all(dir.join("digests/systems"));
    let mut digests = Vec::new();
    let Ok(conn) = tables::open(dir) else {
        return (digests, Vec::new());
    };
    let infos = tables::tables(&conn);
    let routes = systems::routes(dir, &infos);
    for r in &routes.systems {
        let body = systems::system_digest(&conn, source_id, r, &infos);
        if let Some(d) = write_digest(
            project,
            dir,
            &format!("systems/{}.md", r.id),
            &r.name,
            &format!("sys-{}", r.id),
            &body,
            r.areas.clone(),
        ) {
            digests.push(d);
        }
    }
    (digests, routes.systems)
}

fn dedupe_not_decoded(report: &mut Report) {
    let mut out: Vec<app::NotDecoded> = Vec::new();
    for n in std::mem::take(&mut report.not_decoded) {
        match out.iter_mut().find(|x| x.format == n.format) {
            Some(x) => {
                if x.reader.is_none() {
                    x.reader = n.reader;
                    x.why = n.why;
                }
                x.files = x.files.max(n.files);
            }
            None => out.push(n),
        }
    }
    report.not_decoded = out;
}

#[allow(clippy::too_many_lines)]
fn app_findings(
    source: &Source,
    label: &str,
    report: &Report,
    summary: &tables::Summary,
    systems: &[systems::Route],
    media_ix: &MediaIndex,
) -> Vec<Finding> {
    let n = |k: &str| report.counts.get(k).copied().unwrap_or(0);
    let fmt = |x: u64| {
        let s = x.to_string();
        let mut out = String::new();
        for (i, c) in s.chars().enumerate() {
            if i > 0 && (s.len() - i) % 3 == 0 {
                out.push(',');
            }
            out.push(c);
        }
        out
    };
    let systems_for = |area: &str| -> Vec<&systems::Route> {
        systems
            .iter()
            .filter(|s| s.areas.iter().any(|a| a == area))
            .collect()
    };
    let digest_for = |slug: &str| {
        source
            .digests
            .iter()
            .find(|d| d.slug == slug)
            .map(|d| d.file.clone())
    };
    let mut out = vec![Finding {
        group: "App".to_owned(),
        title: source.name.clone(),
        lines: vec![
            label.to_owned(),
            format!(
                "{} tables · {} rows · {} scripts",
                fmt(summary.tables),
                fmt(summary.rows),
                fmt(n("scripts"))
            ),
            source.bytes.map(human_bytes).unwrap_or_default(),
        ],
        sample: None,
        areas: Vec::new(),
    }];
    let economy = systems_for("economy");
    if !economy.is_empty() {
        let tables: usize = economy.iter().map(|s| s.tables.len()).sum();
        out.push(Finding {
            group: "Economy data".to_owned(),
            title: format!("{} decoded", plural(tables, "table")),
            lines: vec![format!(
                "{} systems: {}",
                economy.len(),
                economy
                    .iter()
                    .take(6)
                    .map(|s| s.name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            )],
            sample: digest_for(&format!("sys-{}", economy[0].id)),
            areas: vec!["economy".to_owned(), "monetization".to_owned()],
        });
    }
    let progression = systems_for("progression");
    if !progression.is_empty() {
        out.push(Finding {
            group: "Progression".to_owned(),
            title: format!(
                "{} tables",
                progression.iter().map(|s| s.tables.len()).sum::<usize>()
            ),
            lines: vec![
                progression
                    .iter()
                    .take(6)
                    .map(|s| s.name.as_str())
                    .collect::<Vec<_>>()
                    .join(", "),
            ],
            sample: digest_for(&format!("sys-{}", progression[0].id)),
            areas: vec!["progression".to_owned()],
        });
    }
    if n("ui_prefabs") + n("ui_screens") + n("popups") + n("prefabs") + n("ui_atlases") > 0 {
        let prefabs = n("ui_prefabs").max(n("prefabs"));
        let mut lines = Vec::new();
        if prefabs > 0 {
            lines.push(format!(
                "{} screens · {} popups (by name)",
                fmt(n("ui_screens")),
                fmt(n("popups"))
            ));
        }
        if n("ui_atlases") > 0 {
            lines.push(format!("{} UI atlases", fmt(n("ui_atlases"))));
        }
        out.push(Finding {
            group: "UI".to_owned(),
            title: if prefabs > 0 {
                format!("{} UI prefabs", fmt(prefabs))
            } else {
                format!("{} UI atlases", fmt(n("ui_atlases")))
            },
            lines,
            sample: digest_for("ui"),
            areas: vec!["ui".to_owned()],
        });
    }
    if n("sprites") + n("images") + n("textures") > 0 {
        let mut lines = vec![format!(
            "{} sprites · {} images",
            fmt(n("sprites")),
            fmt(n("images") + n("textures"))
        )];
        if !media_ix.palette.is_empty() {
            lines.push(format!("palette {}", media_ix.palette.join(" ")));
        }
        out.push(Finding {
            group: "Art".to_owned(),
            title: format!("{} contact sheets", media_ix.sheets.len()),
            lines,
            sample: media_ix
                .sheets
                .first()
                .map(|s| s.file.display().to_string()),
            areas: vec!["look".to_owned()],
        });
    }
    if !report.clips.is_empty() || n("effects") + n("particle_systems") > 0 {
        let mut lines = vec![format!(
            "{} timed · {} UI clips",
            fmt(report.clips.len() as u64),
            fmt(n("ui_clips"))
        )];
        if n("effects") > 0 {
            lines.push(format!("{} effects", fmt(n("effects"))));
        }
        if n("particle_systems") > 0 {
            lines.push(format!("{} particle systems", fmt(n("particle_systems"))));
        }
        out.push(Finding {
            group: "Feel & VFX".to_owned(),
            title: format!("{} clips", fmt(n("clips").max(report.clips.len() as u64))),
            lines,
            sample: digest_for("feel"),
            areas: vec!["feel".to_owned()],
        });
    }
    if n("audio") + n("audio_packages") > 0 {
        out.push(Finding {
            group: "Audio".to_owned(),
            title: format!("{} sounds", fmt(n("audio"))),
            lines: if n("audio_packages") > 0 {
                vec![format!(
                    "{} Wwise packages (not decoded)",
                    fmt(n("audio_packages"))
                )]
            } else {
                Vec::new()
            },
            sample: digest_for("audio"),
            areas: vec!["audio".to_owned()],
        });
    }
    let narrative = summary.by_kind.get("narrative").copied().unwrap_or(0);
    if narrative + summary.text_keys > 0 {
        let mut lines = vec![format!(
            "{} scripts · {} text keys",
            fmt(n("scripts")),
            fmt(summary.text_keys)
        )];
        if let Some(share) = summary.english_share {
            lines.push(format!("English {:.0}%", share * 100.0));
        }
        out.push(Finding {
            group: "Story".to_owned(),
            title: format!("{narrative} narrative tables"),
            lines,
            sample: digest_for("story"),
            areas: vec!["story".to_owned()],
        });
    }
    if !report.not_decoded.is_empty() {
        out.push(Finding {
            group: "Not decoded".to_owned(),
            title: format!("{} formats", report.not_decoded.len()),
            lines: report
                .not_decoded
                .iter()
                .take(8)
                .map(|x| {
                    let mut l = format!("{} × {}: {}", fmt(x.files), x.format, x.why);
                    if let Some(r) = &x.reader {
                        let _ = write!(l, " → {r}");
                    }
                    l
                })
                .collect(),
            sample: None,
            areas: Vec::new(),
        });
    }
    let failed: Vec<&SourceStep> = source
        .steps
        .iter()
        .filter(|s| s.status == StepStatus::Failed)
        .collect();
    if !failed.is_empty() {
        out.push(Finding {
            group: "Not decoded".to_owned(),
            title: format!("{} failed", plural(failed.len(), "step")),
            lines: failed
                .iter()
                .map(|s| format!("{}: {}", s.name, s.detail.clone().unwrap_or_default()))
                .collect(),
            sample: None,
            areas: Vec::new(),
        });
    }
    out
}

/// Scans an app file: unpack, then [`scan_files`].
pub fn scan_app(project: &Project, source: &mut Source, input: &Path) {
    let dir = source_dir(project, &source.id);
    let raw = dir.join("raw");
    let dest = raw.join("extracted");
    let version = "1";
    let print = crate::stamp::fingerprint(&[input.to_path_buf()]);
    let mut steps = Vec::new();
    let root = match crate::stamp::current(&raw, "unpack", version, print) {
        Some(s) if dest.is_dir() || !s.detail.starts_with("unpacked") => {
            steps.push(step("unpack", StepStatus::Ok, s.detail));
            if dest.is_dir() {
                dest
            } else {
                input.parent().unwrap_or(input).to_path_buf()
            }
        }
        _ => match app::unpack::unpack(input, &dest) {
            Ok(u) => {
                let detail = if u.root == dest {
                    let mut d = format!("unpacked {} files · {}", u.files, human_bytes(u.bytes));
                    if !u.inner.is_empty() {
                        let _ = write!(d, " (with {})", u.inner.join(", "));
                    }
                    d
                } else {
                    "read in place (not a zip)".to_owned()
                };
                crate::stamp::write(
                    &raw,
                    &crate::stamp::Stamp {
                        step: "unpack".to_owned(),
                        version: version.to_owned(),
                        inputs: print,
                        ok: true,
                        detail: detail.clone(),
                        at: mosim_engine::sessions::now(),
                    },
                );
                steps.push(step("unpack", StepStatus::Ok, detail));
                u.root
            }
            Err(why) => {
                steps.push(step("unpack", StepStatus::Failed, why.clone()));
                source.steps = steps;
                source.findings = vec![Finding {
                    group: "Not decoded".to_owned(),
                    title: source.name.clone(),
                    lines: vec![source.bytes.map(human_bytes).unwrap_or_default(), why],
                    sample: None,
                    areas: Vec::new(),
                }];
                return;
            }
        },
    };
    scan_files(project, source, &root, steps);
}

// ---------------------------------------------------------------------------------------------
// Videos

/// Keyframes, sheets (one per ~2 min), timed transitions and a tools digest; the video file is
/// deleted afterwards (frames are ~1% of it).
#[allow(clippy::too_many_lines)]
pub fn scan_video(
    project: &Project,
    source: &mut Source,
    video: &Path,
    mut steps: Vec<SourceStep>,
    keep_video: bool,
) {
    let dir = source_dir(project, &source.id);
    let media_dir = dir.join("media");
    if !media::has_ffmpeg() {
        // Keep the video: its frames come out once ffmpeg is installed.
        steps.push(crate::sources::needs_tool(
            "keyframes",
            "ffmpeg",
            "Keyframes and contact sheets need ffmpeg.",
        ));
        source.steps = steps;
        return;
    }
    let seconds = media::duration(video);
    let frames = match media::keyframes(video, &media_dir.join("frames"), 0.3, 1200) {
        Ok(f) => {
            steps.push(step(
                "keyframes",
                StepStatus::Ok,
                format!("{} scene changes", f.len()),
            ));
            f
        }
        Err(e) => {
            steps.push(step("keyframes", StepStatus::Failed, e));
            source.steps = steps;
            return;
        }
    };
    let sheets = media::video_sheets(&frames, &media_dir, "video");
    steps.push(step(
        "contact sheets",
        if sheets.is_empty() {
            StepStatus::Failed
        } else {
            StepStatus::Ok
        },
        format!("{} sheets (one per 2 min)", sheets.len()),
    ));
    let transitions = media::transitions(&frames);
    let mut m = MediaIndex {
        frames: frames.len(),
        transitions: transitions.clone(),
        seconds,
        palette: sheets
            .first()
            .and_then(|s| media::palette(&s.file).ok())
            .unwrap_or_default(),
        ..MediaIndex::default()
    };
    m.sheets = sheets
        .into_iter()
        .map(|mut s| {
            s.file = PathBuf::from(rel(project, &s.file));
            s
        })
        .collect();
    let mut csv = String::from("start_s,end_s,ms,frame_a,frame_b\n");
    for (i, w) in frames.windows(2).enumerate() {
        let ms = (w[1].t - w[0].t) * 1000.0;
        if ms < 2000.0 {
            let _ = writeln!(
                csv,
                "{:.3},{:.3},{:.0},{},{}",
                w[0].t,
                w[1].t,
                ms,
                i + 1,
                i + 2
            );
        }
    }
    let _ = fsutil::write_atomic(&media_dir.join("feel.csv"), csv.as_bytes());
    save_media(&dir, &m);
    if !keep_video && !m.sheets.is_empty() {
        let _ = std::fs::remove_file(video);
        steps.push(step(
            "delete video",
            StepStatus::Ok,
            "frames kept, video removed",
        ));
    }
    // A tools digest the read job and answer jobs start from.
    let mut body = format!("# Video: {}\n\n", source.name);
    if let Some(s) = seconds {
        let _ = writeln!(
            body,
            "{:.0} min · {} scene changes · {} quick changes (< 2 s).\n",
            s / 60.0,
            frames.len(),
            transitions.len()
        );
    }
    body.push_str("Sheets (each covers ~2 minutes, frames in reading order):\n");
    for s in &m.sheets {
        let _ = writeln!(
            body,
            "- `{}` {:.0}:{:02.0}–{:.0}:{:02.0}",
            s.file.display(),
            (s.from.unwrap_or(0.0) / 60.0).floor(),
            s.from.unwrap_or(0.0) % 60.0,
            (s.to.unwrap_or(0.0) / 60.0).floor(),
            s.to.unwrap_or(0.0) % 60.0
        );
    }
    if !transitions.is_empty() {
        body.push_str("\nQuick changes (ms between scene changes; `media/feel.csv` has all):\n");
        for t in transitions.iter().take(40) {
            let _ = writeln!(body, "- {:.2}s → {:.2}s: {} ms", t.start, t.end, t.ms);
        }
    }
    let mut digests: Vec<Digest> = write_digest(
        project,
        &dir,
        "video.md",
        "Video",
        "video",
        &body,
        vec![
            "loop".to_owned(),
            "look".to_owned(),
            "ui".to_owned(),
            "feel".to_owned(),
        ],
    )
    .into_iter()
    .collect();
    digests.extend(read_digests(project, &dir));
    source.digests = digests;
    source.media = m
        .sheets
        .iter()
        .map(|s| s.file.display().to_string())
        .collect();
    source.steps = steps;
    source.findings = vec![Finding {
        group: "Video".to_owned(),
        title: source.name.clone(),
        lines: vec![
            seconds.map_or_else(String::new, |s| {
                format!("{:.0} min · {} keyframes", s / 60.0, frames.len())
            }),
            format!(
                "{} contact sheets · {} quick changes timed",
                m.sheets.len(),
                transitions.len()
            ),
        ],
        sample: m.sheets.first().map(|s| s.file.display().to_string()),
        areas: vec![
            "loop".to_owned(),
            "look".to_owned(),
            "ui".to_owned(),
            "feel".to_owned(),
        ],
    }];
}

// ---------------------------------------------------------------------------------------------
// Store pages

/// Screenshots (up to 12) and a sheet of them; trailer URLs are returned to add as video sources.
pub fn store_shots(
    project: &Project,
    source: &mut Source,
    html: &str,
    steps: &mut Vec<SourceStep>,
) -> Vec<String> {
    let dir = source_dir(project, &source.id);
    let (shots, trailers) = media::store_media(html);
    if shots.is_empty() {
        steps.push(step(
            "screenshots",
            StepStatus::Skipped,
            "none found on the page",
        ));
        return trailers;
    }
    let shot_dir = dir.join("media/store");
    let mut saved = Vec::new();
    for (i, url) in shots.iter().take(12).enumerate() {
        let to = shot_dir.join(format!("{:02}.img", i + 1));
        if crate::sources::fetch(url, &to).is_ok()
            && imagesize::size(&to).is_ok_and(|s| s.width >= 200 && s.height >= 200)
        {
            saved.push(to);
        } else {
            let _ = std::fs::remove_file(&to);
        }
    }
    if !saved.is_empty() && !media::has_ffmpeg() {
        steps.push(crate::sources::needs_tool(
            "store sheet",
            "ffmpeg",
            "A contact sheet of the shots needs ffmpeg.",
        ));
    }
    let mut m = media_index(project, &source.id);
    m.shots = saved.iter().map(|p| rel(project, p)).collect();
    if let Ok(sheet) = media::contact_sheet(&saved, &dir.join("media/store-sheet.jpg"), 4, 320) {
        m.palette = media::palette_of(&saved).unwrap_or_default();
        m.sheets = vec![media::Sheet {
            file: PathBuf::from(rel(project, &sheet.file)),
            ..sheet
        }];
    }
    save_media(&dir, &m);
    steps.push(step(
        "screenshots",
        if saved.is_empty() {
            StepStatus::Failed
        } else {
            StepStatus::Ok
        },
        format!("{} store shots", saved.len()),
    ));
    source.media = m
        .sheets
        .iter()
        .map(|s| s.file.display().to_string())
        .chain(m.shots.iter().cloned())
        .collect();
    if !saved.is_empty() {
        source.findings.push(Finding {
            group: "Art".to_owned(),
            title: format!("{} store shots", saved.len()),
            lines: if m.palette.is_empty() {
                Vec::new()
            } else {
                vec![format!("palette {}", m.palette.join(" "))]
            },
            sample: m
                .sheets
                .first()
                .map(|s| s.file.display().to_string())
                .or_else(|| m.shots.first().cloned()),
            areas: vec!["look".to_owned(), "ui".to_owned()],
        });
    }
    trailers
}

// ---------------------------------------------------------------------------------------------
// Vision reads (written by the `read` job; registered as digests)

/// `reads/<area>.md` the read job wrote, as digests (`read-look` …).
#[must_use]
pub fn read_digests(project: &Project, dir: &Path) -> Vec<Digest> {
    let Ok(entries) = std::fs::read_dir(dir.join("reads")) else {
        return Vec::new();
    };
    let mut out: Vec<Digest> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "md"))
        .filter_map(|p| {
            let area = p.file_stem()?.to_string_lossy().into_owned();
            let body = std::fs::read_to_string(&p).ok()?;
            let areas = if crate::bank::area(&area).is_some() {
                vec![area.clone()]
            } else {
                crate::bank::areas_for(&area, &body)
            };
            Some(Digest {
                file: rel(project, &p),
                heading: format!("Vision read: {area}"),
                slug: format!("read-{area}"),
                tokens: mosim_engine::util::estimate_tokens(&body),
                areas,
                questions: Vec::new(),
            })
        })
        .collect();
    out.sort_by(|a, b| a.slug.cmp(&b.slug));
    out
}
