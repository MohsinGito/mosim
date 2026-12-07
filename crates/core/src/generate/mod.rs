//! Paid generation (doc 10): sounds, music and voice from ElevenLabs, video from Seedance,
//! pictures from `OpenAI`'s image models and `OpenRouter` (plan `studio-content`, Phase 4).
//! Mosim makes these calls itself (`mosim gen …` → `gen.run`), so the keys never reach an agent
//! and every call is priced: each result carries a [`Charge`] that the runner adds to the
//! session the moment it lands (a `spend` line in its `hooks.jsonl`).
//!
//! **Providers are plugins** like `Harness`: one file implementing [`Provider`] plus one line
//! in [`all`]. A provider prices from what the service reports (ElevenLabs' credit count,
//! Seedance's `usage.completion_tokens`) times a rate the user can set in Settings
//! (`genRates`); where the service reports nothing, it estimates and says so.

mod elevenlabs;
mod openai_image;
mod openrouter;
mod seedance;

use std::collections::BTreeMap;
use std::path::PathBuf;

use mosim_build::publish::http::Http;

/// One generation.
#[derive(Debug, Clone, Default)]
pub struct GenRequest {
    /// `sfx`, `music`, `voice`, `video`.
    pub kind: String,
    pub prompt: String,
    /// Length, when the kind takes one.
    pub seconds: Option<f64>,
    /// A first-frame image (video), or the picture to change (image), absolute.
    pub image: Option<PathBuf>,
    /// What to change in `image` (PNG, opaque = change), absolute.
    pub mask: Option<PathBuf>,
    /// Provider-specific options (`voice`, `model`, `resolution`, `ratio`…).
    pub options: BTreeMap<String, String>,
}

impl GenRequest {
    #[must_use]
    pub fn opt(&self, key: &str) -> Option<&str> {
        self.options
            .get(key)
            .map(String::as_str)
            .filter(|v| !v.is_empty())
    }
}

/// What a call cost.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Charge {
    pub usd: f64,
    /// True when Mosim priced it (a rate times the provider's count, or a guess at the count).
    pub estimated: bool,
    /// For the transcript: `sfx 2s · 40 credits`.
    pub detail: String,
}

/// A generated file and what it cost.
#[derive(Debug, Clone, Default)]
pub struct Generated {
    pub bytes: Vec<u8>,
    /// File extension without the dot (`mp3`, `mp4`).
    pub ext: &'static str,
    pub charge: Charge,
}

/// A model a provider offers for a kind, as its service lists it.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GenModel {
    /// What requests name it by (`google/veo-3.1`).
    pub id: String,
    pub name: String,
    /// Clip lengths in seconds it takes (empty when the service doesn't say).
    pub durations: Vec<u32>,
    pub resolutions: Vec<String>,
    pub aspect_ratios: Vec<String>,
    /// Takes a first-frame picture.
    pub first_frame: bool,
}

/// A paid generation service.
pub trait Provider: Send + Sync {
    /// Stable id: the key name in Settings · Agent, and the spend source.
    fn id(&self) -> &'static str;
    /// The key it uses (default its id).
    fn key(&self) -> &'static str {
        self.id()
    }
    /// The key is also an agent's own (`OpenAI`'s is Codex's), so agents still get it.
    fn shares_key(&self) -> bool {
        false
    }
    fn label(&self) -> &'static str;
    /// The kinds it makes.
    fn kinds(&self) -> &'static [&'static str];
    /// The model it uses for `kind` when none is picked (empty when the model follows the
    /// kind).
    fn default_model(&self, _kind: &str) -> &'static str {
        ""
    }
    /// The models it can use for `kind`, fetched live from the service (empty when it has no
    /// list; Settings then takes a typed model name).
    fn models(
        &self,
        _http: &dyn Http,
        _key: Option<&str>,
        _kind: &str,
    ) -> Result<Vec<GenModel>, String> {
        Ok(Vec::new())
    }
    /// Makes one file. `rates` are the user's `genRates`.
    fn generate(
        &self,
        http: &dyn Http,
        key: &str,
        request: &GenRequest,
        rates: &BTreeMap<String, f64>,
    ) -> Result<Generated, String>;
}

static ELEVENLABS: elevenlabs::ElevenLabs = elevenlabs::ElevenLabs;
static SEEDANCE: seedance::Seedance = seedance::Seedance;
static OPENAI_IMAGE: openai_image::OpenAiImage = openai_image::OpenAiImage;
static OPENROUTER: openrouter::OpenRouter = openrouter::OpenRouter;

/// Every provider. Add new ones here.
#[must_use]
pub fn all() -> Vec<&'static dyn Provider> {
    vec![&ELEVENLABS, &SEEDANCE, &OPENAI_IMAGE, &OPENROUTER]
}

/// The provider that makes `kind`: the one named `by` when given, else the first.
#[must_use]
pub fn for_kind(kind: &str, by: Option<&str>) -> Option<&'static dyn Provider> {
    all()
        .into_iter()
        .filter(|p| p.kinds().contains(&kind))
        .find(|p| by.is_none_or(|b| p.id() == b))
}

/// Whether a key belongs to a provider alone, so it is never exported to agent processes.
#[must_use]
pub fn owns_key(name: &str) -> bool {
    all().iter().any(|p| p.key() == name && !p.shares_key())
}

/// The user's rate for `name`, else `default`.
fn rate(rates: &BTreeMap<String, f64>, name: &str, default: f64) -> f64 {
    rates
        .get(name)
        .copied()
        .filter(|r| r.is_finite() && *r >= 0.0)
        .unwrap_or(default)
}

/// A provider's error body in a sentence.
fn said(response: &mosim_build::publish::http::Response) -> String {
    let body = response.json();
    body.pointer("/detail/message")
        .or_else(|| body.pointer("/error/message"))
        .or_else(|| body.get("message"))
        .and_then(serde_json::Value::as_str)
        .map_or_else(
            || response.text().chars().take(300).collect(),
            str::to_owned,
        )
}
