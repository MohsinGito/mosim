//! Secrets Build reads (store credentials, a build host's token): from the OS keychain in the
//! app (the daemon passes its keychain in), from `MOSIM_SECRET_<NAME>` environment variables in
//! CI. Never from files in the project, never shown again once set.

/// Where secrets come from.
pub trait Secrets: Send + Sync {
    /// A secret's value (`google-play`, `build-host-studio-mac`).
    fn get(&self, name: &str) -> Option<String>;
}

/// `MOSIM_SECRET_GOOGLE_PLAY` for `google-play`.
#[must_use]
pub fn env_name(name: &str) -> String {
    let up: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_uppercase()
            } else {
                '_'
            }
        })
        .collect();
    format!("MOSIM_SECRET_{up}")
}

/// Secrets from the environment (CI runners, `mosim publish apply --yes`).
pub struct EnvSecrets;

impl Secrets for EnvSecrets {
    fn get(&self, name: &str) -> Option<String> {
        std::env::var(env_name(name)).ok().filter(|v| !v.is_empty())
    }
}

/// Fixed secrets (tests).
#[derive(Default)]
pub struct MapSecrets(pub std::collections::BTreeMap<String, String>);

impl Secrets for MapSecrets {
    fn get(&self, name: &str) -> Option<String> {
        self.0.get(name).cloned()
    }
}

/// Tries one source, then the next (the keychain, then the environment).
pub struct Chain<'a>(pub Vec<&'a dyn Secrets>);

impl Secrets for Chain<'_> {
    fn get(&self, name: &str) -> Option<String> {
        self.0.iter().find_map(|s| s.get(name))
    }
}
