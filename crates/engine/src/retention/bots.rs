//! Bot runs (doc 22, R4): scripted bots play the real build on the headless runner, one per player
//! type and seed, through the game's scenarios and drivers (`runtime/src/core/bot.ts`). They only
//! measure: attempts and passes per level, minutes per attempt, dead ends, attempts that never end,
//! time to each step and to the first reward. A run is cached by build hash + type + seed in
//! `.mosim/local/retention/bots/<build>/<type>-<seed>.json`; only the current build's runs feed the
//! model. Cost is CPU time, shown before a run.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use mosim_project::{Project, fsutil};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::{load_files, local_dir};
use crate::error::{Error, Result};
use crate::show::capture::{self, Page};
use crate::util::now_ms;

/// Seeds per player type unless asked otherwise.
pub const DEFAULT_SEEDS: u32 = 2;
/// Attempts per level in a run.
pub const ATTEMPTS: u32 = 3;
/// Pages played at once.
const CONCURRENCY: usize = 3;
/// The bot's limits (mirrors `BOT_DEFAULTS` in `core/bot.ts`).
const ATTEMPT_MS: u64 = 180_000;
/// `ATTEMPT_MS` in seconds, for estimates.
const ATTEMPT_S: f64 = 180.0;
const WAIT_MS: u64 = 10_000;
const DEAD_END_MS: u64 = 15_000;
/// Source files looked at for the build hash (a huge tree stops there).
const MAX_FILES: usize = 20_000;

/// One level as one run played it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct BotLevelRun {
    pub attempts: u32,
    pub passes: u32,
    pub fails: u32,
    pub dead_ends: u32,
    pub timeouts: u32,
    pub attempt_ms: f64,
    pub timed: u32,
    pub reached: bool,
    pub driver: bool,
    pub scenario: bool,
}

/// One bot run: a player type and a seed on one build.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct BotRun {
    pub r#type: String,
    pub seed: u32,
    pub levels: BTreeMap<String, BotLevelRun>,
    /// Ms from the start of the run to each step.
    pub steps: BTreeMap<String, f64>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_reward_ms: Option<f64>,
    pub errors: Vec<String>,
    pub ms: f64,
    pub build: String,
    pub ran_at: f64,
}

/// A bot run in progress.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BotProgress {
    pub done: u32,
    pub total: u32,
    pub started: f64,
    /// The last problem, if a batch failed (the dev server stopped…).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Bot runs as the tab and the model see them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BotState {
    /// Hash of the game's source and content now.
    pub build: String,
    /// Runs on the current build.
    pub runs: Vec<BotRun>,
    /// Runs on older builds (not used: run again).
    pub older: u32,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub running: Option<BotProgress>,
    /// The last run's problem, when it ended with one.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// What a bot run would do, before it starts.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BotPlan {
    /// Runs to play (type and seed), not counting cached ones.
    pub todo: u32,
    /// Runs already done on this build.
    pub cached: u32,
    pub types: Vec<String>,
    pub levels: u32,
    /// Rough wall time in seconds (levels × attempts × minutes; a type's seeds play at once).
    pub estimate_s: u32,
    /// Why it can't run (no levels, no player types, no dev server…).
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing: Option<String>,
    pub started: bool,
}

fn bots_dir(project: &Project) -> PathBuf {
    local_dir(project).join("bots")
}

fn progress_path(project: &Project) -> PathBuf {
    bots_dir(project).join("running.json")
}

fn stop_path(project: &Project) -> PathBuf {
    bots_dir(project).join("stop")
}

fn error_path(project: &Project) -> PathBuf {
    bots_dir(project).join("error.json")
}

const SKIP_DIRS: [&str; 7] = [
    "node_modules",
    "dist",
    "build",
    "target",
    "out",
    "coverage",
    "public",
];
const SOURCE_EXT: [&str; 12] = [
    "ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "html", "css", "glsl", "wgsl", "csv",
];

