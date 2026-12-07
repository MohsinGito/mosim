//! `mosim publish` (doc 16, Publish): the step library, a pipeline's checks and plan, its
//! preview (every step's dry run), and the headless apply CI uses (`--yes`; accounts from
//! `MOSIM_SECRET_ACCOUNT_*` or this machine's keychain). Agents may plan and check; they never
//! apply (the command guard blocks it, and so does this command inside a session).

use std::sync::atomic::AtomicBool;

use anyhow::{Context, Result, bail};
use clap::Subcommand;
use mosim_build::publish::http::{Curl, Http};
use mosim_build::publish::run::{self as prun, Hooks, PublishRun, RunStatus};
use mosim_build::publish::steps::Host;
use mosim_build::secrets::{EnvSecrets, Secrets};
use mosim_build::{BuildRecord, Profile};
use mosim_project::Project;
use serde_json::{Map, Value, json};

use crate::agent::{ProjectArgs, open_project};
use crate::daemon_client;

#[derive(Debug, Subcommand)]
pub enum PublishCommand {
    /// The steps a pipeline can use, with their arguments.
    Steps,
    /// A pipeline's problems (unknown steps, missing functions, templates naming nothing).
    Check { target: Option<String> },
    /// What Publish would do with these inputs, one line per step.
    Plan {
        target: Option<String>,
        /// An input: `--input track=internal` (repeat for more).
        #[arg(long = "input", value_name = "KEY=VALUE")]
        inputs: Vec<String>,
    },
    /// Every step's dry run: store calls validate, nothing is committed.
    Preview {
        target: Option<String>,
        #[arg(long = "input", value_name = "KEY=VALUE")]
        inputs: Vec<String>,
    },
    /// Previews, then publishes (CI). Needs --yes. Never from an agent.
    Apply {
        target: Option<String>,
        /// The target, as a flag (`--target android-play`).
        #[arg(long = "target", conflicts_with = "target")]
        target_flag: Option<String>,
        #[arg(long = "input", value_name = "KEY=VALUE")]
        inputs: Vec<String>,
        /// Publish without asking (confirm steps included).
        #[arg(long)]
        yes: bool,
        /// Who started it, for the history (`ci`).
        #[arg(long, default_value = "cli")]
        by: String,
    },
    /// Recent previews and applies.
    Runs { target: Option<String> },
}

fn parse_inputs(inputs: &[String]) -> Result<Map<String, Value>> {
    let mut out = Map::new();
    for i in inputs {
        let (k, v) = i
            .split_once('=')
            .with_context(|| format!("--input {i:?} is KEY=VALUE"))?;
        let value = v
            .parse::<f64>()
            .map_or_else(|_| Value::String(v.to_owned()), |n| json!(n));
        out.insert(k.trim().to_owned(), value);
    }
    Ok(out)
}

fn pipeline(project: &Project, target: &str) -> Result<mosim_build::publish::Pipeline> {
    mosim_build::publish::load(project, target)?.with_context(|| {
        format!(
            "{target} has no publish pipeline: `mosim build agent pipeline {target}` writes one"
        )
    })
}

/// Secrets from this machine's keychain, then `MOSIM_SECRET_*`; builds through the running app
/// when there is one.
struct CliHost {
    project: Project,
    keys: mosim_core::keys::Keys,
    http: Curl,
}

impl Secrets for CliHost {
    fn get(&self, name: &str) -> Option<String> {
        EnvSecrets.get(name).or_else(|| self.keys.get(name))
    }
}

impl Host for CliHost {
    fn secrets(&self) -> &dyn Secrets {
        self
    }
    fn http(&self) -> &dyn Http {
        &self.http
    }
    fn build(
        &self,
        target: &str,
        profile: Profile,
        line: &mut dyn FnMut(&str),
    ) -> mosim_build::Result<BuildRecord> {
        line(&format!("building {target} ({})", profile.as_str()));
        let invalid = |e: anyhow::Error| mosim_build::Error::Invalid(e.to_string());
        if daemon_client::running().is_some() {
            let id = daemon_client::open_project(self.project.root()).map_err(invalid)?;
            let value = daemon_client::call(
                "build.run",
                &json!({ "project": id, "target": target, "profile": profile, "wait": true, "by": "publish" }),
            )
            .map_err(invalid)?;
            return serde_json::from_value(value)
                .map_err(|e| mosim_build::Error::Invalid(e.to_string()));
        }
        crate::build::run_here(&self.project, target, profile).map_err(invalid)
    }
}

