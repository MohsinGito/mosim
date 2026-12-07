//! Layout states (`ui/<id>.states.json`) and the `@repeat(n, path)` shorthand.
//!
//! A state value `"@repeat(8, default.items[0])"` stands for a list of 8 copies of the value at
//! `default.items[0]`, so a `long` state can fill a list without pasting the same item 8 times.
//! The path starts with a state name and walks keys with `.key`, `[i]` or `.i`.

use serde_json::{Map, Value};

/// The most copies one `@repeat` may make; larger counts are an error.
pub const MAX_REPEAT: usize = 500;

/// A `@repeat` that could not be expanded. Its value is left as written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepeatError {
    /// The state that holds it.
    pub state: String,
    /// Dotted path to the value inside that state (`items`).
    pub at: String,
    pub message: String,
}

/// Expands every `@repeat(...)` in `states` (the whole file object). Keys starting with `$` are
/// dropped. Paths resolve against the file as written, and a target that is itself a `@repeat`
/// is expanded too.
#[must_use]
pub fn expand(states: &Map<String, Value>) -> (Map<String, Value>, Vec<RepeatError>) {
    let mut errors = Vec::new();
    let mut out = Map::new();
    for (name, value) in states {
        if name.starts_with('$') {
            continue;
        }
        let mut cx = Expand {
            states,
            state: name,
            errors: &mut errors,
        };
        out.insert(name.clone(), cx.value(value, &mut String::new(), 0));
    }
    (out, errors)
}

struct Expand<'a> {
    states: &'a Map<String, Value>,
    state: &'a str,
    errors: &'a mut Vec<RepeatError>,
}

const MAX_DEPTH: usize = 16;

impl Expand<'_> {
    fn value(&mut self, value: &Value, at: &mut String, depth: usize) -> Value {
        match value {
            Value::String(s) => match parse_repeat(s) {
                None => value.clone(),
                Some(parsed) => match self.repeat(parsed, depth) {
                    Ok(v) => v,
                    Err(message) => {
                        self.errors.push(RepeatError {
                            state: self.state.to_owned(),
                            at: at.clone(),
                            message,
                        });
                        value.clone()
                    }
                },
            },
            Value::Array(list) => Value::Array(
                list.iter()
                    .enumerate()
                    .map(|(i, v)| self.child(v, at, &i.to_string(), depth))
                    .collect(),
            ),
            Value::Object(map) => Value::Object(
                map.iter()
                    .map(|(k, v)| (k.clone(), self.child(v, at, k, depth)))
                    .collect(),
            ),
            _ => value.clone(),
        }
    }

    fn child(&mut self, value: &Value, at: &mut String, key: &str, depth: usize) -> Value {
        let len = at.len();
        if !at.is_empty() {
            at.push('.');
        }
        at.push_str(key);
        let v = self.value(value, at, depth);
        at.truncate(len);
        v
    }

    fn repeat(
        &mut self,
        parsed: Result<(usize, &str), String>,
        depth: usize,
    ) -> Result<Value, String> {
        let (count, path) = parsed?;
        if depth >= MAX_DEPTH {
            return Err("@repeat nests too deep (a path points back at itself?)".into());
        }
        let target = lookup(self.states, path)
            .ok_or_else(|| format!("@repeat path {path:?} points at nothing"))?;
        // Errors inside the target belong to the `@repeat` that pulled it in.
        let mut inner = Vec::new();
        let item = Expand {
            states: self.states,
            state: self.state,
            errors: &mut inner,
        }
        .value(target, &mut path.to_owned(), depth + 1);
        match inner.into_iter().next() {
            Some(err) => Err(err.message),
            None => Ok(Value::Array(vec![item; count])),
        }
    }
}

/// `Some(Ok((n, path)))` for a well-formed `@repeat(n, path)`, `Some(Err)` for a malformed one,
/// `None` for any other string.
fn parse_repeat(s: &str) -> Option<Result<(usize, &str), String>> {
    let inner = s.strip_prefix("@repeat(")?;
    let Some(inner) = inner.strip_suffix(')') else {
        return Some(Err(format!("{s:?}: expected @repeat(n, path)")));
    };
    let Some((n, path)) = inner.split_once(',') else {
        return Some(Err(format!("{s:?}: expected @repeat(n, path)")));
    };
    let path = path.trim();
    let count = match n.trim().parse::<usize>() {
        Ok(c) if c <= MAX_REPEAT => c,
        Ok(_) => return Some(Err(format!("{s:?}: at most {MAX_REPEAT} copies"))),
        Err(_) => return Some(Err(format!("{s:?}: {:?} is not a count", n.trim()))),
    };
    if path.is_empty() {
        return Some(Err(format!("{s:?}: missing path")));
    }
    Some(Ok((count, path)))
}

/// Looks up `state.key[0].key` (or `state.key.0.key`) in the states file.
fn lookup<'v>(states: &'v Map<String, Value>, path: &str) -> Option<&'v Value> {
    let normalized = path.replace('[', ".").replace(']', "");
    let mut parts = normalized.split('.').filter(|p| !p.is_empty());
    let first = states.get(parts.next()?)?;
    parts.try_fold(first, |v, key| match v {
        Value::Array(list) => key.parse::<usize>().ok().and_then(|i| list.get(i)),
        Value::Object(map) => map.get(key),
        _ => None,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn obj(v: Value) -> Map<String, Value> {
        match v {
            Value::Object(map) => map,
            _ => panic!("not an object"),
        }
    }

    #[test]
    fn expands_chained_repeat() {
        let (out, errors) = expand(&obj(json!({
            "default": { "row": { "x": 1 } },
            "full": { "rows": "@repeat(2, default.row)" },
            "long": { "grid": "@repeat(2, full.rows)" }
        })));
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(
            out["long"]["grid"],
            json!([[{ "x": 1 }, { "x": 1 }], [{ "x": 1 }, { "x": 1 }]])
        );
    }
}