/// A hash of the game's code and content (paths, sizes and modification times): what a bot run
/// is cached by. Cheap enough to compute on every topic publish.
#[must_use]
pub fn source_hash(project: &Project) -> String {
    let root = project.root();
    let mut entries: Vec<(String, u64, u128)> = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in rd.flatten() {
            if entries.len() >= MAX_FILES {
                break;
            }
            let path = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                // Of `.mosim/` only the content the game bundles counts, and not the retention
                // files (the game only reads their ids); other dot folders aren't the game.
                let in_meta = dir == project.meta_dir();
                let keep = if in_meta {
                    path == project.content_dir()
                } else if dir == project.content_dir() {
                    name != "retention"
                } else {
                    !SKIP_DIRS.contains(&name.as_str())
                        && (!name.starts_with('.') || name == ".mosim")
                };
                if keep {
                    stack.push(path);
                }
                continue;
            }
            // Of the files in `.mosim/` itself only project.json reaches the game (its design).
            if dir == project.meta_dir() && name != "project.json" {
                continue;
            }
            let ext = path.extension().and_then(|x| x.to_str()).unwrap_or("");
            if !SOURCE_EXT.contains(&ext) {
                continue;
            }
            let Ok(meta) = e.metadata() else { continue };
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .into_owned();
            entries.push((rel, meta.len(), mtime));
        }
    }
    entries.sort();
    let mut text = String::new();
    for (rel, len, mtime) in &entries {
        let _ = writeln!(text, "{rel}\u{0}{len}\u{0}{mtime}");
    }
    format!("{:016x}", crate::run::adapter::fnv(text.as_bytes()))
}

fn read_runs(dir: &Path) -> Vec<BotRun> {
    let mut paths: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|rd| rd.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    paths.sort();
    paths
        .iter()
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .filter_map(|p| fsutil::read_json(p).ok())
        .collect()
}

/// Bot runs on the current build, and whether a run is going.
#[must_use]
pub fn state(project: &Project) -> BotState {
    let build = source_hash(project);
    let dir = bots_dir(project);
    let runs = read_runs(&dir.join(&build));
    let older = std::fs::read_dir(&dir).map_or(0, |rd| {
        rd.flatten()
            .filter(|e| e.path().is_dir() && e.file_name().to_string_lossy() != build)
            .map(|e| read_runs(&e.path()).len())
            .sum::<usize>()
    });
    // A run older than a day is a crashed one.
    #[allow(clippy::cast_precision_loss)]
    let now = now_ms() as f64;
    let running = fsutil::read_json::<BotProgress>(&progress_path(project))
        .ok()
        .filter(|p| now - p.started < 86_400_000.0);
    BotState {
        build,
        runs,
        older: u32::try_from(older).unwrap_or(u32::MAX),
        running,
        error: fsutil::read_json(&error_path(project)).ok(),
    }
}

/// The player types bots play as: the default set's, else every type.
fn bot_types(project: &Project) -> Vec<Value> {
    let files = load_files(project);
    let mix: Option<Vec<String>> = files
        .sets
        .first()
        .and_then(|s| s.get("mix"))
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .filter(|(_, v)| v.as_f64().is_some_and(|x| x > 0.0))
                .map(|(k, _)| k.clone())
                .collect()
        });
    files
        .players
        .into_iter()
        .filter(|p| {
            let id = p.get("id").and_then(Value::as_str).unwrap_or("");
            mix.as_ref().is_none_or(|m| m.iter().any(|x| x == id))
        })
        .collect()
}

fn level_ids(project: &Project) -> Vec<(String, f64)> {
    load_files(project)
        .levels
        .iter()
        .filter_map(|l| {
            let id = l.get("id")?.as_str()?.to_owned();
            let minutes = l.get("minutes").and_then(Value::as_f64).unwrap_or(2.0);
            Some((id, minutes))
        })
        .collect()
}

fn type_id(t: &Value) -> String {
    t.get("id")
        .and_then(Value::as_str)
        .unwrap_or("player")
        .to_owned()
}

fn run_path(project: &Project, build: &str, ty: &str, seed: u32) -> PathBuf {
    bots_dir(project)
        .join(build)
        .join(format!("{}-{seed}.json", crate::util::slug(ty)))
}

