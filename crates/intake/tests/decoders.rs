//! Decoders on small fixtures (doc 15, "Build it here"): a tiny Cocos build with a config pack,
//! a Phaser web game, a Godot pack, a Luban table read through the game's decompiled readers and
//! a 3-scene video. Each goes through the same Scan the app does and ends in `tables.db`,
//! digests and finding cards.

use std::io::Write as _;
use std::path::{Path, PathBuf};

use mosim_intake::sources::{self, SourceKind, StepStatus};
use mosim_intake::{datalock, tables};
use serde_json::json;

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// `python3 -m http.server` over the web fixture, killed and reaped when dropped.
struct Server(std::process::Child);

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn serve_web_fixture(py: &std::path::Path) -> (Server, u16) {
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let server = Server(
        std::process::Command::new(py)
            .args([
                "-m",
                "http.server",
                &port.to_string(),
                "--bind",
                "127.0.0.1",
            ])
            .current_dir(fixtures().join("web"))
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap(),
    );
    for _ in 0..50 {
        if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    (server, port)
}

fn project() -> (tempfile::TempDir, mosim_project::Project) {
    let dir = tempfile::tempdir().unwrap();
    let project = mosim_project::init::init(
        &dir.path().join("game"),
        mosim_project::init::InitOptions::default(),
    )
    .unwrap();
    (dir, project)
}

/// Zips a fixture folder (an app build) into `out`.
fn zip_dir(dir: &Path, out: &Path) {
    let f = std::fs::File::create(out).unwrap();
    let mut z = zip::ZipWriter::new(f);
    for p in mosim_intake::stamp::walk(dir) {
        let rel = p
            .strip_prefix(dir)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        z.start_file(rel, zip::write::SimpleFileOptions::default())
            .unwrap();
        z.write_all(&std::fs::read(&p).unwrap()).unwrap();
    }
    z.finish().unwrap();
}

fn scan_zip(
    project: &mosim_project::Project,
    tmp: &Path,
    fixture: &str,
    name: &str,
) -> sources::Source {
    let zip = tmp.join(name);
    zip_dir(&fixtures().join(fixture), &zip);
    let added = sources::add_path(project, &zip).unwrap();
    assert_eq!(added.kind, SourceKind::App);
    sources::scan(project, &added.id).unwrap()
}

#[test]
fn cocos_pack_decodes_with_column_names_and_text() {
    let (tmp, project) = project();
    let s = scan_zip(&project, tmp.path(), "cocos", "frost.apk");
    assert!(
        s.engine
            .as_deref()
            .unwrap_or("")
            .contains("Cocos Creator 2"),
        "{:?}",
        s.engine
    );
    let failed: Vec<_> = s
        .steps
        .iter()
        .filter(|x| x.status == StepStatus::Failed)
        .collect();
    assert!(failed.is_empty(), "{failed:?}");
    let dir = sources::reference_dir(&project).join(&s.id);
    let conn = tables::open(&dir).unwrap();
    let (cols, rows) =
        tables::query(&conn, "select id, name, price from Item order by id", 10).unwrap();
    assert_eq!(cols, ["id", "name", "price"]);
    // Text ids resolved through the Language table, XOR-ed prices unscrambled.
    assert_eq!(rows[1], [json!(1002), json!("Gems"), json!(250)]);
    // Modules split into raw/code, clips timed from the import JSON.
    assert!(dir.join("raw/code/Const.ts.js").is_file());
    let feel = s
        .digests
        .iter()
        .find(|d| d.slug == "feel")
        .expect("feel digest");
    let text = std::fs::read_to_string(project.resolve(&feel.file).unwrap()).unwrap();
    assert!(text.contains("popup_open | 230"), "{text}");
    assert!(
        s.findings.iter().any(|f| f.group == "UI"),
        "{:?}",
        s.findings
    );
    // A re-scan is stamped: no decoder runs twice on the same input.
    let again = sources::scan(&project, &s.id).unwrap();
    assert_eq!(again.digests.len(), s.digests.len());
}

#[test]
fn web_game_tables_digest_and_data_lock_copy_cell_for_cell() {
    let (tmp, project) = project();
    let s = scan_zip(&project, tmp.path(), "web", "frost-web.zip");
    assert!(
        s.engine.as_deref().unwrap_or("").contains("Phaser"),
        "{:?}",
        s.engine
    );
    let dir = sources::reference_dir(&project).join(&s.id);
    let conn = tables::open(&dir).unwrap();
    let names: Vec<String> = tables::tables(&conn).into_iter().map(|t| t.name).collect();
    for t in ["shop", "currencies", "player_level"] {
        assert!(names.iter().any(|n| n == t), "{names:?}");
    }
    // The economy digest exists and is capped; Scan shows an economy card.
    assert!(
        s.digests
            .iter()
            .any(|d| d.areas.iter().any(|a| a == "economy") && d.tokens < 6_000)
    );
    assert!(
        s.findings.iter().any(|f| f.group == "Economy data"),
        "{:?}",
        s.findings
    );

    // A mapping, and Mosim writes the data.
    write_frost_mapping(&dir);
    let (written, problems) = datalock::apply(&project, None);
    assert!(problems.is_empty(), "{problems:?}");
    assert_eq!(written.len(), 3);
    let cur: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(project.content_dir().join("economy/currencies.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        cur["currencies"][2],
        json!({ "id": "energy", "name": "Energy", "cap": 120 })
    );
    let skus = std::fs::read_to_string(project.content_dir().join("economy/skus.csv")).unwrap();
    assert!(skus.contains("starter,600,1.99"), "{skus}");
    assert_eq!(datalock::verify(&project), [] as [std::string::String; 0]);
    // A hand edit to generated data is caught.
    std::fs::write(
        project
            .content_dir()
            .join("economy/curves/player-level.csv"),
        "level,exp\n1,0\n2,999\n",
    )
    .unwrap();
    let drift = datalock::verify(&project);
    assert!(
        drift.iter().any(|p| p.contains("player-level.csv line 3")),
        "{drift:?}"
    );
    // Generated files pass the content checks (schema for JSON, shape for CSV).
    for f in ["economy/currencies.json", "economy/skus.csv"] {
        let rel = format!("{}/{f}", project.config.content);
        assert!(
            mosim_engine::checks::schema::check_file(&project, &rel).is_empty(),
            "{rel}"
        );
    }
}

/// The lock mapping the Frost web fixture's tests use: currencies, a curve and SKUs (with a change).
fn write_frost_mapping(dir: &std::path::Path) {
    std::fs::write(
        dir.join("mapping.json"),
        json!([
            { "area": "economy", "outputs": [
                { "file": "economy/currencies.json", "sql": "select id, name, cap from currencies" } ] },
            { "area": "progression", "outputs": [
                { "file": "economy/curves/player-level.csv", "sql": "select level, exp from player_level order by level" } ] },
            { "area": "monetization", "outputs": [
                { "file": "economy/skus.csv", "sql": "select id, gems, price from shop",
                  "transforms": [ { "op": "mul", "field": "gems", "value": 2, "where": { "id": "starter" } } ] } ] }
        ])
        .to_string(),
    )
    .unwrap();
}

#[test]
fn luban_tables_decode_through_the_games_readers() {
    let Ok(py) = which::which("python3") else {
        return;
    };
    let dir = mosim_intake::app::python::scripts_dir().unwrap();
    let out = tempfile::tempdir().unwrap();
    let status = std::process::Command::new(py)
        .arg("-I")
        .arg(dir.join("luban_decode.py"))
        .arg(fixtures().join("luban/code"))
        .arg(fixtures().join("luban/tables"))
        .arg(out.path())
        .output()
        .unwrap();
    assert!(
        status.status.success(),
        "{}",
        String::from_utf8_lossy(&status.stderr)
    );
    let rows: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(out.path().join("item_tbitem.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(rows[1]["Name"], "Gems");
    assert_eq!(rows[2]["Price"], 30);
    let report: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(out.path().join("_report.json")).unwrap())
            .unwrap();
    assert_eq!(report["item_tbitem"]["left"], 0);
}

#[test]
fn video_becomes_sheets_and_timed_changes_then_is_deleted() {
    if which::which("ffmpeg").is_err() {
        return;
    }
    let (_tmp, project) = project();
    let added = sources::add_path(&project, &fixtures().join("video.mp4")).unwrap();
    assert_eq!(added.kind, SourceKind::Video);
    let s = sources::scan(&project, &added.id).unwrap();
    assert!(
        s.steps.iter().all(|x| x.status != StepStatus::Failed),
        "{:?}",
        s.steps
    );
    assert_eq!(s.media.len(), 1);
    let dir = sources::reference_dir(&project).join(&s.id);
    let csv = std::fs::read_to_string(dir.join("media/feel.csv")).unwrap();
    // Red 1 s, blue 0.25 s, green: the blue flash is a 250 ms change.
    assert!(
        csv.lines()
            .skip(1)
            .any(|l| l
                .split(',')
                .nth(2)
                .is_some_and(|ms| (ms.parse::<f64>().unwrap() - 250.0).abs() < 90.0)),
        "{csv}"
    );
    assert!(
        !project.resolve(&s.files[0]).unwrap().exists(),
        "the video is deleted, frames kept"
    );
    assert_eq!(s.cite(), format!("video:{}", s.id));
    // A re-scan without the video keeps what it made.
    let again = sources::scan(&project, &s.id).unwrap();
    assert_eq!(again.findings, s.findings);
}

/// A Phaser game URL as a source fills Economy and UI from its JSON (doc 15, I6).
#[test]
fn web_game_url_fills_economy_and_ui() {
    let Ok(py) = which::which("python3") else {
        return;
    };
    let (server, port) = serve_web_fixture(&py);
    let (_tmp, project) = project();
    let added = sources::add_url(&project, &format!("http://127.0.0.1:{port}/index.html")).unwrap();
    let s = sources::scan(&project, &added.id);
    drop(server);
    let s = s.unwrap();
    assert!(
        s.engine.as_deref().unwrap_or("").contains("Phaser"),
        "{:?} {:?}",
        s.engine,
        s.steps
    );
    let groups: Vec<&str> = s.findings.iter().map(|f| f.group.as_str()).collect();
    assert!(groups.contains(&"Economy data"), "{groups:?} {:?}", s.steps);
    assert!(groups.contains(&"UI"), "{groups:?}");
    assert!(s.digests.iter().any(|d| d.areas.iter().any(|a| a == "ui")));
}

/// Feel from a reference (doc 15, I5): a measured clip becomes `feel/reference.json` and our feel
/// file with the same timing;
#[test]
fn feel_reference_from_measured_clips() {
    let (tmp, project) = project();
    let s = scan_zip(&project, tmp.path(), "cocos", "frost.apk");
    let dir = sources::reference_dir(&project).join(&s.id);
    std::fs::write(
        dir.join("feel-map.json"),
        json!({ "moments": [ { "ref": "popup_open", "id": "popup.open", "ours": "popup.open" } ],
                "bar": { "camera": "punch, never shake" } })
        .to_string(),
    )
    .unwrap();
    let (written, problems) = mosim_intake::feelref::apply(&project, false);
    assert!(problems.is_empty(), "{problems:?}");
    assert_eq!(written.len(), 2, "{written:?}");
    // A mapping to a clip nobody measured is a problem the lock session is told about.
    std::fs::write(
        dir.join("feel-map.json"),
        json!({ "moments": [ { "ref": "nope", "id": "x" } ] }).to_string(),
    )
    .unwrap();
    assert_eq!(mosim_intake::feelref::apply(&project, false).1.len(), 1);
}

/// A PDF with no pdftotext here: the step names the tool, Start lists it with the source
/// waiting for it and what Install would run; nothing is installed by the scan.
#[test]
fn a_missing_tool_is_offered_not_installed() {
    if mosim_intake::tools::locate("pdftotext").is_some() {
        return;
    }
    let (tmp, project) = project();
    let pdf = tmp.path().join("pitch.pdf");
    std::fs::write(&pdf, b"%PDF-1.4\n%%EOF\n").unwrap();
    let added = sources::add_path(&project, &pdf).unwrap();
    let s = sources::scan(&project, &added.id).unwrap();
    assert_eq!(s.steps[0].status, StepStatus::Skipped);
    assert_eq!(s.steps[0].needs, ["pdftotext"]);
    assert_eq!(s.findings[0].group, "Not read");

    let state = mosim_intake::state(&project);
    let tool = state.tools.iter().find(|t| t.id == "pdftotext").unwrap();
    assert_eq!(tool.sources, std::slice::from_ref(&s.id));
    assert_eq!(tool.source_names, ["pitch.pdf"]);
    assert!(tool.command.contains("poppler"), "{}", tool.command);
    assert!(tool.size_mb > 0 && !tool.installing && tool.error.is_none());
    assert_eq!(tool.auto, mosim_intake::tools::find_bin("brew").is_some());
    assert!(mosim_intake::tools::locate("pdftotext").is_none());
    assert_eq!(
        mosim_intake::tools::waiting_for(&state.sources, "pdftotext"),
        [s.id]
    );
}

#[test]
fn dropped_game_folder_scans_like_an_unpacked_app() {
    let (tmp, project) = project();
    let dir = tmp.path().join("Frost Build");
    copy_tree(&fixtures().join("cocos"), &dir);
    let added = sources::add_dropped(&project, &dir).unwrap();
    assert_eq!(added.kind, SourceKind::Folder);
    let s = sources::scan(&project, &added.id).unwrap();
    let unpack = s.steps.iter().find(|st| st.name == "unpack").unwrap();
    assert_eq!(unpack.status, StepStatus::Ok);
    assert!(
        unpack
            .detail
            .as_deref()
            .unwrap_or("")
            .starts_with("a folder")
    );
    assert!(
        s.engine.as_deref().unwrap_or("").contains("Cocos"),
        "{:?}",
        s.engine
    );
}

fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap().flatten() {
        let dest = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_tree(&e.path(), &dest);
        } else {
            std::fs::copy(e.path(), dest).unwrap();
        }
    }
}