fn run_it(
    project: &Project,
    pipeline: &mosim_build::publish::Pipeline,
    inputs: &Map<String, Value>,
    dry: bool,
    by: &str,
) -> Result<PublishRun> {
    let host = CliHost {
        project: project.clone(),
        keys: mosim_core::keys::Keys::new(&daemon_client::data_dir()),
        http: Curl,
    };
    let cancelled = AtomicBool::new(false);
    let mut on_line = |l: &str| eprintln!("{l}");
    let mut hooks = Hooks {
        on_update: &mut |_| {},
        on_line: &mut on_line,
        // Only `--yes` gets this far for an apply: it answers the confirm steps too.
        confirm: &mut |_| true,
        cancelled: &cancelled,
    };
    Ok(prun::start(
        project, pipeline, inputs, dry, by, &host, &mut hooks,
    )?)
}

fn print_run(run: &PublishRun, json_out: bool) -> Result<()> {
    if json_out {
        println!("{}", serde_json::to_string_pretty(run)?);
    } else {
        for l in prun::summary(run) {
            println!("{l}");
        }
        println!(
            "{} {}: {:?}{}",
            if run.preview { "preview" } else { "publish" },
            run.id,
            run.status,
            run.error
                .as_deref()
                .map(|e| format!(" · {e}"))
                .unwrap_or_default()
        );
    }
    Ok(())
}

#[allow(clippy::too_many_lines)] // one arm per command
pub fn cmd_publish(args: &ProjectArgs, command: PublishCommand) -> Result<bool> {
    let project = open_project(args)?;
    let pick = |t: Option<String>| crate::build::pick(&project, t);
    match command {
        PublishCommand::Steps => {
            let steps = mosim_build::publish::steps::infos();
            if args.json {
                println!("{}", serde_json::to_string_pretty(&steps)?);
            } else {
                for s in steps {
                    println!("{} ({}): {}", s.id, s.args, s.summary);
                }
            }
            Ok(true)
        }
        PublishCommand::Check { target } => {
            let target = pick(target)?;
            let found = mosim_build::publish::check(&project, &pipeline(&project, &target)?);
            if args.json {
                println!("{}", serde_json::to_string_pretty(&found)?);
            } else if found.is_empty() {
                println!("{target}: the pipeline checks clean");
            } else {
                for c in &found {
                    println!("{:?}: {}", c.level, c.message);
                }
            }
            Ok(!found
                .iter()
                .any(|c| c.level == mosim_build::checks::CheckLevel::Error))
        }
        PublishCommand::Plan { target, inputs } => {
            let target = pick(target)?;
            let plan = prun::plan(
                &project,
                &pipeline(&project, &target)?,
                &parse_inputs(&inputs)?,
            )?;
            if args.json {
                println!("{}", serde_json::to_string_pretty(&plan)?);
                return Ok(plan.ready);
            }
            for (k, v) in &plan.inputs {
                println!("{k} = {}", mosim_build::publish::expr::display(v));
            }
            for l in &plan.lines {
                println!(
                    "{}. {}{}",
                    l.index + 1,
                    l.text,
                    if l.confirm { " (asks again)" } else { "" }
                );
            }
            for c in &plan.problems {
                println!("{:?}: {}", c.level, c.message);
            }
            for a in &plan.accounts {
                println!("account not connected here: {a}");
            }
            Ok(plan.ready)
        }
        PublishCommand::Preview { target, inputs } => {
            let target = pick(target)?;
            let run = run_it(
                &project,
                &pipeline(&project, &target)?,
                &parse_inputs(&inputs)?,
                true,
                "cli",
            )?;
            print_run(&run, args.json)?;
            Ok(run.status == RunStatus::Done)
        }
        PublishCommand::Apply {
            target,
            target_flag,
            inputs,
            yes,
            by,
        } => {
            if std::env::var_os("MOSIM_SESSION").is_some() {
                bail!("publishing is the user's: agents prepare, the user ships");
            }
            if !yes {
                bail!("publishing needs --yes here (in the app, Publish… asks)");
            }
            let target = pick(target.or(target_flag))?;
            let pipeline = pipeline(&project, &target)?;
            let inputs = parse_inputs(&inputs)?;
            eprintln!("▸ preview");
            let preview = run_it(&project, &pipeline, &inputs, true, &by)?;
            if preview.status != RunStatus::Done {
                print_run(&preview, args.json)?;
                bail!("the preview failed: nothing was published");
            }
            eprintln!("▸ publish");
            let run = run_it(&project, &pipeline, &inputs, false, &by)?;
            print_run(&run, args.json)?;
            Ok(run.status == RunStatus::Done)
        }
        PublishCommand::Runs { target } => {
            let runs = prun::runs(&project, target.as_deref(), 20);
            if args.json {
                println!("{}", serde_json::to_string_pretty(&runs)?);
            } else if runs.is_empty() {
                println!("no publish runs yet");
            } else {
                for r in runs {
                    println!(
                        "{} {} {:?}{}",
                        r.id,
                        if r.preview { "preview" } else { "publish" },
                        r.status,
                        r.error.map(|e| format!(" · {e}")).unwrap_or_default()
                    );
                }
            }
            Ok(true)
        }
    }
}
