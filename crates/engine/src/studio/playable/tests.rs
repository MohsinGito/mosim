use super::*;

fn project() -> (tempfile::TempDir, Project) {
    let dir = tempfile::tempdir().unwrap();
    let project =
        mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default()).unwrap();
    (dir, project)
}

#[test]
fn creates_saves_and_refuses_bad_documents() {
    let (_d, project) = project();
    let s = create(&project, Some("Coin run")).unwrap();
    assert_eq!(s.id, "coin-run");
    assert!(!s.made && s.preview.is_none());
    assert_eq!(s.doc.steps.len(), 3);
    // The folder is a Studio project of its kind; its code isn't listed as media.
    let studio = crate::studio::list(&project);
    let p = studio.iter().find(|p| p.id == "coin-run").unwrap();
    assert_eq!(p.kind, KIND);
    let src = project.root().join(".mosim/studio/coin-run/src");
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(src.join("hero.png"), b"\x89PNG").unwrap();
    let p = crate::studio::list(&project)
        .into_iter()
        .find(|p| p.id == "coin-run")
        .unwrap();
    assert_eq!(p.media.len(), 0);

    let mut doc = s.doc.clone();
    doc.name = "Coin run 2".into();
    let saved = save(&project, "coin-run", &doc).unwrap();
    assert_eq!(saved.doc.name, "Coin run 2");
    doc.networks.push("nowhere".into());
    assert!(save(&project, "coin-run", &doc).is_err());
    doc.networks.pop();
    doc.steps[0].next = Some("missing".into());
    assert!(save(&project, "coin-run", &doc).is_err());
    assert!(open(&project, "../x").is_err());
    assert_eq!(create(&project, Some("Coin run")).unwrap().id, "coin-run-2");
    delete(&project, "coin-run-2").unwrap();
    assert!(open(&project, "coin-run-2").is_err());
}

#[test]
fn packs_one_file_per_network_with_everything_inside() {
    let (_d, project) = project();
    create(&project, Some("Tap")).unwrap();
    let src = project.root().join(".mosim/studio/tap/src");
    std::fs::create_dir_all(src.join("art")).unwrap();
    std::fs::write(
        src.join("index.html"),
        r#"<!DOCTYPE html><html><head><link rel="stylesheet" href="style.css"></head>
<body><img src="art/hero.png"><script src="game.js"></script></body></html>"#,
    )
    .unwrap();
    std::fs::write(
        src.join("style.css"),
        "body{background:url('art/hero.png')}",
    )
    .unwrap();
    std::fs::write(
        src.join("game.js"),
        "var s='</script>';mosimPlayable.install();",
    )
    .unwrap();
    std::fs::write(
        src.join("art/hero.png"),
        [0x89, b'P', b'N', b'G', 0, 1, 2, 3],
    )
    .unwrap();

    let mut s = open(&project, "tap").unwrap();
    assert!(s.made && s.stale);
    s.doc.networks = vec!["meta".into(), "google".into(), "tiktok".into()];
    s.doc.store.ios = Some("https://apps.apple.com/app/id1".into());
    save(&project, "tap", &s.doc).unwrap();
    let out = pack(&project, "tap", None).unwrap();
    assert!(out.notes.is_empty(), "{:?}", out.notes);
    assert!(!out.state.stale);
    let preview =
        std::fs::read_to_string(project.root().join(out.state.preview.as_deref().unwrap()))
            .unwrap();
    assert!(preview.contains("\"network\":\"preview\""));
    assert!(
        preview.contains("<\\/script>"),
        "a closing tag in the code is escaped"
    );
    assert!(!preview.contains("src=\"game.js\"") && !preview.contains("href=\"style.css\""));
    assert!(preview.contains("data:image/png;base64,"));

    let files = &out.state.files;
    assert_eq!(
        files.iter().map(|f| f.network.as_str()).collect::<Vec<_>>(),
        ["meta", "google", "tiktok"]
    );
    let meta = &files[0];
    assert!(meta.path.ends_with("tap-meta.html"));
    let html = std::fs::read_to_string(project.root().join(&meta.path)).unwrap();
    assert!(html.contains("FbPlayableAd.onCTAClick()"));
    assert_eq!(meta.bytes, html.len() as u64);
    assert!(meta.parts.pictures > 0 && meta.parts.code > 0);
    assert!(meta.checks.iter().all(|c| c.ok), "{:?}", meta.checks);
    // Zips hold the page and the network's own files.
    let tiktok = &files[2];
    assert_eq!(tiktok.files, 2);
    let z = std::fs::File::open(project.root().join(&tiktok.path)).unwrap();
    let mut z = zip::ZipArchive::new(z).unwrap();
    let mut config = String::new();
    std::io::Read::read_to_string(&mut z.by_name("config.json").unwrap(), &mut config).unwrap();
    assert_eq!(config, r#"{"playable_orientation":1}"#);
    // The page is Google's: its tag and orientation are in the head.
    let mut index = String::new();
    let g = std::fs::File::open(project.root().join(&files[1].path)).unwrap();
    std::io::Read::read_to_string(
        &mut zip::ZipArchive::new(g)
            .unwrap()
            .by_name("index.html")
            .unwrap(),
        &mut index,
    )
    .unwrap();
    assert!(index.contains(r#"<meta name="ad.orientation" content="portrait">"#));

    // Dropping a network drops its file.
    s.doc.networks = vec!["meta".into()];
    save(&project, "tap", &s.doc).unwrap();
    let out = pack(&project, "tap", None).unwrap();
    assert_eq!(out.state.files.len(), 1);
    assert!(!project.root().join(&files[2].path).exists());
}

#[test]
fn notes_what_loads_from_the_internet_and_fails_the_check() {
    let (_d, project) = project();
    create(&project, Some("Net")).unwrap();
    let src = project.root().join(".mosim/studio/net/src");
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(
        src.join("index.html"),
        r#"<html><head></head><body><script src="https://cdn.example.com/phaser.js"></script></body></html>"#,
    )
    .unwrap();
    let out = pack(&project, "net", Some(&["applovin".to_owned()])).unwrap();
    assert_eq!(out.notes.len(), 1);
    let f = &out.state.files[0];
    assert!(
        f.checks
            .iter()
            .any(|c| !c.ok && c.label.contains("internet"))
    );
}
