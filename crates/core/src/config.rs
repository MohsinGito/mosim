use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;

use crate::error::{Error, Result};

/// Port used when `MOSIM_PORT` is not set.
pub const DEFAULT_PORT: u16 = 7420;

/// Runtime configuration for the core server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    /// Interface to bind (`MOSIM_HOST`, default `127.0.0.1`).
    pub host: IpAddr,
    /// TCP port (`MOSIM_PORT`, default 7420; `0` picks a free port).
    pub port: u16,
    /// Where Mosim keeps its data (`MOSIM_DATA_DIR`, default `~/.mosim`).
    pub data_dir: PathBuf,
    /// When set (`MOSIM_TOKEN`), `/ws` and `/f` require `?token=<this>`.
    pub token: Option<String>,
}

impl Config {
    /// Reads configuration from the process environment.
    pub fn from_env() -> Result<Self> {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    /// Reads configuration through `get`, so it can be tested without touching the real env.
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self> {
        let host = parse_var(&get, "MOSIM_HOST")?.unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
        let port = parse_var(&get, "MOSIM_PORT")?.unwrap_or(DEFAULT_PORT);
        let data_dir = match get("MOSIM_DATA_DIR").filter(|v| !v.is_empty()) {
            Some(dir) => PathBuf::from(dir),
            None => default_data_dir()?,
        };
        let token = get("MOSIM_TOKEN").filter(|v| !v.is_empty());
        Ok(Self {
            host,
            port,
            data_dir,
            token,
        })
    }

    #[must_use]
    pub fn addr(&self) -> SocketAddr {
        SocketAddr::new(self.host, self.port)
    }
}

fn parse_var<T: std::str::FromStr>(
    get: &impl Fn(&str) -> Option<String>,
    key: &'static str,
) -> Result<Option<T>> {
    match get(key).filter(|v| !v.is_empty()) {
        None => Ok(None),
        Some(value) => value
            .parse()
            .map(Some)
            .map_err(|_| Error::InvalidEnv { key, value }),
    }
}

fn default_data_dir() -> Result<PathBuf> {
    dirs::home_dir()
        .map(|home| home.join(".mosim"))
        .ok_or(Error::NoHomeDir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lookup<'a>(vars: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |key| {
            vars.iter()
                .find(|(k, _)| *k == key)
                .map(|(_, v)| (*v).to_owned())
        }
    }

    #[test]
    fn rejects_invalid_port() {
        let err = Config::from_lookup(lookup(&[("MOSIM_PORT", "nope")])).unwrap_err();
        assert!(matches!(
            err,
            Error::InvalidEnv {
                key: "MOSIM_PORT",
                ..
            }
        ));
    }
}
