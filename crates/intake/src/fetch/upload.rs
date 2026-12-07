//! `upload`: the last way, for any platform: the user drops the file on Start. It never runs;
//! it is what the order asks for when nothing else worked.

use std::path::Path;

use super::{AppRef, Ctx, FetchError, FetchOpts, Fetched, Fetcher, Need, Platform};

pub struct Upload;

impl Fetcher for Upload {
    fn id(&self) -> &'static str {
        "upload"
    }

    fn label(&self) -> &'static str {
        "Upload the file"
    }

    fn platform(&self) -> Option<Platform> {
        None
    }

    fn tools(&self) -> &'static [&'static str] {
        &[]
    }

    fn needs(&self) -> Need {
        Need::File
    }

    fn fetch(
        &self,
        _: &Ctx<'_>,
        _: &AppRef,
        _: &FetchOpts,
        _: &Path,
    ) -> Result<Fetched, FetchError> {
        Err(FetchError::Missing {
            why: "the user uploads it on Start".to_owned(),
        })
    }

    fn probe(&self, _: &Ctx<'_>) -> Result<String, FetchError> {
        Ok("always works".to_owned())
    }
}