/// What a run of `seeds` seeds per type would play; `missing` says why it can't.
#[must_use]
pub fn plan(project: &Project, seeds: u32) -> BotPlan {
    let types = bot_types(project);
    let levels = level_ids(project);
    let build = source_hash(project);
    let mut out = BotPlan {
        types: types.iter().map(type_id).collect(),
        levels: u32::try_from(levels.len()).unwrap_or(u32::MAX),
        ..BotPlan::default()
    };
    if levels.is_empty() {
        out.missing = Some("No levels yet: list them in levels.json".into());
        return out;
    }
    if types.is_empty() {
        out.missing = Some("No player types yet: bots play as player types".into());
        return out;
    }
    for t in &types {
        for seed in 1..=seeds.max(1) {
            if run_path(project, &build, &type_id(t), seed).is_file() {
                out.cached += 1;
            } else {
                out.todo += 1;
            }
        }
    }
    // Each attempt takes about the level's minutes (capped by the bot's limit), plus loading.
    let per_run: f64 = levels
        .iter()
        .map(|(_, m)| f64::from(ATTEMPTS) * (m * 60.0).min(ATTEMPT_S))
        .sum::<f64>()
        + 10.0;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    {
        // Seeds of one type play at once; types one after another.
        let per_type = seeds
            .max(1)
            .div_ceil(u32::try_from(CONCURRENCY).unwrap_or(1));
        let waves = u32::try_from(types.len())
            .unwrap_or(u32::MAX)
            .saturating_mul(per_type);
        let waves = f64::from(waves.min(out.todo));
        out.estimate_s = (per_run * waves).ceil() as u32;
    }
    if out.todo > 0 && !capture::dev_server_up(project) {
        out.missing =
            Some("the game's dev server isn't running: start it (Play does), then run bots".into());
    }
    out
}

/// One page: the game with `?mosim=game&mosimBot=1`, the bot started with this type's numbers.
fn page(base: &str, t: &Value, seed: u32, levels: &[(String, f64)]) -> Page {
    let num = |k: &str, d: f64| t.get(k).and_then(Value::as_f64).unwrap_or(d);
    let plan = serde_json::json!({
        "levels": levels.iter().map(|(id, _)| id).collect::<Vec<_>>(),
        "mistakes": num("mistakes", 0.1),
        "reactionMs": num("reactionMs", 300.0),
        "seed": seed,
        "attempts": ATTEMPTS,
        "deadEndMs": DEAD_END_MS,
        "attemptMs": ATTEMPT_MS,
        "waitMs": WAIT_MS,
    });
    let n = levels.len() as u64;
    Page {
        url: capture::game_url(base, "mosim=game&mosimBot=1"),
        width: 720.0,
        height: 1280.0,
        ready: Some("typeof globalThis.__mosimBot === 'object'".into()),
        ready_ms: 20_000,
        start: Some(format!("globalThis.__mosimBot.start({plan})")),
        poll: Some("globalThis.__mosimBot.result()".into()),
        timeout_ms: n * u64::from(ATTEMPTS) * (ATTEMPT_MS + WAIT_MS) + n * WAIT_MS + 60_000,
        ..Page::default()
    }
}

/// Asks a run in progress to stop after its current batch.
pub fn stop(project: &Project) -> Result<()> {
    fsutil::write_json(&stop_path(project), &true)?;
    Ok(())
}

