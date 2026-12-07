//! Seedance video on BytePlus ModelArk: create a generation task, poll it, download the video.
//! It bills by token; the finished task reports `usage.completion_tokens`, priced at
//! `seedance.<model>` USD per million tokens. A failed task costs nothing.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::time::{Duration, Instant};

use base64::Engine as _;
use mosim_build::publish::http::{Http, Request};
use serde_json::{Value, json};

use super::{Charge, GenRequest, Generated, Provider, rate, said};

pub struct Seedance;

const API: &str = "https://ark.ap-southeast.bytepluses.com/api/v3";
const MODEL: &str = "seedance-1-0-pro-250528";
const POLL: Duration = Duration::from_secs(5);
const TIMEOUT: Duration = Duration::from_secs(20 * 60);

/// USD per million tokens when Settings has no rate for the model (BytePlus list prices).
fn default_rate(model: &str) -> f64 {
    if model.contains("2-5") {
        10.7
    } else if model.contains("2-0") {
        7.0
    } else if model.contains("lite") {
        1.8
    } else if model.contains("fast") {
        1.0
    } else {
        2.5
    }
}

impl Provider for Seedance {
    fn id(&self) -> &'static str {
        "seedance"
    }

    fn label(&self) -> &'static str {
        "Seedance"
    }

    fn default_model(&self, _kind: &str) -> &'static str {
        MODEL
    }

    fn kinds(&self) -> &'static [&'static str] {
        &["video"]
    }

    #[allow(clippy::cast_precision_loss)]
    fn generate(
        &self,
        http: &dyn Http,
        key: &str,
        request: &GenRequest,
        rates: &BTreeMap<String, f64>,
    ) -> Result<Generated, String> {
        let api = request.opt("api").unwrap_or(API).trim_end_matches('/');
        let model = request.opt("model").unwrap_or(MODEL);
        let mut text = request.prompt.trim().to_owned();
        if let Some(s) = request.seconds.filter(|s| *s > 0.0) {
            let _ = write!(text, " --duration {}", s.round());
        }
        for flag in ["resolution", "ratio", "fps", "seed"] {
            if let Some(v) = request.opt(flag) {
                let _ = write!(text, " --{flag} {v}");
            }
        }
        let mut content = vec![json!({ "type": "text", "text": text })];
        if let Some(image) = &request.image {
            let bytes =
                std::fs::read(image).map_err(|e| format!("can't read {}: {e}", image.display()))?;
            let mime = match image.extension().and_then(|e| e.to_str()) {
                Some("jpg" | "jpeg") => "image/jpeg",
                Some("webp") => "image/webp",
                _ => "image/png",
            };
            let data = base64::engine::general_purpose::STANDARD.encode(bytes);
            content.push(json!({
                "type": "image_url",
                "image_url": { "url": format!("data:{mime};base64,{data}") },
                "role": "first_frame",
            }));
        }
        let created = http
            .send(
                &Request::post(format!("{api}/contents/generations/tasks"))
                    .bearer(key)
                    .json(&json!({ "model": model, "content": content })),
            )
            .map_err(|e| e.to_string())?;
        if !created.ok() {
            return Err(format!(
                "Seedance: HTTP {} {}",
                created.status,
                said(&created)
            ));
        }
        let task = created
            .json()
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or("Seedance returned no task id")?;
        let started = Instant::now();
        let done = loop {
            let polled = http
                .send(&Request::get(format!("{api}/contents/generations/tasks/{task}")).bearer(key))
                .map_err(|e| e.to_string())?;
            let body = polled.json();
            match body.get("status").and_then(Value::as_str) {
                Some("succeeded") => break body,
                Some("failed" | "cancelled" | "expired") => {
                    let why = body
                        .pointer("/error/message")
                        .and_then(Value::as_str)
                        .unwrap_or("the task failed");
                    return Err(format!("Seedance: {why} (no charge)"));
                }
                _ if !polled.ok() => {
                    return Err(format!(
                        "Seedance: HTTP {} {}",
                        polled.status,
                        said(&polled)
                    ));
                }
                _ if started.elapsed() > TIMEOUT => {
                    return Err(format!(
                        "Seedance task {task} is still running after 20 min"
                    ));
                }
                _ => std::thread::sleep(POLL),
            }
        };
        let url = done
            .pointer("/content/video_url")
            .and_then(Value::as_str)
            .ok_or("Seedance finished without a video URL")?;
        let video = http.send(&Request::get(url)).map_err(|e| e.to_string())?;
        if !video.ok() {
            return Err(format!("Seedance video download: HTTP {}", video.status));
        }
        let tokens = done
            .pointer("/usage/completion_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let per_million = rate(rates, &format!("seedance.{model}"), default_rate(model));
        Ok(Generated {
            bytes: video.body,
            ext: "mp4",
            charge: Charge {
                usd: tokens as f64 / 1_000_000.0 * per_million,
                estimated: true,
                detail: format!("video {model} · {tokens} tokens"),
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use mosim_build::publish::http::Recorded;

    use super::*;

    #[test]
    fn creates_polls_and_prices_a_task() {
        let http = Recorded::new();
        http.on(
            "POST",
            &format!("{API}/contents/generations/tasks"),
            200,
            &json!({ "id": "cgt-1" }),
        );
        http.on(
            "GET",
            &format!("{API}/contents/generations/tasks/cgt-1"),
            200,
            &json!({
                "id": "cgt-1", "status": "succeeded",
                "content": { "video_url": "https://cdn.test/v.mp4" },
                "usage": { "completion_tokens": 246_840 },
            }),
        );
        http.on("GET", "https://cdn.test/v.mp4", 200, &json!("mp4"));
        let request = GenRequest {
            kind: "video".into(),
            prompt: "a slime hops".into(),
            seconds: Some(5.0),
            options: [("resolution".to_owned(), "720p".to_owned())].into(),
            ..GenRequest::default()
        };
        let out = Seedance
            .generate(&http, "k", &request, &BTreeMap::new())
            .unwrap();
        assert!((out.charge.usd - 0.246_84 * 2.5).abs() < 1e-9);
        assert_eq!(out.ext, "mp4");
        let sent = http.requests.lock().unwrap();
        let body: Value = match &sent[0].body {
            mosim_build::publish::http::Body::Bytes(b) => serde_json::from_slice(b).unwrap(),
            other => panic!("{other:?}"),
        };
        assert_eq!(
            body["content"][0]["text"],
            "a slime hops --duration 5 --resolution 720p"
        );
        assert!(
            sent[0]
                .headers
                .contains(&("Authorization".into(), "Bearer k".into()))
        );
    }
}
