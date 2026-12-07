//! Game services: `catalog.sync` (in-app products from the catalog), `symbols.upload` (Sentry,
//! Crashlytics, Play), `remote-config.set` (Firebase Remote Config) and `game.fn` (any function
//! in `.mosim/adapters/publish.ts`, run like live-ops adapters: sandboxed, timed, logged).

use std::path::PathBuf;
use std::time::Duration;

use mosim_engine::run::adapter;
use mosim_project::Project;
use serde_json::{Map, Value, json};

use super::{PublishStep, StepCtx, StepGroup, StepOutput, arg, need, require};
use crate::publish::http::{Request, encode};
use crate::target::Target;
use crate::{Error, Result};

/// The adapter publish functions live in.
pub const ADAPTER: &str = ".mosim/adapters/publish.ts";
/// How long a game function may take.
const FN_TIMEOUT: Duration = Duration::from_secs(180);

fn catalog(project: &Project) -> Vec<Value> {
    mosim_project::fsutil::read_json::<Value>(
        &project.content_dir().join("catalog/monetization.json"),
    )
    .ok()
    .and_then(|c| c.get("products").and_then(Value::as_array).cloned())
    .unwrap_or_default()
}

/// How many products the catalog sells.
#[must_use]
pub fn catalog_products(project: &Project) -> usize {
    catalog(project).len()
}

/// A product's id in a store (`store.google-play`, or the keys B5's catalog check accepts).
fn store_id(p: &Value, store: &str) -> Option<String> {
    let keys: &[&str] = if store == "google-play" {
        &["google-play", "googlePlay", "play", "android"]
    } else {
        &["app-store", "appStore", "apple", "ios"]
    };
    let ids = p.get("store")?.as_object()?;
    keys.iter()
        .find_map(|k| ids.get(*k).and_then(Value::as_str))
        .map(str::to_owned)
        .filter(|s| !s.is_empty())
}

/// `catalog.sync`: in-app products and prices from `.mosim/content/catalog/monetization.json` into the
/// store. Play gets new products and changed prices and titles; App Store Connect gets new
/// products (prices are set there, Apple prices by tier per country).
pub struct CatalogSync;

impl PublishStep for CatalogSync {
    fn id(&self) -> &'static str {
        "catalog.sync"
    }
    fn group(&self) -> StepGroup {
        StepGroup::GameServices
    }
    fn summary(&self) -> &'static str {
        "Creates and updates in-app products from the catalog in Google Play or App Store Connect"
    }
    fn args(&self) -> &'static str {
        "store: google-play | app-store"
    }
    fn account(&self, args: &Map<String, Value>) -> Option<&'static str> {
        match arg(args, "store") {
            Some("app-store") => Some("app-store-connect"),
            _ => Some("google-play"),
        }
    }
    fn check(&self, project: &Project, _t: &Target, args: &Map<String, Value>) -> Vec<String> {
        let mut out = require(args, &["store"]);
        if let Some(s) = arg(args, "store")
            && s != "google-play"
            && s != "app-store"
        {
            out.push(format!(
                "store {s:?}: catalog.sync knows google-play and app-store"
            ));
        }
        if catalog_products(project) == 0 {
            out.push("the catalog has no products to sync".into());
        }
        out
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        format!(
            "Sync in-app products to {}",
            crate::rules::store_label(arg(args, "store").unwrap_or("google-play"))
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let store = need(args, "store")?.to_owned();
        let products = catalog(ctx.project);
        let mut missing_ids = Vec::new();
        let wanted: Vec<(String, Value)> = products
            .into_iter()
            .filter_map(|p| {
                if let Some(id) = store_id(&p, &store) {
                    Some((id, p))
                } else {
                    missing_ids.push(p["id"].as_str().unwrap_or("?").to_owned());
                    None
                }
            })
            .collect();
        if !missing_ids.is_empty() {
            return Err(Error::Invalid(format!(
                "products with no {store} id: {}",
                missing_ids.join(", ")
            )));
        }
        if store == "google-play" {
            play_products(ctx, &wanted)
        } else {
            appstore_products(ctx, &wanted)
        }
    }
}

