//! Fetch with recorded HTTP and fake tools: no network, no real store.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use super::resolve::Recorded;
use super::*;

const APPMAGIC: &str = "https://appmagic.rocks/iphone/clash-of-critters/6741567125";

/// The App Store lookup, the developer's site (which links Play) and Play's page.
fn recorded() -> Recorded {
    Recorded::default()
        .with(
            "https://itunes.apple.com/lookup?id=6741567125",
            r#"{"resultCount":1,"results":[{"trackId":6741567125,"trackName":"Clash of Critters: Arena","bundleId":"com.example.critters.ios","artistName":"Example Games Ltd","sellerUrl":"https://critters.example.com/"}]}"#,
        )
        .with(
            "https://critters.example.com/",
            r#"<a href="https://play.google.com/store/apps/details?id=com.example.critters&amp;hl=en">Get it on Google Play</a>"#,
        )
        .with(
            "https://play.google.com/store/apps/details?id=com.example.critters&hl=en&gl=us",
            r#"<meta property="og:title" content="Clash of Critters - Apps on Google Play"><div><a href="/store/apps/dev?id=123"><span>Example Games</span></a></div>"#,
        )
}

// ---------------------------------------------------------------------------------------------
// The order, with fake tools

#[cfg(unix)]
fn script(path: &Path, body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt as _;
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path.to_owned()
}

struct Fakes(BTreeMap<String, PathBuf>);

struct OneAccount(Option<Account>);

impl Accounts for OneAccount {
    fn get(&self, kind: AccountKind) -> Option<Account> {
        (kind == AccountKind::Google)
            .then(|| self.0.clone())
            .flatten()
    }
}

#[cfg(unix)]
#[test]
#[allow(clippy::too_many_lines)]
fn the_order_falls_back_until_a_way_works() {
    let tmp = tempfile::tempdir().unwrap();
    let project = mosim_project::init::init(
        &tmp.path().join("game"),
        mosim_project::init::InitOptions::default(),
    )
    .unwrap();
    let bin = tmp.path().join("bin");
    // APKPure has no file; goopdl writes a base, a split and an OBB and says where its token is.
    let mut fakes = BTreeMap::new();
    fakes.insert(
        "apkeep".to_owned(),
        script(
            &bin.join("apkeep"),
            "echo 'Could not get download URL for app' >&2; exit 1",
        ),
    );
    fakes.insert(
        "goopdl".to_owned(),
        script(
            &bin.join("goopdl"),
            r#"[ "$1" = info ] && exit 0
out=""; while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done
[ -n "$GOOPDL_AAS_TOKEN" ] && { echo "used account" >&2; }
printf 'PK\003\004base' > "$out/com.example.critters-10402.apk"
printf 'PK\003\004split' > "$out/com.example.critters-10402-config.arm64_v8a.apk"
printf 'obb' > "$out/main.10402.com.example.critters.obb"
echo "$GOOPDL_CONFIG_DIR" > "$out/../config-dir.txt""#,
        ),
    );
    let fakes = Fakes(fakes);
    let locate = move |id: &str| fakes.0.get(id).cloned();
    let http = recorded();
    let home = tmp.path().join("home");
    let cx = Ctx {
        locate: &locate,
        accounts: &NoAccounts,
        http: &http,
        home: home.clone(),
        timeout: Duration::from_secs(30),
    };

    let report = fetch(&project, APPMAGIC, &Request::default(), &cx).unwrap();
    let try_of = |p: Platform, way: &str| {
        report
            .tries
            .iter()
            .find(|t| t.platform == p && t.way == way)
            .unwrap_or_else(|| panic!("no {way} line: {:#?}", report.tries))
            .clone()
    };
    assert_eq!(
        try_of(Platform::Android, "apkpure").outcome,
        Outcome::Failed
    );
    let ok = try_of(Platform::Android, "play-anon");
    assert_eq!(ok.outcome, Outcome::Ok, "{ok:?}");
    assert!(ok.detail.contains("v10402"), "{}", ok.detail);
    assert!(
        ok.detail.contains("base + 1 split + 1 obb"),
        "{}",
        ok.detail
    );
    // The first success wins: later Android ways aren't tried.
    assert!(!report.tries.iter().any(|t| t.way == "play-account"));
    // iOS needs ipatool here, then an Apple ID.
    assert_eq!(try_of(Platform::Ios, "appstore").outcome, Outcome::Needs);
    assert_eq!(report.needs, vec!["ipatool".to_owned()]);
    assert_eq!(try_of(Platform::Ios, "upload").outcome, Outcome::Ask);

    // The copy is its own app source, linked from the link, its parts in one .xapk.
    let made = ok.source.clone().unwrap();
    assert!(made.starts_with("clash-of-critters-android"), "{made}");
    assert_eq!(report.made, vec![made.clone()]);
    let app_source = sources::load(&project, &made).unwrap();
    assert_eq!(app_source.kind, SourceKind::App);
    assert!(app_source.files[0].ends_with("com.example.critters.xapk"));
    let link = sources::load(&project, &report.source).unwrap();
    assert!(link.made.contains(&made));
    assert_eq!(link.name, "Clash of Critters: Arena");
    let step = link
        .steps
        .iter()
        .find(|s| s.name == "download app")
        .unwrap();
    assert_eq!(step.status, StepStatus::Ok);
    assert_eq!(step.needs, vec!["ipatool".to_owned()]);
    // The fetch folder is gone; goopdl used Mosim's own cache folder.
    let link_dir = sources::reference_dir(&project).join(&link.id);
    assert!(!link_dir.join("in/fetch/play-anon").exists());
    let config_dir = std::fs::read_to_string(link_dir.join("in/fetch/config-dir.txt")).unwrap();
    assert!(
        config_dir.trim().ends_with("fetch/goopdl/anon"),
        "{config_dir}"
    );

    // Health: play-anon worked; apkpure's miss is about the app, not the way.
    let health = Health::load(&home);
    assert!(health.get("play-anon").ok.is_some());
    assert!(health.broken_since("apkpure").is_none());

    // Again: Android is already here; only iOS is tried.
    let again = fetch(&project, &report.source, &Request::default(), &cx).unwrap();
    let have = again
        .tries
        .iter()
        .find(|t| t.platform == Platform::Android)
        .unwrap();
    assert_eq!(have.outcome, Outcome::Skipped);
    assert!(have.detail.contains(&made));
    assert_eq!(again.made, Vec::<String>::new());
}

