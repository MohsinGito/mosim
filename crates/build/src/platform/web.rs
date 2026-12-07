//! The web platform: the build folder as players get it (or one zip for itch.io and portals),
//! source maps kept with the build's symbols instead of shipped, and the web checks.

use std::io::Write as _;
use std::path::Path;

use mosim_project::Project;
use serde_json::{Map, Value, json};

use super::{Package, Platform, PlatformInfo, StoreInfo};
use crate::builder::Step;
use crate::checks::{BuildCheck, CheckLevel};
use crate::devices::{ActionCtx, ActionOutcome, Device, DeviceAction, RunCtx};
use crate::doctor::{ReadyRow, ReadyStatus};
use crate::report::{AssetGroup, BuildReport, FileSize, measure};
use crate::target::{Budget, Identity, PlatformId, Profile, Target};
use crate::{Error, Result, format_bytes};

pub struct WebPlatform;

/// itch.io takes an HTML5 zip of at most this many files.
const ITCH_MAX_FILES: u32 = 1000;

pub(crate) fn ships_maps(target: &Target, profile: Profile) -> bool {
    !profile.optimized() || target.setting_str(profile, "sourceMaps") == Some("ship")
}

fn zipped(target: &Target, profile: Profile) -> bool {
    target.setting_str(profile, "format") == Some("zip")
}

/// Copies `from` into `to`; `.map` files go to `maps` instead when it is given.
pub(crate) fn copy_tree(from: &Path, to: &Path, maps: Option<&Path>) -> Result<()> {
    let io = |p: &Path, e| Error::io(p.display().to_string(), e);
    std::fs::create_dir_all(to).map_err(|e| io(to, e))?;
    for entry in std::fs::read_dir(from).map_err(|e| io(from, e))?.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        if path.is_dir() {
            copy_tree(
                &path,
                &to.join(&name),
                maps.map(|m| m.join(&name)).as_deref(),
            )?;
        } else if let (Some(maps), true) = (maps, path.extension().is_some_and(|e| e == "map")) {
            std::fs::create_dir_all(maps).map_err(|e| io(maps, e))?;
            std::fs::copy(&path, maps.join(&name)).map_err(|e| io(&path, e))?;
        } else {
            std::fs::copy(&path, to.join(&name)).map_err(|e| io(&path, e))?;
        }
    }
    Ok(())
}

fn zip_tree(dir: &Path, files: &[FileSize], dest: &Path) -> Result<u64> {
    let io = |p: &Path, e| Error::io(p.display().to_string(), e);
    let file = std::fs::File::create(dest).map_err(|e| io(dest, e))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for f in files {
        let data = std::fs::read(dir.join(&f.path)).map_err(|e| io(&dir.join(&f.path), e))?;
        zip.start_file(f.path.as_str(), options)
            .map_err(|e| Error::Invalid(format!("zip: {e}")))?;
        zip.write_all(&data).map_err(|e| io(dest, e))?;
    }
    zip.finish()
        .map_err(|e| Error::Invalid(format!("zip: {e}")))?;
    std::fs::metadata(dest)
        .map(|m| m.len())
        .map_err(|e| io(dest, e))
}

pub(crate) fn package_version(project: &Project) -> Option<String> {
    let text = std::fs::read_to_string(project.root().join("package.json")).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    value["version"]
        .as_str()
        .filter(|v| crate::checks::is_version(v))
        .map(str::to_owned)
}

pub(crate) fn slug(name: &str) -> String {
    let s = mosim_engine::util::ascii_slug(name);
    if s.is_empty() { "game".to_owned() } else { s }
}

impl Platform for WebPlatform {
    fn id(&self) -> PlatformId {
        PlatformId::Web
    }

    fn info(&self) -> PlatformInfo {
        PlatformInfo {
            id: PlatformId::Web,
            label: "Web".into(),
            available: true,
            needs: "Nothing extra: the game's own build (Node or Bun)".into(),
            stores: vec![
                StoreInfo {
                    id: String::new(),
                    label: "Your own host".into(),
                },
                StoreInfo {
                    id: "itch".into(),
                    label: "itch.io".into(),
                },
            ],
        }
    }

