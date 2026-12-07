//! An opened project: its root, its config and the folders Mosim uses.

use std::path::{Path, PathBuf};

use crate::config::ProjectConfig;
use crate::error::{Error, Result};
use crate::fsutil;

/// `.mosim/`: what Mosim knows (committed, except `local/`).
pub const META_DIR: &str = ".mosim";
/// `.mosim/project.json`.
pub const CONFIG_FILE: &str = "project.json";

/// A Mosim project on disk.
#[derive(Debug, Clone)]
pub struct Project {
    root: PathBuf,
    pub config: ProjectConfig,
}

impl Project {
    /// Opens the project whose root is `root` (the folder that holds `.mosim/project.json`).
    pub fn open(root: impl Into<PathBuf>) -> Result<Self> {
        let root = root.into();
        let root = root.canonicalize().map_err(|e| Error::io(&root, e))?;
        let config_path = root.join(META_DIR).join(CONFIG_FILE);
        if !config_path.is_file() {
            return Err(Error::NotAProject(root));
        }
        let config = fsutil::read_json(&config_path)?;
        Ok(Self { root, config })
    }

    /// Walks up from `start` to the nearest folder with `.mosim/project.json`.
    #[must_use]
    pub fn find_root(start: &Path) -> Option<PathBuf> {
        start
            .ancestors()
            .find(|dir| dir.join(META_DIR).join(CONFIG_FILE).is_file())
            .map(Path::to_path_buf)
    }

    /// Re-reads `project.json` from disk.
    pub fn reload(&mut self) -> Result<()> {
        self.config = fsutil::read_json(&self.config_path())?;
        Ok(())
    }

    /// Writes `config` to `project.json` and keeps it.
    pub fn save_config(&mut self, config: ProjectConfig) -> Result<()> {
        if config.name.trim().is_empty() {
            return Err(Error::Invalid("project name cannot be empty".into()));
        }
        fsutil::write_json(&self.config_path(), &config)?;
        self.config = config;
        Ok(())
    }

    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    #[must_use]
    pub fn config_path(&self) -> PathBuf {
        self.meta_dir().join(CONFIG_FILE)
    }

    /// `.mosim/content/` (or the folder `project.json` names): content the game ships.
    #[must_use]
    pub fn content_dir(&self) -> PathBuf {
        self.root.join(&self.config.content)
    }

    /// Where content files are, by the name edits and the live link use for them.
    #[must_use]
    pub fn content_paths(&self) -> crate::ContentPaths {
        crate::ContentPaths {
            root: self.root.clone(),
            content: self.content_dir(),
        }
    }

    /// `.mosim/`.
    #[must_use]
    pub fn meta_dir(&self) -> PathBuf {
        self.root.join(META_DIR)
    }

    /// `.mosim/local/`: derived and per-machine state, git-ignored.
    #[must_use]
    pub fn local_dir(&self) -> PathBuf {
        self.meta_dir().join("local")
    }

    #[must_use]
    pub fn direction_dir(&self) -> PathBuf {
        self.meta_dir().join("direction")
    }

    #[must_use]
    pub fn docs_dir(&self) -> PathBuf {
        self.root.join("docs")
    }

    #[must_use]
    pub fn releases_dir(&self) -> PathBuf {
        self.meta_dir().join("releases")
    }

    #[must_use]
    pub fn roadmap_path(&self) -> PathBuf {
        self.meta_dir().join("roadmap.json")
    }

    #[must_use]
    pub fn sections_dir(&self) -> PathBuf {
        self.meta_dir().join("sections")
    }

    /// Resolves a project-relative path, refusing anything outside the project.
    pub fn resolve(&self, relative: &str) -> Result<PathBuf> {
        fsutil::join_inside(&self.root, relative)
    }

    /// The project-relative, `/`-separated form of `path`.
    #[must_use]
    pub fn relative(&self, path: &Path) -> Option<String> {
        fsutil::relative_slash(&self.root, path)
    }
}