#[allow(clippy::cast_possible_truncation)]
fn play_products(ctx: &mut StepCtx<'_>, wanted: &[(String, Value)]) -> Result<StepOutput> {
    let session = super::play::session(ctx)?;
    let base = format!(
        "{}/applications/{}/inappproducts",
        super::play::API,
        session.package
    );
    let res = ctx
        .http()
        .send(&Request::get(&base).bearer(&session.token))?;
    let existing = res.expect_json("Play in-app products")?;
    let have: Vec<Value> = existing["inappproduct"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut changes = Vec::new();
    for (sku, p) in wanted {
        if p["type"].as_str() == Some("subscription") {
            ctx.say(&format!(
                "{sku}: subscriptions are set up in Play Console (skipped)"
            ));
            continue;
        }
        let name = p["name"].as_str().unwrap_or(sku);
        let micros = p["price"]["usd"]
            .as_f64()
            .map(|usd| (usd * 1_000_000.0).round() as i64);
        let body = json!({
            "packageName": session.package,
            "sku": sku,
            "status": "active",
            "purchaseType": "managedUser",
            "defaultLanguage": "en-US",
            "listings": { "en-US": { "title": name, "description": name } },
            "defaultPrice": micros.map_or(Value::Null, |m| json!({ "priceMicros": m.to_string(), "currency": "USD" })),
        });
        let current = have
            .iter()
            .find(|h| h["sku"].as_str() == Some(sku.as_str()));
        let change = match current {
            None => Some(("create", format!("{sku}: new, {name}"))),
            Some(c) => {
                let price_differs = micros.is_some_and(|m| {
                    c["defaultPrice"]["priceMicros"].as_str() != Some(&m.to_string())
                });
                let title_differs = c["listings"]["en-US"]["title"].as_str() != Some(name);
                (price_differs || title_differs).then(|| {
                    (
                        "update",
                        format!("{sku}: {}", if price_differs { "price" } else { "title" }),
                    )
                })
            }
        };
        let Some((how, line)) = change else {
            continue;
        };
        ctx.say(&line);
        changes.push(line);
        if ctx.dry {
            continue;
        }
        let req = if how == "create" {
            Request::post(format!("{base}?autoConvertMissingPrices=true"))
        } else {
            Request::new(
                "PUT",
                format!(
                    "{base}/{}?autoConvertMissingPrices=true&allowMissing=true",
                    encode(sku)
                ),
            )
        };
        ctx.http()
            .send(&req.bearer(&session.token).json(&body))?
            .expect_json(&format!("Play product {sku}"))?;
    }
    Ok(StepOutput::said(if changes.is_empty() {
        "Play's products match the catalog".to_owned()
    } else if ctx.dry {
        format!("{} product change(s) to make", changes.len())
    } else {
        format!("{} product(s) created or updated", changes.len())
    }))
}

fn appstore_products(ctx: &mut StepCtx<'_>, wanted: &[(String, Value)]) -> Result<StepOutput> {
    let s = super::apple::session(ctx)?;
    let app = super::apple::app_id(ctx, &s)?;
    let res = ctx.http().send(
        &Request::get(format!(
            "{}/v1/apps/{app}/inAppPurchasesV2?limit=200",
            super::apple::API
        ))
        .bearer(&s.token),
    )?;
    let have: Vec<String> = res.expect_json("App Store in-app purchases")?["data"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|p| p["attributes"]["productId"].as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let mut made = Vec::new();
    for (id, p) in wanted {
        if have.contains(id) || p["type"].as_str() == Some("subscription") {
            continue;
        }
        let kind = if p["type"].as_str() == Some("non-consumable") {
            "NON_CONSUMABLE"
        } else {
            "CONSUMABLE"
        };
        ctx.say(&format!("{id}: new {kind}"));
        made.push(id.clone());
        if ctx.dry {
            continue;
        }
        ctx.http()
            .send(&Request::post(format!("{}/v2/inAppPurchases", super::apple::API)).bearer(&s.token).json(&json!({
                "data": {
                    "type": "inAppPurchases",
                    "attributes": { "name": p["name"].as_str().unwrap_or(id), "productId": id, "inAppPurchaseType": kind },
                    "relationships": { "app": { "data": { "type": "apps", "id": app } } }
                }
            })))?
            .expect_json(&format!("App Store product {id}"))?;
    }
    Ok(StepOutput::said(if made.is_empty() {
        "App Store Connect has every product".to_owned()
    } else {
        format!(
            "{} product(s) {}: set their prices in App Store Connect",
            made.len(),
            if ctx.dry { "to create" } else { "created" }
        )
    }))
}

/// `symbols.upload`: source maps, dSYMs and R8 mappings of the build, to Sentry, Crashlytics or
/// Play.
pub struct SymbolsUpload;

impl PublishStep for SymbolsUpload {
    fn id(&self) -> &'static str {
        "symbols.upload"
    }
    fn group(&self) -> StepGroup {
        StepGroup::GameServices
    }
    fn summary(&self) -> &'static str {
        "Uploads the build's source maps, dSYMs or R8 mapping to Sentry, Crashlytics or Play"
    }
    fn args(&self) -> &'static str {
        "to: sentry | crashlytics | play, gsp? (crashlytics: GoogleService-Info.plist)"
    }
    fn account(&self, args: &Map<String, Value>) -> Option<&'static str> {
        match arg(args, "to") {
            Some("sentry") => Some("sentry"),
            Some("play") => Some("google-play"),
            _ => None,
        }
    }
    fn check(&self, _p: &Project, _t: &Target, args: &Map<String, Value>) -> Vec<String> {
        match arg(args, "to") {
            Some("sentry" | "play") => Vec::new(),
            Some("crashlytics") => require(args, &["gsp"]),
            Some(o) => vec![format!("to {o:?}: sentry, crashlytics or play")],
            None => vec!["needs `to`".into()],
        }
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        format!("Upload symbols to {}", arg(args, "to").unwrap_or("?"))
    }
    #[allow(clippy::too_many_lines)]
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let to = need(args, "to")?.to_owned();
        if ctx.pending() {
            return Ok(StepOutput::said(format!(
                "will upload the new build's symbols to {to}"
            )));
        }
        let symbols = ctx.symbols().ok_or_else(|| {
            Error::Invalid("the build has no symbols (release builds keep them)".into())
        })?;
        let maps = symbols.join("sourcemaps");
        let dsyms = symbols.join("dSYMs");
        let mapping = symbols.join("mapping.txt");
        let found: Vec<&str> = [
            (maps.is_dir(), "source maps"),
            (dsyms.is_dir(), "dSYMs"),
            (mapping.is_file(), "R8 mapping"),
        ]
        .into_iter()
        .filter_map(|(ok, what)| ok.then_some(what))
        .collect();
        if found.is_empty() {
            return Err(Error::Invalid("the build's symbols folder is empty".into()));
        }
        match to.as_str() {
            "sentry" => {
                let a = ctx.account("sentry")?;
                let env = vec![
                    (
                        "SENTRY_AUTH_TOKEN".to_owned(),
                        crate::publish::accounts::need(&a, "sentry", "token")?.to_owned(),
                    ),
                    (
                        "SENTRY_ORG".to_owned(),
                        crate::publish::accounts::need(&a, "sentry", "org")?.to_owned(),
                    ),
                    (
                        "SENTRY_PROJECT".to_owned(),
                        crate::publish::accounts::need(&a, "sentry", "project")?.to_owned(),
                    ),
                ];
                let cli = super::find_tool(
                    "sentry-cli",
                    &[],
                    "https://docs.sentry.io/cli/installation/",
                )?;
                if ctx.dry {
                    ctx.exec(&cli, &["info".into()], &env, None)?;
                    return Ok(StepOutput::said(format!(
                        "will upload {}",
                        found.join(", ")
                    )));
                }
                let release = format!(
                    "{}@{}+{}",
                    ctx.target.id,
                    ctx.var_str("version"),
                    ctx.var_str("build")
                );
                if maps.is_dir() {
                    ctx.exec(
                        &cli,
                        &[
                            "sourcemaps".into(),
                            "upload".into(),
                            "--release".into(),
                            release.clone(),
                            maps.display().to_string(),
                        ],
                        &env,
                        None,
                    )?;
                }
                if dsyms.is_dir() {
                    ctx.exec(
                        &cli,
                        &[
                            "debug-files".into(),
                            "upload".into(),
                            dsyms.display().to_string(),
                        ],
                        &env,
                        None,
                    )?;
                }
                if mapping.is_file() {
                    ctx.exec(
                        &cli,
                        &["upload-proguard".into(), mapping.display().to_string()],
                        &env,
                        None,
                    )?;
                }
                Ok(StepOutput::said(format!(
                    "uploaded {} to Sentry ({release})",
                    found.join(", ")
                )))
            }
            "play" => {
                if !mapping.is_file() {
                    return Err(Error::Invalid(
                        "Play takes the R8 mapping, and this build has none".into(),
                    ));
                }
                super::play::upload_mapping(ctx, &mapping)
            }
            _ => {
                let gsp = ctx.project.root().join(need(args, "gsp")?);
                if !gsp.is_file() {
                    return Err(Error::Invalid(format!("{} doesn't exist", gsp.display())));
                }
                if !dsyms.is_dir() {
                    return Err(Error::Invalid(
                        "Crashlytics takes dSYMs, and this build has none".into(),
                    ));
                }
                let tool = super::find_tool(
                    "upload-symbols",
                    &[ctx
                        .project
                        .root()
                        .join("ios/Pods/FirebaseCrashlytics/upload-symbols")],
                    "it comes with the FirebaseCrashlytics pod",
                )?;
                if ctx.dry {
                    return Ok(StepOutput::said(format!(
                        "will upload dSYMs with {}",
                        tool.display()
                    )));
                }
                ctx.exec(
                    &tool,
                    &[
                        "-gsp".into(),
                        gsp.display().to_string(),
                        "-p".into(),
                        "ios".into(),
                        dsyms.display().to_string(),
                    ],
                    &[],
                    None,
                )?;
                Ok(StepOutput::said("uploaded dSYMs to Crashlytics"))
            }
        }
    }
}