    fn template(&self, project: &Project) -> Target {
        let builder = crate::builder::for_project(project).map_or("web", |b| b.id());
        let mut settings = Map::new();
        settings.insert("format".into(), json!("folder"));
        settings.insert("sourceMaps".into(), json!("strip"));
        Target {
            id: "web".into(),
            platform: PlatformId::Web,
            builder: builder.to_owned(),
            wrapper: None,
            store: None,
            identity: Identity {
                name: project.config.name.clone(),
                version: package_version(project).unwrap_or_else(|| "0.1.0".into()),
                ..Identity::default()
            },
            settings,
            signing: Map::new(),
            profiles: Map::new(),
            budget: Budget::default(),
            agent_filled: Vec::new(),
            extra: Map::new(),
        }
    }

    fn apply_store(&self, target: &mut Target) {
        if target.store.as_deref() == Some("itch") {
            target.settings.insert("format".into(), json!("zip"));
        }
    }

    fn doctor(&self, _project: &Project, target: &Target) -> Vec<ReadyRow> {
        let detail = match target.store.as_deref() {
            Some("itch") => "itch.io · a zip to upload as an HTML5 game".to_owned(),
            Some(other) => format!("{other} · the folder players load"),
            None => "Your own host · upload the folder to any static host".to_owned(),
        };
        vec![ReadyRow::new("hosting", "Hosting", ReadyStatus::Ok, detail)]
    }

    fn package(
        &self,
        target: &Target,
        profile: Profile,
        built: Option<&Path>,
        out: &Path,
        symbols: &Path,
    ) -> Result<Package> {
        let Some(built) = built else {
            return Err(Error::Invalid(
                "a web build needs the game's build output".into(),
            ));
        };
        if !built.is_dir() {
            return Err(Error::Invalid(format!(
                "the build finished but {} doesn't exist; set the output folder in Settings",
                built.display()
            )));
        }
        let files_dir = out.join("files");
        let maps = (!ships_maps(target, profile)).then(|| symbols.join("sourcemaps"));
        copy_tree(built, &files_dir, maps.as_deref())?;
        let files = measure(&files_dir);
        if zipped(target, profile) {
            let name = format!(
                "{}-{}-{}.zip",
                slug(&target.identity.name),
                target.identity.version,
                profile.as_str()
            );
            let dest = out.join(name);
            let bytes = zip_tree(&files_dir, &files, &dest)?;
            return Ok(Package {
                artifact: dest,
                archive_bytes: Some(bytes),
                files,
            });
        }
        Ok(Package {
            artifact: files_dir,
            archive_bytes: None,
            files,
        })
    }

    fn checks(
        &self,
        target: &Target,
        profile: Profile,
        files: &[FileSize],
        report: &BuildReport,
    ) -> Vec<BuildCheck> {
        let mut out = Vec::new();
        let all = || files.iter();
        if !files.is_empty() && !files.iter().any(|f| f.path == "index.html") {
            out.push(BuildCheck::new(
                CheckLevel::Error,
                "web.index",
                "No index.html at the top of the build: browsers have nothing to open",
            ));
        }
        let wavs: Vec<&FileSize> = all()
            .filter(|f| f.path.to_ascii_lowercase().ends_with(".wav"))
            .collect();
        if !wavs.is_empty() {
            let bytes: u64 = wavs.iter().map(|f| f.bytes).sum();
            out.push(
                BuildCheck::new(
                    CheckLevel::Warning,
                    "web.wav",
                    format!(
                        "{} WAV file(s) ({}) ship uncompressed: OGG/Opus is about a tenth of the size",
                        wavs.len(),
                        format_bytes(bytes)
                    ),
                )
                .at(wavs[0].path.clone()),
            );
        }
        for f in all().filter(|f| {
            f.group == AssetGroup::Textures
                && f.path.to_ascii_lowercase().ends_with(".png")
                && f.bytes > 1024 * 1024
        }) {
            out.push(
                BuildCheck::new(
                    CheckLevel::Info,
                    "web.big-png",
                    format!(
                        "{} is a {} PNG: WebP or AVIF would be much smaller",
                        f.path,
                        format_bytes(f.bytes)
                    ),
                )
                .at(f.path.clone()),
            );
        }
        if profile.optimized() && ships_maps(target, profile) {
            let maps = all()
                .filter(|f| f.path.to_ascii_lowercase().ends_with(".map"))
                .count();
            if maps > 0 {
                out.push(BuildCheck::new(
                    CheckLevel::Warning,
                    "web.sourcemaps",
                    "Source maps ship to players (sourceMaps: ship): your code is readable and the download bigger",
                ));
            }
        }
        if target.store.as_deref() == Some("itch") && report.files > ITCH_MAX_FILES {
            out.push(BuildCheck::new(
                CheckLevel::Error,
                "web.itch-files",
                format!(
                    "{} files: itch.io takes at most {ITCH_MAX_FILES} in an HTML5 zip. Pack small files into atlases",
                    report.files
                ),
            ));
        }
        out
    }

