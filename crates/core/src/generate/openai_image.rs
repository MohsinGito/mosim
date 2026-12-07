//! Pictures from `OpenAI`'s image models (`gpt-image-1` and kin): made from words
//! (`/images/generations`), or changed from a picture with an optional mask (`/images/edits`).
//! The service reports the tokens it used (`usage`): text in, pictures in, picture out, each
//! priced at `openai.<model>.text` / `.image` / `.output` USD per million tokens (`OpenAI`'s list
//! prices by default). The key is the same `openai` key Codex uses.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::Path;

use base64::Engine as _;
use mosim_build::publish::http::{Body, Http, Request};
use serde_json::{Value, json};

use super::{Charge, GenRequest, Generated, Provider, rate, said};

pub struct OpenAiImage;

const API: &str = "https://api.openai.com/v1";
const MODEL: &str = "gpt-image-1";

/// List prices, USD per million tokens: (text in, picture in, picture out).
fn default_rates(model: &str) -> (f64, f64, f64) {
    if model.contains("mini") {
        (2.0, 2.5, 8.0)
    } else {
        (5.0, 10.0, 40.0)
    }
}

fn mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        _ => "image/png",
    }
}

/// A `multipart/form-data` body: text fields, then files `(field, file name, type, bytes)`.
fn multipart(
    fields: &[(&str, &str)],
    files: &[(&str, String, &str, Vec<u8>)],
) -> (String, Vec<u8>) {
    let boundary = format!("mosim{:x}", mosim_engine::util::now_ms());
    let mut out = Vec::new();
    for (k, v) in fields {
        let mut head = String::new();
        let _ = write!(
            head,
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n"
        );
        out.extend_from_slice(head.as_bytes());
    }
    for (field, name, kind, bytes) in files {
        let head = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{name}\"\r\nContent-Type: {kind}\r\n\r\n"
        );
        out.extend_from_slice(head.as_bytes());
        out.extend_from_slice(bytes);
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    (boundary, out)
}

/// `OpenAI`'s mask has the opposite sense: see-through is what changes. Ours is opaque = change.
fn flip_mask(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut m = mosim_engine::rig::png::decode(bytes).map_err(|e| e.to_string())?;
    for p in m.data.chunks_exact_mut(4) {
        p[3] = 255 - p[3];
    }
    mosim_engine::rig::png::encode(&m).map_err(|e| e.to_string())
}

