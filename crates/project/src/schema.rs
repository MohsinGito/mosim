//! JSON Schemas shipped with Mosim (`schemas/` at the repo root), compiled once.

use std::collections::HashMap;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

macro_rules! schemas {
    ($($name:literal),* $(,)?) => {
        /// `(name, source)` for every embedded schema.
        pub const SCHEMAS: &[(&str, &str)] = &[
            $(($name, include_str!(concat!(
                env!("CARGO_MANIFEST_DIR"), "/../../schemas/", $name, ".schema.json"
            )))),*
        ];
    };
}

schemas![
    "project",
    "tokens",
    "slices",
    "actor",
    "states",
    "scene",
    "feel",
    "feel-profile",
    "flows",
    "character",
    "body",
    "move",
    "rig",
    "audio-events",
    "audio-buses",
    "monetization",
    "goldens",
    "roadmap",
    "section",
    "view",
    "assets",
    "sheets",
    "economy",
    "config",
    "feel-reference",
    "build-target",
    "build-publish",
    "store-listing",
    "retention",
    "retention-player",
    "plan-board",
    "phaser-props",
];

/// The public URL a schema is published under (and referenced by `$schema` in content files).
#[must_use]
pub fn schema_url(name: &str) -> String {
    format!("https://mosim.dev/schema/{name}.json")
}

/// One schema violation, located by JSON pointer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SchemaIssue {
    /// JSON pointer into the instance (`/root/children/2/rect`); empty for the root.
    pub pointer: String,
    pub message: String,
}

/// Resolves `https://mosim.dev/schema/<name>.json` to the embedded schema, never the network.
struct EmbeddedRetriever;

impl jsonschema::Retrieve for EmbeddedRetriever {
    fn retrieve(
        &self,
        uri: &jsonschema::Uri<String>,
    ) -> Result<Value, Box<dyn std::error::Error + Send + Sync>> {
        let name = uri
            .as_str()
            .strip_prefix("https://mosim.dev/schema/")
            .and_then(|rest| rest.strip_suffix(".json"))
            .ok_or_else(|| format!("unknown schema {}", uri.as_str()))?;
        let source = source(name).ok_or_else(|| format!("unknown schema {name}"))?;
        Ok(serde_json::from_str(source)?)
    }
}

struct Compiled {
    validators: HashMap<&'static str, jsonschema::Validator>,
}

fn compiled() -> &'static Compiled {
    static COMPILED: OnceLock<Compiled> = OnceLock::new();
    COMPILED.get_or_init(|| {
        let documents: Vec<(&'static str, Value)> = SCHEMAS
            .iter()
            .map(|(name, source)| {
                let value = serde_json::from_str(source)
                    .unwrap_or_else(|e| panic!("embedded schema {name} is invalid JSON: {e}"));
                (*name, value)
            })
            .collect();
        let validators = documents
            .iter()
            .map(|(name, schema)| {
                let validator = jsonschema::options()
                    .with_retriever(EmbeddedRetriever)
                    .build(schema)
                    .unwrap_or_else(|e| panic!("embedded schema {name} does not compile: {e}"));
                (*name, validator)
            })
            .collect();
        Compiled { validators }
    })
}

/// Compiles a schema a game wrote itself (an ops config's `<id>.schema.json`). It may `$ref`
/// Mosim's schemas by URL; nothing is fetched from the network.
pub fn compile_custom(schema: &Value) -> Result<jsonschema::Validator, String> {
    jsonschema::options()
        .with_retriever(EmbeddedRetriever)
        .build(schema)
        .map_err(|e| e.to_string())
}

/// Validates `instance` against a compiled custom schema.
#[must_use]
pub fn validate_with(validator: &jsonschema::Validator, instance: &Value) -> Vec<SchemaIssue> {
    validator
        .iter_errors(instance)
        .map(|error| SchemaIssue {
            pointer: error.instance_path().to_string(),
            message: error.to_string(),
        })
        .collect()
}

/// Validates `instance` against the named schema. Unknown schema names validate nothing.
#[must_use]
pub fn validate(schema: &str, instance: &Value) -> Vec<SchemaIssue> {
    let Some(validator) = compiled().validators.get(schema) else {
        return Vec::new();
    };
    validate_with(validator, instance)
}

/// The raw source of an embedded schema, for serving to editors.
#[must_use]
pub fn source(name: &str) -> Option<&'static str> {
    SCHEMAS.iter().find(|(n, _)| *n == name).map(|(_, s)| *s)
}

#[cfg(test)]
mod tests {

    use super::*;

    #[test]
    fn every_schema_compiles() {
        for (name, _) in SCHEMAS {
            assert!(compiled().validators.contains_key(name), "{name}");
        }
    }
}
