//! `gen.run`: paid generation Mosim makes for an agent (`mosim gen`) or the user, with the key
//! from the keychain. Each file's charge goes to the session it was made for, live.

use std::path::Path;
use std::sync::Arc;

use mosim_build::publish::http::Curl;
use mosim_engine::sessions::harness::Spend;
use mosim_engine::settings::{Media, MediaPick, MediaWay};

use super::handlers::blocking;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{Empty, GenModelsParams, GenParams, GenProvider, GenResult, RpcErrorCode};
use crate::generate::{self, GenModel, GenRequest};

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    rpc_error(RpcErrorCode::Invalid, msg)
}

/// `out` with `ext` when it has none, and numbered when there are several.
fn out_path(out: &str, ext: &str, index: Option<u32>) -> String {
    let path = Path::new(out);
    let stem = path.with_extension("");
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or(ext);
    let stem = stem.to_string_lossy().replace('\\', "/");
    match index {
        Some(i) => format!("{stem}-{i}.{ext}"),
        None => format!("{stem}.{ext}"),
    }
}

fn unknown_kind(kind: &str) -> crate::api::RpcError {
    let kinds: Vec<&str> = generate::all()
        .iter()
        .flat_map(|p| p.kinds())
        .copied()
        .collect();
    invalid(format!("unknown kind {kind}: one of {}", kinds.join(", ")))
}

/// When Settings · Agent sets this kind to `agent` and no provider is named, what the caller
/// does instead: the agent makes the file with its own tools.
fn agent_job(media: &Media, params: &GenParams) -> Option<String> {
    if params.options.contains_key("provider") {
        return None;
    }
    let pick = media.for_kind(&params.kind)?;
    if pick.way != MediaWay::Agent {
        return None;
    }
    let job = match params.kind.as_str() {
        "image" => "Pictures",
        "video" => "Video",
        _ => "Sound",
    };
    Some(format!(
        "{job} is set to Agent in Settings · Agent, so Mosim makes no paid call: make it with your \
         own tools and save it to {}",
        params.out
    ))
}

/// The Settings · Agent pick for `kind`, when its provider makes that kind (used when no provider
/// is named).
fn picked<'a>(media: &'a Media, kind: &str) -> Option<&'a MediaPick> {
    media
        .for_kind(kind)
        .filter(|m| generate::for_kind(kind, Some(&m.provider)).is_some())
}

/// The request for `params`, with the model Settings · Agent picks for `provider` when none is
/// given.
fn gen_request(
    params: &GenParams,
    image: Option<std::path::PathBuf>,
    pick: Option<&MediaPick>,
    provider: &str,
) -> GenRequest {
    let mut options = params.options.clone();
    if let Some(m) = pick.filter(|m| m.provider == provider && !m.model.is_empty()) {
        options
            .entry("model".to_owned())
            .or_insert_with(|| m.model.clone());
    }
    GenRequest {
        kind: params.kind.clone(),
        prompt: params.prompt.clone(),
        seconds: params.seconds,
        image,
        mask: None,
        options,
    }
}

impl Daemon {
    pub(crate) async fn gen_providers(
        self: &Arc<Self>,
        _params: Empty,
    ) -> RpcResult<Vec<GenProvider>> {
        blocking(|| {
            Ok(generate::all()
                .into_iter()
                .map(|p| GenProvider {
                    id: p.id().to_owned(),
                    label: p.label().to_owned(),
                    kinds: p.kinds().iter().map(|k| (*k).to_owned()).collect(),
                    key: p.key().to_owned(),
                    default_models: p
                        .kinds()
                        .iter()
                        .map(|k| ((*k).to_owned(), p.default_model(k).to_owned()))
                        .filter(|(_, m)| !m.is_empty())
                        .collect(),
                })
                .collect())
        })
        .await
    }

    /// The models a provider's service lists for a kind, fetched live (with the key when set).
    pub(crate) async fn gen_models(
        self: &Arc<Self>,
        params: GenModelsParams,
    ) -> RpcResult<Vec<GenModel>> {
        let provider = generate::all()
            .into_iter()
            .find(|p| p.id() == params.provider)
            .ok_or_else(|| invalid(format!("unknown provider {}", params.provider)))?;
        let daemon = self.clone();
        blocking(move || {
            let key = daemon.keys.read(provider.key()).ok().flatten();
            provider
                .models(&Curl, key.as_deref(), &params.kind)
                .map_err(invalid)
        })
        .await
    }

