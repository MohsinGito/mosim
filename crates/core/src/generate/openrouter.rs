//! Pictures and video from many models through `OpenRouter`.
//!
//! - **Pictures** (Gemini's image model by default): a chat request that asks for a picture
//!   back, with the picture to change (and its mask) attached.
//! - **Video** (any model `GET /videos/models` lists): submit a job (`POST /videos`), poll it
//!   until it's `completed`, then download `GET /videos/{id}/content`.
//!
//! `OpenRouter` reports what each call cost (`usage.cost`, in its credits: US dollars), so the
//! charge is measured, not estimated.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::Path;
use std::time::{Duration, Instant};

use base64::Engine as _;
use mosim_build::publish::http::{Http, Request};
use serde_json::{Value, json};

use super::{Charge, GenModel, GenRequest, Generated, Provider, said};

pub struct OpenRouter;

const API: &str = "https://openrouter.ai/api/v1";
const MODEL: &str = "google/gemini-2.5-flash-image";
/// The video model when Settings picks none (the one `OpenRouter`'s own examples use).
const VIDEO_MODEL: &str = "bytedance/seedance-2.0";
/// `OpenRouter` asks for polls every 10–30 s.
const POLL: Duration = Duration::from_secs(10);
const TIMEOUT: Duration = Duration::from_secs(30 * 60);

fn data_url(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("can't read {}: {e}", path.display()))?;
    let mime = match path.extension().and_then(|e| e.to_str()) {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        _ => "image/png",
    };
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

impl Provider for OpenRouter {
    fn id(&self) -> &'static str {
        "openrouter"
    }

    fn label(&self) -> &'static str {
        "OpenRouter"
    }

    fn default_model(&self, kind: &str) -> &'static str {
        if kind == "video" { VIDEO_MODEL } else { MODEL }
    }

    fn kinds(&self) -> &'static [&'static str] {
        &["image", "video"]
    }

    fn models(
        &self,
        http: &dyn Http,
        key: Option<&str>,
        kind: &str,
    ) -> Result<Vec<GenModel>, String> {
        if kind != "video" {
            return Ok(Vec::new());
        }
        let mut ask = Request::get(format!("{API}/videos/models"));
        if let Some(key) = key {
            ask = ask.bearer(key);
        }
        let response = http.send(&ask).map_err(|e| e.to_string())?;
        if !response.ok() {
            return Err(format!(
                "OpenRouter video models: HTTP {} {}",
                response.status,
                said(&response)
            ));
        }
        let strings = |m: &Value, k: &str| -> Vec<String> {
            m.get(k)
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default()
        };
        Ok(response
            .json()
            .get("data")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default()
            .iter()
            .filter_map(|m| {
                let id = m.get("id")?.as_str()?.to_owned();
                Some(GenModel {
                    name: m
                        .get("name")
                        .and_then(Value::as_str)
                        .map_or_else(|| id.clone(), str::to_owned),
                    durations: m
                        .get("supported_durations")
                        .and_then(Value::as_array)
                        .map(|a| {
                            a.iter()
                                .filter_map(Value::as_u64)
                                .filter_map(|d| u32::try_from(d).ok())
                                .collect()
                        })
                        .unwrap_or_default(),
                    resolutions: strings(m, "supported_resolutions"),
                    aspect_ratios: strings(m, "supported_aspect_ratios"),
                    first_frame: strings(m, "supported_frame_images")
                        .iter()
                        .any(|f| f == "first_frame"),
                    id,
                })
            })
            .collect())
    }

    fn generate(
        &self,
        http: &dyn Http,
        key: &str,
        request: &GenRequest,
        _rates: &BTreeMap<String, f64>,
    ) -> Result<Generated, String> {
        if request.kind == "video" {
            return video(http, key, request);
        }
        let api = request.opt("api").unwrap_or(API).trim_end_matches('/');
        let model = request.opt("model").unwrap_or(MODEL);
        let mut text = request.prompt.trim().to_owned();
        let mut content = Vec::new();
        if let Some(image) = &request.image {
            content.push(json!({ "type": "image_url", "image_url": { "url": data_url(image)? } }));
        }
        if let Some(mask) = &request.mask {
            text.push_str(
                "\n\nThe second picture is a mask: change only where it is opaque white, keep the rest exactly. Answer with the whole picture.",
            );
            content.push(json!({ "type": "image_url", "image_url": { "url": data_url(mask)? } }));
        }
        if let Some(ratio) = request.opt("ratio") {
            let _ = write!(text, "\n\nAspect ratio {ratio}.");
        }
        if request.opt("background") == Some("transparent") {
            text.push_str("\n\nThe background must be fully transparent (PNG with alpha).");
        }
        content.insert(0, json!({ "type": "text", "text": text }));
        let response = http
            .send(
                &Request::post(format!("{api}/chat/completions"))
                    .bearer(key)
                    .json(&json!({
                        "model": model,
                        "modalities": ["image", "text"],
                        "messages": [{ "role": "user", "content": content }],
                        "usage": { "include": true },
                    })),
            )
            .map_err(|e| e.to_string())?;
        if !response.ok() {
            return Err(format!(
                "OpenRouter: HTTP {} {}",
                response.status,
                said(&response)
            ));
        }
        let body = response.json();
        let url = body
            .pointer("/choices/0/message/images/0/image_url/url")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                let said = body
                    .pointer("/choices/0/message/content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .chars()
                    .take(200)
                    .collect::<String>();
                format!("OpenRouter ({model}) returned no picture. {said}")
            })?;
        let (_, data) = url
            .split_once(";base64,")
            .ok_or("OpenRouter's picture isn't a data URL")?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| "OpenRouter's picture isn't base64".to_owned())?;
        let cost = body.pointer("/usage/cost").and_then(Value::as_f64);
        Ok(Generated {
            bytes,
            ext: if url.starts_with("data:image/jpeg") {
                "jpg"
            } else if url.starts_with("data:image/webp") {
                "webp"
            } else {
                "png"
            },
            charge: Charge {
                usd: cost.unwrap_or(0.0),
                estimated: cost.is_none(),
                detail: match cost {
                    Some(_) => format!("image {model}"),
                    None => format!("image {model} · cost not reported"),
                },
            },
        })
    }
}

