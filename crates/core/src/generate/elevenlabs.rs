//! ElevenLabs: sound effects, music and voice. It bills in plan credits, so a call is priced
//! from the credits it used (the account's `character_count` before and after, which is what
//! the plan is charged) times `elevenlabs.credit` USD. When the count can't be read (a key
//! without user access, or another call landing at the same time) the credits are estimated
//! from ElevenLabs' published rates.

use std::collections::BTreeMap;

use mosim_build::publish::http::{Http, Request};
use serde_json::{Value, json};

use super::{Charge, GenRequest, Generated, Provider, rate, said};

pub struct ElevenLabs;

const API: &str = "https://api.elevenlabs.io/v1";
/// Creator plan: $22 a month for 121,000 credits.
const CREDIT_USD: f64 = 22.0 / 121_000.0;
/// What we ask for, so a file's length follows from its size (16,000 bytes a second).
const FORMAT: &str = "mp3_44100_128";
const DEFAULT_VOICE: &str = "21m00Tcm4TlvDq8ikWAM";

/// The account's used credits, when the key may read them.
fn used_credits(http: &dyn Http, key: &str) -> Option<u64> {
    let response = http
        .send(&Request::get(format!("{API}/user/subscription")).header("xi-api-key", key))
        .ok()?;
    response
        .ok()
        .then(|| {
            response
                .json()
                .get("character_count")
                .and_then(Value::as_u64)
        })
        .flatten()
}

#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
impl Provider for ElevenLabs {
    fn id(&self) -> &'static str {
        "elevenlabs"
    }

    fn label(&self) -> &'static str {
        "ElevenLabs"
    }

    fn kinds(&self) -> &'static [&'static str] {
        &["sfx", "music", "voice"]
    }

    fn generate(
        &self,
        http: &dyn Http,
        key: &str,
        request: &GenRequest,
        rates: &BTreeMap<String, f64>,
    ) -> Result<Generated, String> {
        let seconds = request.seconds.filter(|s| *s > 0.0);
        let (url, body) = match request.kind.as_str() {
            "sfx" => {
                let mut body = json!({ "text": request.prompt });
                if let Some(s) = seconds {
                    body["duration_seconds"] = json!(s.clamp(0.5, 30.0));
                }
                if request.opt("loop") == Some("true") {
                    body["loop"] = json!(true);
                }
                (
                    format!("{API}/sound-generation?output_format={FORMAT}"),
                    body,
                )
            }
            "music" => {
                let mut body = json!({ "prompt": request.prompt });
                if let Some(s) = seconds {
                    body["music_length_ms"] = json!(((s * 1000.0) as u64).clamp(3_000, 600_000));
                }
                if request.opt("instrumental") == Some("true") {
                    body["force_instrumental"] = json!(true);
                }
                (format!("{API}/music?output_format={FORMAT}"), body)
            }
            "voice" => {
                let voice = request.opt("voice").unwrap_or(DEFAULT_VOICE);
                let model = request.opt("model").unwrap_or("eleven_multilingual_v2");
                (
                    format!("{API}/text-to-speech/{voice}?output_format={FORMAT}"),
                    json!({ "text": request.prompt, "model_id": model }),
                )
            }
            other => return Err(format!("ElevenLabs doesn't make {other}")),
        };
        let before = used_credits(http, key);
        let response = http
            .send(&Request::post(url).header("xi-api-key", key).json(&body))
            .map_err(|e| e.to_string())?;
        if !response.ok() {
            return Err(format!(
                "ElevenLabs: HTTP {} {}",
                response.status,
                said(&response)
            ));
        }
        let length = seconds.unwrap_or(response.body.len() as f64 / 16_000.0);
        // Published API rates: sound effects 20 credits a second (100 when the length is
        // left to the model), music about 900 a minute, speech 1 a character (half on Flash
        // and Turbo).
        let estimate = match request.kind.as_str() {
            "sfx" => seconds.map_or(100.0, |s| (s.clamp(0.5, 30.0) * 20.0).ceil()),
            "music" => (length / 60.0 * 900.0).ceil(),
            _ => {
                let chars = request.prompt.chars().count() as f64;
                let model = request.opt("model").unwrap_or("");
                if model.contains("flash") || model.contains("turbo") {
                    (chars / 2.0).ceil()
                } else {
                    chars
                }
            }
        };
        let header = response
            .header("character-cost")
            .and_then(|v| v.trim().parse::<f64>().ok());
        let counted = match (before, used_credits(http, key)) {
            // Another call can land in between: trust the difference only near the estimate.
            (Some(b), Some(a)) if a > b && ((a - b) as f64) <= estimate * 3.0 + 100.0 => {
                Some((a - b) as f64)
            }
            _ => None,
        };
        let credits = header.or(counted).unwrap_or(estimate);
        let usd = credits * rate(rates, "elevenlabs.credit", CREDIT_USD);
        let what = match request.kind.as_str() {
            "voice" => format!("voice {} chars", request.prompt.chars().count()),
            kind => format!("{kind} {length:.0}s"),
        };
        Ok(Generated {
            bytes: response.body,
            ext: "mp3",
            charge: Charge {
                usd,
                estimated: true,
                detail: format!(
                    "{what} · {credits:.0} credits{}",
                    if header.or(counted).is_some() {
                        ""
                    } else {
                        " (est.)"
                    }
                ),
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use mosim_build::publish::http::{Recorded, Response};

    use super::*;

    /// Answers the credit count from a list, in order; everything else from `inner`.
    struct Credits {
        counts: Mutex<Vec<u64>>,
        inner: Recorded,
    }

    impl Http for Credits {
        fn send(&self, request: &Request) -> mosim_build::Result<Response> {
            if request.url.ends_with("/user/subscription") {
                let n = self.counts.lock().unwrap().remove(0);
                return Ok(Response {
                    status: 200,
                    body: json!({ "character_count": n }).to_string().into_bytes(),
                    headers: Vec::new(),
                });
            }
            self.inner.send(request)
        }
    }

    #[test]
    fn prices_from_the_credits_used() {
        let http = Credits {
            counts: Mutex::new(vec![1_000, 1_040]),
            inner: Recorded::new(),
        };
        http.inner.on(
            "POST",
            "https://api.elevenlabs.io/v1/sound-generation",
            200,
            &json!("mp3"),
        );
        let request = GenRequest {
            kind: "sfx".into(),
            prompt: "a coin".into(),
            seconds: Some(2.0),
            ..GenRequest::default()
        };
        let mut rates = BTreeMap::new();
        rates.insert("elevenlabs.credit".to_owned(), 0.001);
        let out = ElevenLabs.generate(&http, "k", &request, &rates).unwrap();
        assert!((out.charge.usd - 0.04).abs() < 1e-9);
        assert_eq!(out.charge.detail, "sfx 2s · 40 credits");
        let sent = http.inner.requests.lock().unwrap();
        assert!(sent[0].headers.contains(&("xi-api-key".into(), "k".into())));
    }
}