/// Plays every run the plan has to do, one type at a time (its seeds at once), saving each run.
/// `progress` is called after each batch (publish the topic there). Blocking; minutes long.
pub fn run(project: &Project, seeds: u32, progress: &dyn Fn()) -> Result<u32> {
    let plan = plan(project, seeds);
    if let Some(why) = plan.missing {
        return Err(Error::Invalid(why));
    }
    let base = capture::game_base(project)?;
    let build = source_hash(project);
    let levels = level_ids(project);
    let types = bot_types(project);
    let dir = bots_dir(project);
    std::fs::create_dir_all(dir.join(&build)).map_err(|e| Error::Invalid(e.to_string()))?;
    let _ = std::fs::remove_file(stop_path(project));
    let _ = std::fs::remove_file(error_path(project));
    #[allow(clippy::cast_precision_loss)]
    let mut state = BotProgress {
        done: 0,
        total: plan.todo,
        started: now_ms() as f64,
        error: None,
    };
    fsutil::write_json(&progress_path(project), &state)?;
    progress();
    let mut played = 0;
    let result = (|| -> Result<()> {
        for t in &types {
            if stop_path(project).is_file() {
                break;
            }
            let ty = type_id(t);
            let todo: Vec<u32> = (1..=seeds.max(1))
                .filter(|s| !run_path(project, &build, &ty, *s).is_file())
                .collect();
            if todo.is_empty() {
                continue;
            }
            let pages: Vec<Page> = todo.iter().map(|s| page(&base, t, *s, &levels)).collect();
            let results = capture::run(&pages, CONCURRENCY)?;
            for (seed, r) in todo.iter().zip(results) {
                state.done += 1;
                if !r.ok {
                    state.error = Some(format!(
                        "{ty} (seed {seed}): {}",
                        r.error.unwrap_or_else(|| "failed".into())
                    ));
                    continue;
                }
                if let Some(err) = r.value.get("error").and_then(Value::as_str) {
                    state.error = Some(format!("{ty} (seed {seed}): {err}"));
                    continue;
                }
                let mut run: BotRun = serde_json::from_value(r.value)
                    .map_err(|e| Error::Invalid(format!("bad bot result: {e}")))?;
                run.r#type.clone_from(&ty);
                run.seed = *seed;
                run.build.clone_from(&build);
                #[allow(clippy::cast_precision_loss)]
                {
                    run.ran_at = now_ms() as f64;
                }
                run.errors.extend(r.console);
                run.errors.truncate(20);
                fsutil::write_json(&run_path(project, &build, &ty, *seed), &run)?;
                played += 1;
            }
            fsutil::write_json(&progress_path(project), &state)?;
            progress();
        }
        Ok(())
    })();
    let _ = std::fs::remove_file(progress_path(project));
    let _ = std::fs::remove_file(stop_path(project));
    let error = match &result {
        Err(e) => Some(e.to_string()),
        Ok(()) => state.error.clone(),
    };
    if let Some(err) = &error {
        fsutil::write_json(&error_path(project), err)?;
    }
    progress();
    result.map(|()| played)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plan_says_what_is_missing_and_counts_cached_runs() {
        let dir = tempfile::tempdir().unwrap();
        mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default()).unwrap();
        let project = Project::open(dir.path()).unwrap();
        assert!(plan(&project, 2).missing.unwrap().starts_with("No levels"));
        let ret = project.content_dir().join("retention");
        std::fs::create_dir_all(ret.join("players")).unwrap();
        std::fs::write(
            ret.join("levels.json"),
            r#"{ "levels": [ { "id": "l1", "minutes": 1 } ] }"#,
        )
        .unwrap();
        std::fs::write(ret.join("players/casual.json"), r#"{ "mistakes": 0.2 }"#).unwrap();
        let build = source_hash(&project);
        let run = BotRun {
            r#type: "casual".into(),
            seed: 1,
            build: build.clone(),
            ..BotRun::default()
        };
        fsutil::write_json(&run_path(&project, &build, "casual", 1), &run).unwrap();
        let p = plan(&project, 2);
        assert_eq!((p.cached, p.todo, p.levels), (1, 1, 1));
        assert_eq!(p.estimate_s, 190);
        // The run file itself lives under .mosim/local, so the build didn't change.
        assert_eq!(state(&project).runs.len(), 1);
        let pg = page(
            "http://localhost:5173/",
            &serde_json::json!({ "mistakes": 0.2 }),
            1,
            &[("l1".into(), 1.0)],
        );
        assert!(pg.start.unwrap().contains("\"mistakes\":0.2"));
        assert_eq!(pg.url, "http://localhost:5173/?mosim=game&mosimBot=1");
    }
}
