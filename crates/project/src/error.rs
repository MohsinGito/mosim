use std::path::PathBuf;

use thiserror::Error;

/// Errors produced while reading or writing a Mosim project.
#[derive(Debug, Error)]
pub enum Error {
    #[error("{0} is not a Mosim project (no .mosim/project.json)")]
    NotAProject(PathBuf),

    #[error("{} already has a .mosim/project.json", .0.display())]
    AlreadyInitialized(PathBuf),

    #[error("{path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("{path}: invalid JSON: {source}")]
    Json {
        path: PathBuf,
        #[source]
        source: serde_json::Error,
    },

    #[error("path {0:?} escapes the project folder")]
    OutsideProject(String),

    #[error("{0}")]
    Invalid(String),
}

impl Error {
    pub fn io(path: impl Into<PathBuf>, source: std::io::Error) -> Self {
        Self::Io {
            path: path.into(),
            source,
        }
    }
}

pub type Result<T, E = Error> = std::result::Result<T, E>;