/// The `POST /videos` body: the prompt, and what the request and its options set.
fn video_body(request: &GenRequest, model: &str) -> Result<Value, String> {
    let mut body = json!({ "model": model, "prompt": request.prompt.trim() });
    if let Some(s) = request.seconds.filter(|s| *s > 0.0) {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let seconds = s.round() as u32;
        body["duration"] = json!(seconds);
    }
    if let Some(v) = request.opt("resolution") {
        body["resolution"] = json!(v);
    }
    if let Some(v) = request.opt("ratio") {
        body["aspect_ratio"] = json!(v);
    }
    if let Some(v) = request.opt("audio") {
        body["generate_audio"] = json!(v == "true");
    }
    if let Some(v) = request.opt("seed").and_then(|v| v.parse::<i64>().ok()) {
        body["seed"] = json!(v);
    }
    if let Some(image) = &request.image {
        // `OpenRouter`'s examples show https URLs; a data URL carries a local picture.
        body["frame_images"] = json!([{
            "type": "image_url",
            "image_url": { "url": data_url(image)? },
            "frame_type": "first_frame",
        }]);
    }
    Ok(body)
}

/// A video job: submit, poll until it settles, download the first clip.
fn video(http: &dyn Http, key: &str, request: &GenRequest) -> Result<Generated, String> {
    let api = request.opt("api").unwrap_or(API).trim_end_matches('/');
    let model = request.opt("model").unwrap_or(VIDEO_MODEL);
    let body = video_body(request, model)?;
    let submitted = http
        .send(
            &Request::post(format!("{api}/videos"))
                .bearer(key)
                .json(&body),
        )
        .map_err(|e| e.to_string())?;
    if !submitted.ok() {
        return Err(format!(
            "OpenRouter ({model}): HTTP {} {}",
            submitted.status,
            said(&submitted)
        ));
    }
    let job = submitted.json();
    let id = job
        .get("id")
        .and_then(Value::as_str)
        .ok_or("OpenRouter returned no video job id")?
        .to_owned();
    // `polling_url` is absolute in some answers and a path in others.
    let poll = match job.get("polling_url").and_then(Value::as_str) {
        Some(u) if u.starts_with("http") => u.to_owned(),
        Some(u) if u.starts_with('/') => format!("{}{u}", origin(api)),
        _ => format!("{api}/videos/{id}"),
    };
    let started = Instant::now();
    let done = loop {
        let polled = http
            .send(&Request::get(&poll).bearer(key))
            .map_err(|e| e.to_string())?;
        let body = polled.json();
        match body.get("status").and_then(Value::as_str) {
            Some("completed") => break body,
            Some(status @ ("failed" | "cancelled" | "expired")) => {
                let why = body.get("error").and_then(Value::as_str).unwrap_or(status);
                return Err(format!("OpenRouter ({model}): {why}"));
            }
            _ if !polled.ok() && polled.status != 429 => {
                return Err(format!(
                    "OpenRouter video job {id}: HTTP {} {}",
                    polled.status,
                    said(&polled)
                ));
            }
            _ if started.elapsed() > TIMEOUT => {
                return Err(format!(
                    "OpenRouter video job {id} is still running after 30 min"
                ));
            }
            _ => std::thread::sleep(POLL),
        }
    };
    let clip = http
        .send(&Request::get(format!("{api}/videos/{id}/content?index=0")).bearer(key))
        .map_err(|e| e.to_string())?;
    if !clip.ok() {
        return Err(format!(
            "OpenRouter video download: HTTP {} {}",
            clip.status,
            said(&clip)
        ));
    }
    let cost = done.pointer("/usage/cost").and_then(Value::as_f64);
    Ok(Generated {
        bytes: clip.body,
        ext: "mp4",
        charge: Charge {
            usd: cost.unwrap_or(0.0),
            estimated: cost.is_none(),
            detail: match cost {
                Some(_) => format!("video {model}"),
                None => format!("video {model} · cost not reported"),
            },
        },
    })
}