    fn devices(&self) -> Vec<Device> {
        crate::devices::browsers()
    }

    /// A browser opens the dev server with the live link; there is nothing to install.
    fn run_steps(&self, ctx: &RunCtx<'_>) -> Result<Vec<Step>> {
        let url = ctx
            .dev_url
            .ok_or_else(|| {
                Error::Invalid(
                    "browsers run the game from its dev server: set run.client.port in project.json"
                        .into(),
                )
            })?
            .to_owned();
        let browser = ctx.device.handle().to_owned();
        let name = ctx.device.name.clone();
        Ok(vec![Step::func(
            "Open",
            format!("open the dev server in {name}"),
            move |line| {
                crate::devices::open_in_browser(&browser, &url)
                    .map_err(|e| Error::Invalid(format!("{name}: {e}")))?;
                line(&format!("opened {}", url.split('?').next().unwrap_or(&url)));
                Ok(())
            },
        )])
    }

    fn action(&self, ctx: &ActionCtx<'_>, action: DeviceAction) -> Result<ActionOutcome> {
        match action {
            DeviceAction::Launch | DeviceAction::Restart => {
                let url = ctx.dev_url.ok_or_else(|| {
                    Error::Invalid("no dev server: set run.client.port in project.json".into())
                })?;
                crate::devices::open_in_browser(ctx.device.handle(), url)
                    .map_err(|e| Error::Invalid(format!("{}: {e}", ctx.device.name)))?;
                Ok(ActionOutcome::said(format!(
                    "Opened the game in {}",
                    ctx.device.name
                )))
            }
            other => Err(Error::Invalid(format!(
                "{} can't do {other:?}: use the browser's own tools",
                ctx.device.name
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_maps_into_symbols_and_zips() {
        let dir = tempfile::tempdir().unwrap();
        let built = dir.path().join("dist");
        std::fs::create_dir_all(built.join("assets")).unwrap();
        std::fs::write(built.join("index.html"), "<html></html>").unwrap();
        std::fs::write(built.join("assets/main.js"), "console.log(1)").unwrap();
        std::fs::write(built.join("assets/main.js.map"), "{}").unwrap();
        let mut target: Target = serde_json::from_value(json!({
            "id": "web-itch", "platform": "web", "builder": "web", "store": "itch",
            "identity": { "name": "Wren Hollow", "version": "1.2.0" },
            "settings": { "format": "folder", "sourceMaps": "strip" }
        }))
        .unwrap();
        WebPlatform.apply_store(&mut target);
        let out = dir.path().join("out");
        let symbols = out.join("symbols");
        let pkg = WebPlatform
            .package(&target, Profile::Release, Some(&built), &out, &symbols)
            .unwrap();
        assert!(pkg.artifact.ends_with("wren-hollow-1.2.0-release.zip"));
        assert!(pkg.archive_bytes.unwrap() > 0);
        assert!(symbols.join("sourcemaps/assets/main.js.map").is_file());
        assert!(
            pkg.files
                .iter()
                .all(|f| Path::new(&f.path).extension().is_none_or(|e| e != "map"))
        );
        assert_eq!(pkg.files.len(), 2);
    }
}
