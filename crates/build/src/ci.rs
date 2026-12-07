//! CI (doc 16, Remote and CI builds): the same builds and pipelines headless in the user's own
//! runners. [`workflow`] writes a GitHub Actions workflow from the targets (0 tokens): one job
//! per target on the runner its platform needs, `mosim build run`, the artifact kept, and a
//! manual Publish job per pipeline whose accounts come from repository secrets
//! (`MOSIM_SECRET_ACCOUNT_*`). The CI agent job adapts it to the game.

use std::fmt::Write as _;

use mosim_project::Project;

use crate::target::{PlatformId, Target};

/// Where the workflow goes.
pub const PATH: &str = ".github/workflows/mosim.yml";

/// Where Mosim's CLI comes from in CI.
const INSTALL: &str = "cargo install --locked --git https://github.com/mosim/mosim mosim-cli";

fn runner(platform: PlatformId) -> &'static str {
    match platform {
        PlatformId::Ios | PlatformId::Macos => "macos-latest",
        PlatformId::Windows => "windows-latest",
        _ => "ubuntu-latest",
    }
}

/// The setup a target's engine and platform need on a fresh runner.
fn setup(project: &Project, t: &Target) -> Vec<String> {
    let mut out = vec![
        "      - uses: actions/setup-node@v4\n        with:\n          node-version: 22".into(),
    ];
    if project.root().join("bun.lock").is_file() || project.root().join("bun.lockb").is_file() {
        out.push("      - uses: oven-sh/setup-bun@v2".into());
    }
    if t.platform == PlatformId::Android {
        out.push(
            "      - uses: actions/setup-java@v4\n        with:\n          distribution: temurin\n          java-version: 21"
                .into(),
        );
        out.push("      - uses: android-actions/setup-android@v3".into());
    }
    out
}

/// The accounts a target's pipeline needs, as the secrets CI passes in.
fn secrets(project: &Project, target: &str) -> Vec<String> {
    let Ok(Some(p)) = crate::publish::load(project, target) else {
        return Vec::new();
    };
    crate::publish::accounts::needed(&p)
        .into_iter()
        .map(|k| crate::secrets::env_name(&crate::publish::accounts::secret_name(&k)))
        .collect()
}

/// The workflow for every target (0 tokens).
#[must_use]
pub fn workflow(project: &Project) -> String {
    let targets = crate::target::list(project);
    let mut y = String::new();
    let _ = writeln!(
        y,
        "# Written by Mosim from .mosim/build/targets (doc 16). Edit freely: Mosim"
    );
    let _ = writeln!(y, "# only rewrites it when you ask (Build › CI).");
    let _ = writeln!(y, "name: Mosim builds\n");
    y.push_str("on:\n  push:\n    tags: [\"v*\"]\n  workflow_dispatch:\n    inputs:\n      publish:\n        description: \"Publish after building (runs each target's pipeline)\"\n        type: boolean\n        default: false\n\n");
    y.push_str("jobs:\n");
    if targets.is_empty() {
        y.push_str("  # No targets yet: add one in Build.\n  none:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo \"no targets\"\n");
        return y;
    }
    for t in &targets {
        let job = t.id.replace('.', "-");
        let _ = writeln!(y, "  {job}:");
        let _ = writeln!(
            y,
            "    name: {} ({})",
            t.id,
            crate::platform::info(t.platform).label
        );
        let _ = writeln!(y, "    runs-on: {}", runner(t.platform));
        y.push_str("    steps:\n      - uses: actions/checkout@v4\n");
        for s in setup(project, t) {
            y.push_str(&s);
            y.push('\n');
        }
        let _ = writeln!(y, "      - name: Install Mosim\n        run: {INSTALL}");
        let _ = writeln!(
            y,
            "      - name: Build\n        run: mosim build run {} --profile release",
            t.id
        );
        let _ = writeln!(
            y,
            "      - uses: actions/upload-artifact@v4\n        with:\n          name: {job}\n          path: .mosim/local/build/{}/\n          if-no-files-found: error",
            t.id
        );
        let needs = secrets(project, &t.id);
        if crate::publish::path(project, &t.id).is_file() {
            y.push_str("      - name: Publish\n        if: ${{ inputs.publish }}\n");
            if !needs.is_empty() {
                y.push_str("        env:\n");
                for n in &needs {
                    let _ = writeln!(y, "          {n}: ${{{{ secrets.{n} }}}}");
                }
            }
            let _ = writeln!(y, "        run: mosim publish apply {} --yes --by ci", t.id);
        }
        y.push('\n');
    }
    y
}

/// Notes on a CI workflow the agent wrote: it is not YAML, or a secret's value is in the file.
/// Nothing for a workflow that does not exist.
#[must_use]
pub fn problems(project: &Project) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(project.root().join(PATH)) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Err(e) = serde_norway::from_str::<serde_norway::Value>(&text) {
        out.push(format!("{PATH} isn't valid YAML: {e}"));
    }
    for line in text.lines() {
        let l = line.to_ascii_lowercase();
        if (l.contains("password:") || l.contains("api_key:") || l.contains("token:"))
            && !l.contains("${{")
        {
            out.push(format!(
                "{PATH}: a secret's value is written in the file ({}): use ${{{{ secrets.NAME }}}}",
                line.trim()
            ));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_job_per_target_with_publish_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let project =
            mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default())
                .unwrap();
        assert_eq!(problems(&project), Vec::<String>::new());
        let t = crate::target::create(&project, PlatformId::Android, None, Some("google-play"))
            .unwrap();
        crate::publish::save(&project, &crate::publish::starter(&t)).unwrap();
        crate::target::create(&project, PlatformId::Ios, None, None).unwrap();
        let y = workflow(&project);
        assert!(
            y.contains("mosim build run android-google-play --profile release"),
            "{y}"
        );
        assert!(y.contains("runs-on: macos-latest"));
        assert!(
            y.contains(
                "MOSIM_SECRET_ACCOUNT_GOOGLE_PLAY: ${{ secrets.MOSIM_SECRET_ACCOUNT_GOOGLE_PLAY }}"
            ),
            "{y}"
        );
        assert!(y.contains("mosim publish apply android-google-play --yes --by ci"));
        assert!(
            serde_norway::from_str::<serde_norway::Value>(&y).is_ok(),
            "{y}"
        );
        std::fs::create_dir_all(dir.path().join(".github/workflows")).unwrap();
        std::fs::write(dir.path().join(PATH), &y).unwrap();
        assert!(problems(&project).is_empty(), "{:?}", problems(&project));
    }
}