/// `https://host` of an API base.
fn origin(api: &str) -> &str {
    let after = api.find("://").map_or(0, |i| i + 3);
    api[after..].find('/').map_or(api, |i| &api[..after + i])
}

#[cfg(test)]
mod tests {
    use mosim_build::publish::http::{Body, Recorded};

    use super::*;

    #[test]
    fn asks_for_a_picture_and_reads_the_measured_cost() {
        let http = Recorded::new();
        let png = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nxx");
        http.on(
            "POST",
            &format!("{API}/chat/completions"),
            200,
            &json!({
                "choices": [{ "message": { "images": [
                    { "type": "image_url", "image_url": { "url": format!("data:image/png;base64,{png}") } }
                ] } }],
                "usage": { "cost": 0.039 }
            }),
        );
        let request = GenRequest {
            kind: "image".into(),
            prompt: "a blue slime".into(),
            ..GenRequest::default()
        };
        let out = OpenRouter
            .generate(&http, "k", &request, &BTreeMap::new())
            .unwrap();
        assert_eq!(out.ext, "png");
        assert!((out.charge.usd - 0.039).abs() < 1e-12);
        assert!(!out.charge.estimated);
        let sent = http.requests.lock().unwrap();
        let Body::Bytes(b) = &sent[0].body else {
            panic!("no body")
        };
        let v: Value = serde_json::from_slice(b).unwrap();
        assert_eq!(v["modalities"], json!(["image", "text"]));
        assert_eq!(v["messages"][0]["content"][0]["text"], "a blue slime");
    }

    #[test]
    fn makes_a_video_job_polls_it_and_downloads_the_clip() {
        let http = Recorded::new();
        http.on(
            "POST",
            &format!("{API}/videos"),
            202,
            &json!({ "id": "vid-1", "polling_url": "/api/v1/videos/vid-1", "status": "pending" }),
        );
        http.on(
            "GET",
            &format!("{API}/videos/vid-1"),
            200,
            &json!({ "id": "vid-1", "status": "completed", "usage": { "cost": 0.5, "is_byok": false } }),
        );
        http.on(
            "GET",
            &format!("{API}/videos/vid-1/content"),
            200,
            &json!("mp4"),
        );
        let request = GenRequest {
            kind: "video".into(),
            prompt: "a slime hops".into(),
            seconds: Some(4.0),
            options: [
                ("model".to_owned(), "google/veo-3.1".to_owned()),
                ("ratio".to_owned(), "9:16".to_owned()),
                ("audio".to_owned(), "false".to_owned()),
            ]
            .into(),
            ..GenRequest::default()
        };
        let out = OpenRouter
            .generate(&http, "k", &request, &BTreeMap::new())
            .unwrap();
        assert_eq!(out.ext, "mp4");
        assert!((out.charge.usd - 0.5).abs() < 1e-12);
        assert!(!out.charge.estimated);
        let sent = http.requests.lock().unwrap();
        let Body::Bytes(b) = &sent[0].body else {
            panic!("no body")
        };
        let v: Value = serde_json::from_slice(b).unwrap();
        assert_eq!(v["model"], "google/veo-3.1");
        assert_eq!(v["duration"], 4);
        assert_eq!(v["aspect_ratio"], "9:16");
        assert_eq!(v["generate_audio"], false);
        drop(sent);
        assert_eq!(
            http.calls()[1..],
            [
                format!("GET {API}/videos/vid-1"),
                format!("GET {API}/videos/vid-1/content?index=0"),
            ]
        );
    }

    #[test]
    fn a_failed_video_job_says_why() {
        let http = Recorded::new();
        http.on(
            "POST",
            &format!("{API}/videos"),
            202,
            &json!({ "id": "vid-2" }),
        );
        http.on(
            "GET",
            &format!("{API}/videos/vid-2"),
            200,
            &json!({ "status": "failed", "error": "Generated video rejected by content moderation." }),
        );
        let request = GenRequest {
            kind: "video".into(),
            prompt: "x".into(),
            ..GenRequest::default()
        };
        let err = OpenRouter
            .generate(&http, "k", &request, &BTreeMap::new())
            .unwrap_err();
        assert!(err.contains("content moderation"), "{err}");
    }

    #[test]
    fn lists_video_models_with_what_they_take() {
        let http = Recorded::new();
        http.on(
            "GET",
            &format!("{API}/videos/models"),
            200,
            &json!({ "data": [{
                "id": "google/veo-3.1", "name": "Veo 3.1",
                "supported_durations": [4, 6, 8],
                "supported_resolutions": ["720p", "1080p"],
                "supported_aspect_ratios": ["16:9", "9:16"],
                "supported_frame_images": ["first_frame", "last_frame"],
            }, { "id": "x/bare" }] }),
        );
        let models = OpenRouter.models(&http, Some("k"), "video").unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].name, "Veo 3.1");
        assert_eq!(models[0].durations, [4, 6, 8]);
        assert!(models[0].first_frame);
        assert_eq!(models[1].name, "x/bare");
        assert_eq!(OpenRouter.models(&http, None, "image").unwrap(), Vec::new());
        assert_eq!(origin(API), "https://openrouter.ai");
    }
}