    pub(crate) async fn gen_run(self: &Arc<Self>, params: GenParams) -> RpcResult<GenResult> {
        let handle = self.project(&params.project)?;
        let settings = self.settings();
        if let Some(why) = agent_job(&settings.media, &params) {
            return Err(invalid(why));
        }
        let pick = picked(&settings.media, &params.kind);
        let by = params
            .options
            .get("provider")
            .map(String::as_str)
            .or_else(|| pick.map(|m| m.provider.as_str()));
        let provider =
            generate::for_kind(&params.kind, by).ok_or_else(|| unknown_kind(&params.kind))?;
        // The keychain may wait on an access prompt, so it's read off the async workers.
        let (daemon, id) = (self.clone(), provider.key());
        let read = blocking(move || Ok(daemon.keys.read(id))).await?;
        let key = read.map_err(|e| invalid(e.to_string()))?.ok_or_else(|| {
            invalid(format!(
                "no {} key: add it in Settings · Agent",
                provider.label()
            ))
        })?;
        if params.prompt.trim().is_empty() {
            return Err(invalid("say what to make"));
        }
        let project = handle.project();
        let image = params
            .image
            .as_deref()
            .map(|p| project.resolve(p))
            .transpose()
            .map_err(|e| invalid(e.to_string()))?;
        let request = gen_request(&params, image, pick, provider.id());
        let rates = settings.gen_rates;
        let count = params.count.unwrap_or(1).clamp(1, 8);
        let mut result = GenResult {
            files: Vec::new(),
            usd: 0.0,
            estimated: false,
            details: Vec::new(),
        };
        for i in 1..=count {
            let (request, rates, key, project) =
                (request.clone(), rates.clone(), key.clone(), project.clone());
            let out = params.out.clone();
            let index = (count > 1).then_some(i);
            let made = blocking(move || {
                let made = provider
                    .generate(&Curl, &key, &request, &rates)
                    .map_err(invalid)?;
                let rel = out_path(&out, made.ext, index);
                let path = project.resolve(&rel).map_err(|e| invalid(e.to_string()))?;
                if let Some(dir) = path.parent() {
                    std::fs::create_dir_all(dir).map_err(|e| invalid(e.to_string()))?;
                }
                mosim_project::fsutil::write_atomic(&path, &made.bytes)
                    .map_err(|e| invalid(e.to_string()))?;
                Ok((rel, made.charge))
            })
            .await;
            // A failure after earlier files keeps what was made (and paid for).
            let (rel, charge) = match made {
                Ok(m) => m,
                Err(err) if result.files.is_empty() => return Err(err),
                Err(err) => {
                    result.details.push(format!("stopped: {}", err.message));
                    break;
                }
            };
            if let Some(session) = &params.session {
                self.report_spend(
                    &params.project,
                    session,
                    Spend {
                        key: format!("gen:{rel}:{}", mosim_engine::util::now_ms()),
                        source: provider.id().to_owned(),
                        usd: charge.usd,
                        estimated: charge.estimated,
                        detail: format!("{rel}: {}", charge.detail),
                        file: Some(rel.clone()),
                    },
                );
            }
            result.usd += charge.usd;
            result.estimated |= charge.estimated;
            result.details.push(charge.detail);
            result.files.push(rel);
        }
        if result.files.iter().any(|f| f.starts_with(".mosim/studio/")) {
            self.publish_parts(&handle, &["studio"]).await;
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(kind: &str, provider: Option<&str>) -> GenParams {
        GenParams {
            project: "p".into(),
            kind: kind.into(),
            prompt: "x".into(),
            out: "a/b".into(),
            seconds: None,
            image: None,
            count: None,
            options: provider
                .map(|p| [("provider".to_owned(), p.to_owned())].into())
                .unwrap_or_default(),
            session: None,
        }
    }

    #[test]
    fn a_job_set_to_agent_makes_no_paid_call() {
        let media = Media::default();
        // Image edits default to Agent; video and sound to Direct.
        let why = agent_job(&media, &params("image", None)).unwrap();
        assert!(why.contains("set to Agent") && why.contains("a/b"), "{why}");
        assert!(agent_job(&media, &params("image", Some("openrouter"))).is_none());
        assert!(agent_job(&media, &params("video", None)).is_none());
        assert!(agent_job(&media, &params("sfx", None)).is_none());
    }

    #[test]
    fn the_picked_model_fills_in_when_none_is_named() {
        let mut media = Media::default();
        media.video.provider = "openrouter".into();
        media.video.model = "google/veo-3.1".into();
        let pick = picked(&media, "video");
        let r = gen_request(&params("video", None), None, pick, "openrouter");
        assert_eq!(r.opt("model"), Some("google/veo-3.1"));
        let r = gen_request(&params("video", None), None, pick, "seedance");
        assert_eq!(r.opt("model"), None);
    }
}
