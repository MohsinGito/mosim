//! `mosim ref phone`: the store phone for games that download their art and data only after
//! they open. `open` installs an app source on it and opens the game for the user to sign in;
//! `pull` copies what the game downloaded into the source's folder for the agent to study.

use std::path::{Path, PathBuf};

use anyhow::{Context as _, Result, bail};
use clap::Subcommand;
use mosim_build::platform::android::store_phone;
use mosim_intake::sources;
use mosim_project::Project;

#[derive(Debug, Subcommand)]
pub enum PhoneAction {
    /// Make the store phone (once), start it in a window, install the app source and open it.
    /// The user signs in there and lets the game download; then `pull`.
    Open {
        /// An Android app source (`mosim ref status` lists them).
        source: String,
        /// The app's package id, when Mosim can't tell it from the source.
        #[arg(long)]
        package: Option<String>,
    },
    /// Copy what the game downloaded (`Android/data`, `Android/obb`) from the store phone, or the
    /// one phone plugged in, into `.mosim/reference/<source>/device/`.
    Pull {
        source: String,
        #[arg(long)]
        package: Option<String>,
    },
    /// Whether the store phone is made and running, and how much each game downloaded.
    Status {
        /// Also how much this source's game downloaded.
        source: Option<String>,
        #[arg(long)]
        package: Option<String>,
    },
}

fn say(line: &str) {
    eprintln!("{line}");
}

pub fn cmd_phone(project: &Project, action: PhoneAction) -> Result<()> {
    match action {
        PhoneAction::Open { source, package } => {
            let input = app_file(project, &source)?;
            let package = package_of(project, &source, &input, package)?;
            let serial = store_phone::start(&mut |l| say(l))?;
            // The bundle's parts go in a folder of their own, gone once installed.
            let work = sources::reference_dir(project)
                .join(&source)
                .join("device/.install");
            let _ = std::fs::remove_dir_all(&work);
            let (apks, obbs) = store_phone::app_parts(&input, &work)?;
            say(&format!("Installing {package}…"));
            let installed = store_phone::install(&serial, &package, &apks, &obbs);
            let _ = std::fs::remove_dir_all(&work);
            installed?;
            store_phone::open(&serial, &package)?;
            println!(
                "{package} is open on the store phone (its window on this computer).\n\
                 Ask the user to sign in there and let the game download everything, then run:\n  \
                 mosim ref phone pull {source}"
            );
        }
        PhoneAction::Pull { source, package } => {
            let input = app_file(project, &source)?;
            let package = package_of(project, &source, &input, package)?;
            let serial = phone_serial()?;
            let out = sources::reference_dir(project).join(&source).join("device");
            let bytes = store_phone::pull(&serial, &package, &out, &mut |l| say(l))?;
            let rel = out
                .strip_prefix(project.root())
                .unwrap_or(&out)
                .display()
                .to_string();
            println!(
                "copied {} of {package}'s downloads → {rel}/ (data/, obb/)",
                sources::human_bytes(bytes)
            );
        }
        PhoneAction::Status { source, package } => {
            let made = store_phone::exists();
            let running = store_phone::running();
            println!(
                "store phone: {}",
                match (&running, made) {
                    (Some(serial), _) => format!("running ({serial})"),
                    (None, true) => "made, off (`mosim ref phone open <source>` starts it)".into(),
                    (None, false) =>
                        "not made yet (`mosim ref phone open <source>` makes it)".into(),
                }
            );
            if let (Some(source), Ok(serial)) = (source, phone_serial()) {
                let input = app_file(project, &source)?;
                let package = package_of(project, &source, &input, package)?;
                let sizes: Vec<String> = store_phone::data_dirs(&package)
                    .iter()
                    .map(|d| {
                        store_phone::size_on(&serial, d).map_or_else(
                            || format!("{d}: none"),
                            |b| format!("{d}: {}", sources::human_bytes(b)),
                        )
                    })
                    .collect();
                println!("{}", sizes.join("\n"));
            }
        }
    }
    Ok(())
}

/// The store phone when it runs, else the only phone plugged in.
fn phone_serial() -> Result<String> {
    if let Some(serial) = store_phone::running() {
        return Ok(serial);
    }
    let phones: Vec<String> = mosim_build::platform::android::adb::devices()
        .into_iter()
        .filter(|d| d.state == mosim_build::devices::DeviceState::Online)
        .map(|d| d.handle().to_owned())
        .collect();
    match phones.as_slice() {
        [one] => Ok(one.clone()),
        [] => bail!("no phone is running (`mosim ref phone open <source>` starts the store phone)"),
        _ => bail!("several phones are plugged in; start the store phone or unplug the others"),
    }
}

/// The source's app file (`.apk`, `.xapk`, `.apks`).
fn app_file(project: &Project, id: &str) -> Result<PathBuf> {
    let source = sources::load(project, id)?;
    let file = match &source.path {
        Some(p) => PathBuf::from(p),
        None => project.resolve(
            source
                .files
                .first()
                .with_context(|| format!("{id} has no file"))?,
        )?,
    };
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "apk" | "xapk" | "apks") {
        bail!("{id} is not an Android app (.apk, .xapk or .apks)");
    }
    Ok(file)
}

/// The package id: `--package`, the fetch it came from, or the bundle's `manifest.json`.
fn package_of(project: &Project, id: &str, input: &Path, given: Option<String>) -> Result<String> {
    let valid = |p: &str| {
        p.contains('.')
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_')
    };
    if let Some(p) = given {
        if !valid(&p) {
            bail!("{p:?} is not a package id");
        }
        return Ok(p);
    }
    let source = sources::load(project, id)?;
    if let Some(p) = source
        .origin
        .strip_prefix("fetch:")
        .and_then(|r| r.rsplit(':').next())
        .filter(|p| valid(p))
    {
        return Ok(p.to_owned());
    }
    if let Some(p) = store_phone::bundle_package(input).filter(|p| valid(p)) {
        return Ok(p);
    }
    bail!("can't tell {id}'s package id: pass --package <id>")
}