#[cfg(unix)]
#[test]
fn a_broken_way_is_skipped_and_accounts_stay_secret() {
    let tmp = tempfile::tempdir().unwrap();
    let project = mosim_project::init::init(
        &tmp.path().join("game"),
        mosim_project::init::InitOptions::default(),
    )
    .unwrap();
    let bin = tmp.path().join("bin");
    let mut fakes = BTreeMap::new();
    fakes.insert(
        "apkeep".to_owned(),
        script(
            &bin.join("apkeep"),
            "echo 'connection timed out' >&2; exit 1",
        ),
    );
    // Anonymous: the dispenser is down (3). With the account: it echoes the token in an error.
    fakes.insert(
        "goopdl".to_owned(),
        script(
            &bin.join("goopdl"),
            r#"[ -z "$GOOPDL_AAS_TOKEN" ] && { echo "dispenser down" >&2; exit 3; }
echo "token $GOOPDL_AAS_TOKEN rejected" >&2; exit 3"#,
        ),
    );
    let fakes = Fakes(fakes);
    let locate = move |id: &str| fakes.0.get(id).cloned();
    let http = Recorded::default();
    let accounts = OneAccount(Some(Account {
        email: "me@example.com".to_owned(),
        secret: Some("aas_et/very-secret-token".to_owned()),
    }));
    let cx = Ctx {
        locate: &locate,
        accounts: &accounts,
        http: &http,
        home: tmp.path().join("home"),
        timeout: Duration::from_secs(30),
    };
    let url = "https://play.google.com/store/apps/details?id=com.a.game";
    let report = fetch(&project, url, &Request::default(), &cx).unwrap();
    let outcome = |r: &FetchReport, way: &str| {
        r.tries
            .iter()
            .find(|t| t.way == way)
            .map(|t| (t.outcome, t.detail.clone()))
            .unwrap()
    };
    assert_eq!(outcome(&report, "apkpure").0, Outcome::Failed);
    assert_eq!(outcome(&report, "play-anon").0, Outcome::Failed);
    let (o, detail) = outcome(&report, "play-account");
    assert_eq!(o, Outcome::Ask);
    assert!(!detail.contains("very-secret"), "{detail}");
    let saved = std::fs::read_to_string(
        sources::reference_dir(&project)
            .join(&report.source)
            .join("source.json"),
    )
    .unwrap();
    assert!(!saved.contains("very-secret"));

    // Within the hour the broken ways are skipped, unless asked for by name.
    let report = fetch(&project, url, &Request::default(), &cx).unwrap();
    assert_eq!(outcome(&report, "apkpure").0, Outcome::Skipped);
    assert_eq!(outcome(&report, "play-anon").0, Outcome::Skipped);
    let via = Request {
        via: Some("play-anon".to_owned()),
        ..Request::default()
    };
    let report = fetch(&project, url, &via, &cx).unwrap();
    assert_eq!(report.tries.len(), 1);
    assert_eq!(outcome(&report, "play-anon").0, Outcome::Failed);

    // `--ways` shows each way's tools, need and health.
    let ways = ways(&cx);
    let anon = ways.iter().find(|w| w.id == "play-anon").unwrap();
    assert!(anon.health.broken());
    let store = ways.iter().find(|w| w.id == "appstore").unwrap();
    assert_eq!(
        store.ask.as_deref(),
        Some("Apple ID not set (Settings › Accounts)")
    );
    assert!(!store.tools[0].installed);
}