/// `remote-config.set`: Firebase Remote Config values (`min_version: "{version}"`), validated by
/// Firebase in the dry run.
pub struct RemoteConfigSet;

const REMOTE_CONFIG: &str = "https://firebaseremoteconfig.googleapis.com/v1/projects";

impl PublishStep for RemoteConfigSet {
    fn id(&self) -> &'static str {
        "remote-config.set"
    }
    fn group(&self) -> StepGroup {
        StepGroup::GameServices
    }
    fn summary(&self) -> &'static str {
        "Sets Firebase Remote Config values (a minimum version, a feature flag)"
    }
    fn args(&self) -> &'static str {
        "values: { key: value }"
    }
    fn account(&self, _args: &Map<String, Value>) -> Option<&'static str> {
        Some("firebase")
    }
    fn check(&self, _p: &Project, _t: &Target, args: &Map<String, Value>) -> Vec<String> {
        match args.get("values").and_then(Value::as_object) {
            Some(v) if !v.is_empty() => Vec::new(),
            _ => vec!["needs `values` (an object of keys and values)".into()],
        }
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        let pairs: Vec<String> = args
            .get("values")
            .and_then(Value::as_object)
            .map(|o| {
                o.iter()
                    .map(|(k, v)| format!("{k} = {}", crate::publish::expr::display(v)))
                    .collect()
            })
            .unwrap_or_default();
        format!("Remote Config: {}", pairs.join(", "))
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let values = args
            .get("values")
            .and_then(Value::as_object)
            .cloned()
            .ok_or_else(|| Error::Invalid("needs `values`".into()))?;
        let a = ctx.account("firebase")?;
        let project_id = crate::publish::accounts::need(&a, "firebase", "projectId")?.to_owned();
        let sa = crate::publish::accounts::need(&a, "firebase", "serviceAccount")?.to_owned();
        let token = crate::publish::auth::google_token(
            ctx.http(),
            &sa,
            "https://www.googleapis.com/auth/firebase.remoteconfig",
        )?;
        let url = format!("{REMOTE_CONFIG}/{project_id}/remoteConfig");
        let res = ctx.http().send(&Request::get(&url).bearer(&token))?;
        let mut template = res.expect_json("Remote Config")?;
        let etag = res.header("etag").unwrap_or("*").to_owned();
        if !template["parameters"].is_object() {
            template["parameters"] = json!({});
        }
        for (k, v) in &values {
            ctx.say(&format!("{k} = {}", crate::publish::expr::display(v)));
            template["parameters"][k]["defaultValue"] =
                json!({ "value": crate::publish::expr::display(v) });
        }
        let put = format!("{url}{}", if ctx.dry { "?validateOnly=true" } else { "" });
        ctx.http()
            .send(
                &Request::new("PUT", put)
                    .bearer(&token)
                    .header("If-Match", etag)
                    .json(&template),
            )?
            .expect_json("Remote Config")?;
        Ok(StepOutput::said(if ctx.dry {
            format!("Firebase accepts {} value(s)", values.len())
        } else {
            format!("set {} value(s)", values.len())
        }))
    }
}

