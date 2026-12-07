//! Agent CLI updates (Settings · Tools): versions from `--version` and the update commands.

use std::path::Path;

use mosim_engine::sessions::harness::{self, VersionSource, default_update, is_newer};

#[test]
fn compares_versions() {
    assert!(is_newer("2.0.15", "2.0.14"));
    assert!(is_newer("2.1.0", "2.0.99"));
    assert!(is_newer("10.0.0", "9.9.9"));
    assert!(!is_newer("2.0.14", "2.0.14"));
    assert!(!is_newer("2.0.13", "2.0.14"));
}

fn argv(words: &[&str]) -> Vec<String> {
    words.iter().map(|w| (*w).to_owned()).collect()
}

#[test]
fn update_plans() {
    let npm = default_update(Path::new("/usr/local/bin/codex"), "@openai/codex").unwrap();
    assert_eq!(
        npm.command,
        argv(&["npm", "install", "-g", "@openai/codex@latest"])
    );
    assert_eq!(npm.source, VersionSource::Npm("@openai/codex".into()));

    let formula = Path::new("/opt/homebrew/Cellar/codex/0.46.0/bin/codex");
    let brew = default_update(formula, "@openai/codex").unwrap();
    assert_eq!(brew.command, argv(&["brew", "upgrade", "codex"]));
    assert_eq!(brew.source, VersionSource::BrewFormula("codex".into()));

    let app = Path::new("/Applications/Codex.app/Contents/Resources/codex");
    assert_eq!(default_update(app, "@openai/codex"), None);

    let claude = harness::get("claude-code").expect("claude harness");
    let native = claude
        .update_plan(Path::new("/Users/me/.local/bin/claude"))
        .unwrap();
    assert_eq!(
        native.command,
        argv(&["/Users/me/.local/bin/claude", "update"])
    );
    assert_eq!(
        native.source,
        VersionSource::Npm("@anthropic-ai/claude-code".into())
    );
}
