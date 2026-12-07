//! Signing in to store APIs: Google's service accounts (an RS256 JWT traded for an access token)
//! and App Store Connect API keys (an ES256 JWT used as the token). Keys are PKCS#8 PEM, as both
//! consoles download them.

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use ring::signature;
use serde_json::{Value, json};

use super::http::{Http, Request};
use crate::{Error, Result, now_ms};

fn b64url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// The DER inside a PEM block (`-----BEGIN PRIVATE KEY-----`).
pub fn pem_der(pem: &str) -> Result<Vec<u8>> {
    let body: String = pem
        .lines()
        .map(str::trim)
        .filter(|l| !l.starts_with("-----") && !l.is_empty())
        .collect();
    STANDARD
        .decode(body.as_bytes())
        .map_err(|e| Error::Invalid(format!("the private key isn't PEM: {e}")))
}

fn now_s() -> u64 {
    now_ms() / 1000
}

/// A JWT signed with RS256 (Google) from a PKCS#8 RSA key.
pub fn jwt_rs256(claims: &Value, pem: &str) -> Result<String> {
    let key = signature::RsaKeyPair::from_pkcs8(&pem_der(pem)?)
        .map_err(|e| Error::Invalid(format!("the service account key isn't an RSA key: {e}")))?;
    let head = b64url(
        json!({ "alg": "RS256", "typ": "JWT" })
            .to_string()
            .as_bytes(),
    );
    let body = b64url(claims.to_string().as_bytes());
    let input = format!("{head}.{body}");
    let mut sig = vec![0u8; key.public().modulus_len()];
    key.sign(
        &signature::RSA_PKCS1_SHA256,
        &ring::rand::SystemRandom::new(),
        input.as_bytes(),
        &mut sig,
    )
    .map_err(|_| Error::Invalid("couldn't sign with the service account key".into()))?;
    Ok(format!("{input}.{}", b64url(&sig)))
}

/// A JWT signed with ES256 (App Store Connect) from a PKCS#8 P-256 key (`AuthKey_X.p8`).
pub fn jwt_es256(header_extra: &Value, claims: &Value, pem: &str) -> Result<String> {
    let rng = ring::rand::SystemRandom::new();
    let key = signature::EcdsaKeyPair::from_pkcs8(
        &signature::ECDSA_P256_SHA256_FIXED_SIGNING,
        &pem_der(pem)?,
        &rng,
    )
    .map_err(|e| Error::Invalid(format!("the API key isn't a P-256 key: {e}")))?;
    let mut header = json!({ "alg": "ES256", "typ": "JWT" });
    if let (Some(h), Some(extra)) = (header.as_object_mut(), header_extra.as_object()) {
        h.extend(extra.clone());
    }
    let input = format!(
        "{}.{}",
        b64url(header.to_string().as_bytes()),
        b64url(claims.to_string().as_bytes())
    );
    let sig = key
        .sign(&rng, input.as_bytes())
        .map_err(|_| Error::Invalid("couldn't sign with the API key".into()))?;
    Ok(format!("{input}.{}", b64url(sig.as_ref())))
}

/// A Google access token for `scope` from a service account's JSON.
pub fn google_token(http: &dyn Http, service_account: &str, scope: &str) -> Result<String> {
    let sa: Value = serde_json::from_str(service_account)
        .map_err(|e| Error::Invalid(format!("the service account isn't JSON: {e}")))?;
    let email = sa["client_email"]
        .as_str()
        .ok_or_else(|| Error::Invalid("the service account has no client_email".into()))?;
    let key = sa["private_key"]
        .as_str()
        .ok_or_else(|| Error::Invalid("the service account has no private_key".into()))?;
    let aud = sa["token_uri"]
        .as_str()
        .unwrap_or("https://oauth2.googleapis.com/token");
    let iat = now_s();
    let jwt = jwt_rs256(
        &json!({ "iss": email, "scope": scope, "aud": aud, "iat": iat, "exp": iat + 3600 }),
        key,
    )?;
    let res = http.send(&Request::post(aud).form(&[
        ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
        ("assertion", &jwt),
    ]))?;
    let body = res.expect_json("Google sign-in")?;
    body["access_token"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| Error::Invalid("Google sign-in gave no access token".into()))
}

/// An App Store Connect API token (valid 20 minutes) from the account's key id, issuer and
/// `.p8` key.
pub fn appstore_token(key_id: &str, issuer: &str, p8: &str) -> Result<String> {
    let iat = now_s();
    jwt_es256(
        &json!({ "kid": key_id }),
        &json!({ "iss": issuer, "iat": iat, "exp": iat + 1200, "aud": "appstoreconnect-v1" }),
        p8,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pem(label: &str, der: &[u8]) -> String {
        format!(
            "-----BEGIN {label}-----\n{}\n-----END {label}-----\n",
            STANDARD.encode(der)
        )
    }

    #[test]
    fn es256_tokens_verify() {
        let rng = ring::rand::SystemRandom::new();
        let pkcs8 = signature::EcdsaKeyPair::generate_pkcs8(
            &signature::ECDSA_P256_SHA256_FIXED_SIGNING,
            &rng,
        )
        .unwrap();
        let key_pem = pem("PRIVATE KEY", pkcs8.as_ref());
        let token = appstore_token("ABC123", "issuer-1", &key_pem).unwrap();
        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 3);
        let header: Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[0]).unwrap()).unwrap();
        assert_eq!(header["kid"], "ABC123");
        assert_eq!(header["alg"], "ES256");
        let pair = signature::EcdsaKeyPair::from_pkcs8(
            &signature::ECDSA_P256_SHA256_FIXED_SIGNING,
            pkcs8.as_ref(),
            &rng,
        )
        .unwrap();
        let public = signature::UnparsedPublicKey::new(
            &signature::ECDSA_P256_SHA256_FIXED,
            ring::signature::KeyPair::public_key(&pair).as_ref(),
        );
        public
            .verify(
                format!("{}.{}", parts[0], parts[1]).as_bytes(),
                &URL_SAFE_NO_PAD.decode(parts[2]).unwrap(),
            )
            .unwrap();
    }
}