/// `fn: "publish.bumpMinVersion"` → (`.mosim/adapters/publish.ts`, `bumpMinVersion`): the
/// adapter file's name may lead the function.
fn game_fn(args: &Map<String, Value>) -> Option<(String, String)> {
    let f = arg(args, "fn")?;
    let adapter_path = arg(args, "adapter").map_or_else(|| ADAPTER.to_owned(), str::to_owned);
    let stem = PathBuf::from(&adapter_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("publish")
        .to_owned();
    let func = f.strip_prefix(&format!("{stem}.")).unwrap_or(f).to_owned();
    Some((adapter_path, func))
}

/// `game.fn`: a function the game exports from `.mosim/adapters/publish.ts`, called with the
/// step's `args` and the run's values; the dry run calls it with `dryRun: true`.
pub struct GameFn;

impl PublishStep for GameFn {
    fn id(&self) -> &'static str {
        "game.fn"
    }
    fn group(&self) -> StepGroup {
        StepGroup::GameServices
    }
    fn summary(&self) -> &'static str {
        "Calls a function the game exports from .mosim/adapters/publish.ts (dryRun: true in the preview)"
    }
    fn args(&self) -> &'static str {
        "fn: publish.<name>, args?: {…}"
    }
    fn check(&self, project: &Project, _t: &Target, args: &Map<String, Value>) -> Vec<String> {
        let Some((adapter_path, func)) = game_fn(args) else {
            return vec!["needs `fn` (a function in .mosim/adapters/publish.ts)".into()];
        };
        let Ok(file) = adapter::adapter_file(project, &adapter_path) else {
            return vec![format!("{adapter_path} doesn't exist: write {func} there")];
        };
        let exports = adapter::exports(&std::fs::read_to_string(file).unwrap_or_default());
        if adapter::is_exported(&exports, &func) {
            Vec::new()
        } else {
            vec![format!("{adapter_path} doesn't export {func}")]
        }
    }
    fn describe(&self, args: &Map<String, Value>, _vars: &Map<String, Value>) -> String {
        format!(
            "Run {}",
            game_fn(args).map_or_else(|| "?".to_owned(), |(_, f)| format!("{f}()"))
        )
    }
    fn run(&self, ctx: &mut StepCtx<'_>, args: &Map<String, Value>) -> Result<StepOutput> {
        let (adapter_path, func) =
            game_fn(args).ok_or_else(|| Error::Invalid("needs `fn`".into()))?;
        let mut input = args
            .get("args")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        input.insert("release".into(), Value::Object(ctx.vars.clone()));
        let mode = if ctx.dry {
            adapter::Mode::Preview
        } else {
            adapter::Mode::Apply
        };
        let out = adapter::run(
            ctx.project,
            &adapter_path,
            &func,
            &Value::Object(input),
            mode,
            FN_TIMEOUT,
        )
        .map_err(|e| Error::Invalid(format!("{func}: {e}")))?;
        for l in &out.logs {
            ctx.say(l);
        }
        let detail = match &out.value {
            Value::Object(o) => o
                .get("message")
                .or_else(|| o.get("summary"))
                .and_then(Value::as_str)
                .map_or_else(|| clip(&out.value.to_string()), str::to_owned),
            Value::String(s) => s.clone(),
            Value::Null => format!("{func} ran in {} ms", out.ms),
            other => clip(&other.to_string()),
        };
        Ok(StepOutput::said(detail).set(&format!("fn.{func}"), out.value))
    }
}

fn clip(s: &str) -> String {
    if s.chars().count() <= 200 {
        s.to_owned()
    } else {
        format!("{}…", s.chars().take(199).collect::<String>())
    }
}