impl Provider for OpenAiImage {
    fn id(&self) -> &'static str {
        "openai-image"
    }

    fn key(&self) -> &'static str {
        "openai"
    }

    fn shares_key(&self) -> bool {
        true
    }

    fn label(&self) -> &'static str {
        "OpenAI"
    }

    fn default_model(&self, _kind: &str) -> &'static str {
        MODEL
    }

    fn kinds(&self) -> &'static [&'static str] {
        &["image"]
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
        // A shape (`ratio`) picks the closest size the image models take.
        let size = request.opt("size").unwrap_or(match request.opt("ratio") {
            Some("16:9" | "3:2" | "4:3") => "1536x1024",
            Some("9:16" | "2:3" | "3:4") => "1024x1536",
            Some("1:1") => "1024x1024",
            _ => "auto",
        });
        let background = request.opt("background").unwrap_or("auto");
        let prompt = request.prompt.trim();
        let sent = match &request.image {
            None => Request::post(format!("{api}/images/generations"))
                .bearer(key)
                .json(&json!({
                    "model": model,
                    "prompt": prompt,
                    "n": 1,
                    "size": size,
                    "background": background,
                    "output_format": "png",
                })),
            Some(image) => {
                let bytes = std::fs::read(image)
                    .map_err(|e| format!("can't read {}: {e}", image.display()))?;
                let mut files = vec![("image", "input".to_owned(), mime(image), bytes)];
                if let Some(mask) = &request.mask {
                    let m = std::fs::read(mask)
                        .map_err(|e| format!("can't read {}: {e}", mask.display()))?;
                    files.push(("mask", "mask.png".to_owned(), "image/png", flip_mask(&m)?));
                }
                let (boundary, body) = multipart(
                    &[
                        ("model", model),
                        ("prompt", prompt),
                        ("size", size),
                        ("background", background),
                        ("output_format", "png"),
                    ],
                    &files,
                );
                let mut r = Request::post(format!("{api}/images/edits"))
                    .bearer(key)
                    .header(
                        "Content-Type",
                        format!("multipart/form-data; boundary={boundary}"),
                    );
                r.body = Body::Bytes(body);
                r
            }
        };
        let response = http.send(&sent).map_err(|e| e.to_string())?;
        if !response.ok() {
            return Err(format!(
                "OpenAI: HTTP {} {}",
                response.status,
                said(&response)
            ));
        }
        let body = response.json();
        let data = body
            .pointer("/data/0/b64_json")
            .and_then(Value::as_str)
            .ok_or("OpenAI returned no picture")?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| "OpenAI's picture isn't base64".to_owned())?;
        let count = |p: &str| body.pointer(p).and_then(Value::as_u64).unwrap_or(0);
        let text = count("/usage/input_tokens_details/text_tokens");
        let pics = count("/usage/input_tokens_details/image_tokens");
        let out = count("/usage/output_tokens");
        let (dt, di, dout) = default_rates(model);
        let usd = (text as f64 * rate(rates, &format!("openai.{model}.text"), dt)
            + pics as f64 * rate(rates, &format!("openai.{model}.image"), di)
            + out as f64 * rate(rates, &format!("openai.{model}.output"), dout))
            / 1_000_000.0;
        Ok(Generated {
            bytes,
            ext: "png",
            charge: Charge {
                usd,
                estimated: true,
                detail: format!("image {model} · {} tokens", text + pics + out),
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use mosim_build::publish::http::Recorded;

    use super::*;

    #[test]
    fn makes_from_words_and_prices_the_tokens() {
        let http = Recorded::new();
        let png = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nxx");
        http.on(
            "POST",
            &format!("{API}/images/generations"),
            200,
            &json!({
                "data": [{ "b64_json": png }],
                "usage": {
                    "input_tokens": 50, "output_tokens": 1_000_000,
                    "input_tokens_details": { "text_tokens": 50, "image_tokens": 0 }
                }
            }),
        );
        let request = GenRequest {
            kind: "image".into(),
            prompt: "a red gem".into(),
            ..GenRequest::default()
        };
        let out = OpenAiImage
            .generate(&http, "k", &request, &BTreeMap::new())
            .unwrap();
        assert!(out.bytes.starts_with(b"\x89PNG"));
        assert!((out.charge.usd - (40.0 + 50.0 * 5.0 / 1e6)).abs() < 1e-9);
        assert!(out.charge.estimated);
    }

    #[test]
    fn edits_send_the_picture_and_a_flipped_mask() {
        let dir = tempfile::tempdir().unwrap();
        let pic = mosim_engine::rig::png::Bitmap::blank(2, 1);
        let mut mask = pic.clone();
        mask.data[3] = 255; // first pixel: change
        let (ip, mp) = (dir.path().join("in.png"), dir.path().join("mask.png"));
        std::fs::write(&ip, mosim_engine::rig::png::encode(&pic).unwrap()).unwrap();
        std::fs::write(&mp, mosim_engine::rig::png::encode(&mask).unwrap()).unwrap();
        let http = Recorded::new();
        let png = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nxx");
        http.on(
            "POST",
            &format!("{API}/images/edits"),
            200,
            &json!({ "data": [{ "b64_json": png }] }),
        );
        let request = GenRequest {
            kind: "image".into(),
            prompt: "fill it".into(),
            image: Some(ip),
            mask: Some(mp),
            ..GenRequest::default()
        };
        OpenAiImage
            .generate(&http, "k", &request, &BTreeMap::new())
            .unwrap();
        let sent = http.requests.lock().unwrap();
        let Body::Bytes(body) = &sent[0].body else {
            panic!("no body")
        };
        let text = String::from_utf8_lossy(body);
        assert!(text.contains("name=\"image\"; filename=\"input\""));
        assert!(text.contains("name=\"mask\""));
        assert!(text.contains("fill it"));
        // The flipped mask: the pixel to change is see-through.
        let start = body
            .windows(8)
            .rposition(|w| w == b"\x89PNG\r\n\x1a\n")
            .unwrap();
        let m = mosim_engine::rig::png::decode(&body[start..]).unwrap();
        assert_eq!((m.data[3], m.data[7]), (0, 255));
    }
}
