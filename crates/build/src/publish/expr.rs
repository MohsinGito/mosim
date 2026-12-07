//! A pipeline's `when` conditions (`track == 'production' && rollout < 100`) and `{name}`
//! templates in step arguments. Small on purpose: names, strings, numbers, booleans,
//! comparisons, `!`, `&&`, `||` and parentheses.

use serde_json::{Map, Value};

/// Names every run has, before any `ask` or step adds its own.
pub const BUILT_IN: &[&str] = &[
    "target",
    "platform",
    "store",
    "version",
    "build",
    "commit",
    "date",
    "release.name",
    "release.notes",
];

/// A parsed condition.
#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Name(String),
    Lit(Value),
    Not(Box<Expr>),
    And(Box<Expr>, Box<Expr>),
    Or(Box<Expr>, Box<Expr>),
    Cmp(Box<Expr>, Op, Box<Expr>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Op {
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
}

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Name(String),
    Str(String),
    Num(f64),
    Op(&'static str),
    Open,
    Close,
}

fn lex(src: &str) -> Result<Vec<Tok>, String> {
    let chars: Vec<char> = src.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            i += 1;
        } else if c == '(' {
            out.push(Tok::Open);
            i += 1;
        } else if c == ')' {
            out.push(Tok::Close);
            i += 1;
        } else if c == '\'' || c == '"' {
            let end = chars[i + 1..]
                .iter()
                .position(|&d| d == c)
                .ok_or("a string isn't closed")?;
            out.push(Tok::Str(chars[i + 1..i + 1 + end].iter().collect()));
            i += end + 2;
        } else if c.is_ascii_digit()
            || (c == '-' && chars.get(i + 1).is_some_and(char::is_ascii_digit))
        {
            let start = i;
            i += 1;
            while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                i += 1;
            }
            let s: String = chars[start..i].iter().collect();
            out.push(Tok::Num(s.parse().map_err(|_| format!("bad number {s}"))?));
        } else if c.is_ascii_alphabetic() || c == '_' {
            let start = i;
            while i < chars.len()
                && (chars[i].is_ascii_alphanumeric() || matches!(chars[i], '_' | '.' | '-'))
            {
                i += 1;
            }
            out.push(Tok::Name(chars[start..i].iter().collect()));
        } else {
            let two: String = chars[i..chars.len().min(i + 2)].iter().collect();
            let op = ["==", "!=", "<=", ">=", "&&", "||"]
                .into_iter()
                .find(|o| two == *o);
            if let Some(op) = op {
                out.push(Tok::Op(op));
                i += 2;
            } else if let Some(op) = ["<", ">", "!"].into_iter().find(|o| o.starts_with(c)) {
                out.push(Tok::Op(op));
                i += 1;
            } else {
                return Err(format!("unexpected {c:?}"));
            }
        }
    }
    Ok(out)
}

struct Parser {
    toks: Vec<Tok>,
    at: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.at)
    }

    fn eat_op(&mut self, op: &'static str) -> bool {
        if self.peek() == Some(&Tok::Op(op)) {
            self.at += 1;
            true
        } else {
            false
        }
    }

    fn or(&mut self) -> Result<Expr, String> {
        let mut left = self.and()?;
        while self.eat_op("||") {
            left = Expr::Or(Box::new(left), Box::new(self.and()?));
        }
        Ok(left)
    }

    fn and(&mut self) -> Result<Expr, String> {
        let mut left = self.not()?;
        while self.eat_op("&&") {
            left = Expr::And(Box::new(left), Box::new(self.not()?));
        }
        Ok(left)
    }

    fn not(&mut self) -> Result<Expr, String> {
        if self.eat_op("!") {
            return Ok(Expr::Not(Box::new(self.not()?)));
        }
        self.cmp()
    }

    fn cmp(&mut self) -> Result<Expr, String> {
        let left = self.atom()?;
        for (s, op) in [
            ("==", Op::Eq),
            ("!=", Op::Ne),
            ("<=", Op::Le),
            (">=", Op::Ge),
            ("<", Op::Lt),
            (">", Op::Gt),
        ] {
            if self.eat_op(s) {
                return Ok(Expr::Cmp(Box::new(left), op, Box::new(self.atom()?)));
            }
        }
        Ok(left)
    }

    fn atom(&mut self) -> Result<Expr, String> {
        let tok = self.peek().cloned().ok_or("ends too early")?;
        self.at += 1;
        Ok(match tok {
            Tok::Open => {
                let e = self.or()?;
                if self.peek() != Some(&Tok::Close) {
                    return Err("a ( isn't closed".into());
                }
                self.at += 1;
                e
            }
            Tok::Str(s) => Expr::Lit(Value::String(s)),
            Tok::Num(n) => Expr::Lit(serde_json::json!(n)),
            Tok::Name(n) if n == "true" => Expr::Lit(Value::Bool(true)),
            Tok::Name(n) if n == "false" => Expr::Lit(Value::Bool(false)),
            Tok::Name(n) => Expr::Name(n),
            other => return Err(format!("unexpected {other:?}")),
        })
    }
}

/// Parses a condition.
pub fn parse(src: &str) -> Result<Expr, String> {
    let mut p = Parser {
        toks: lex(src)?,
        at: 0,
    };
    let e = p.or()?;
    if p.at != p.toks.len() {
        return Err(format!("unexpected {:?}", p.toks[p.at]));
    }
    Ok(e)
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

fn number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

impl Expr {
    /// The names it reads.
    #[must_use]
    pub fn names(&self) -> Vec<String> {
        match self {
            Self::Name(n) => vec![n.clone()],
            Self::Lit(_) => Vec::new(),
            Self::Not(e) => e.names(),
            Self::And(a, b) | Self::Or(a, b) | Self::Cmp(a, _, b) => {
                let mut v = a.names();
                v.extend(b.names());
                v
            }
        }
    }

    fn value(&self, vars: &Map<String, Value>) -> Value {
        match self {
            Self::Name(n) => vars.get(n).cloned().unwrap_or(Value::Null),
            Self::Lit(v) => v.clone(),
            other => Value::Bool(other.eval(vars)),
        }
    }

    /// Evaluates against the run's values (a missing name is `null`).
    #[must_use]
    pub fn eval(&self, vars: &Map<String, Value>) -> bool {
        match self {
            Self::Name(_) | Self::Lit(_) => truthy(&self.value(vars)),
            Self::Not(e) => !e.eval(vars),
            Self::And(a, b) => a.eval(vars) && b.eval(vars),
            Self::Or(a, b) => a.eval(vars) || b.eval(vars),
            Self::Cmp(a, op, b) => {
                let (a, b) = (a.value(vars), b.value(vars));
                match op {
                    Op::Eq | Op::Ne => {
                        let same = match (number(&a), number(&b)) {
                            (Some(x), Some(y)) => (x - y).abs() < f64::EPSILON,
                            _ => display(&a) == display(&b),
                        };
                        same == (*op == Op::Eq)
                    }
                    _ => match (number(&a), number(&b)) {
                        (Some(x), Some(y)) => match op {
                            Op::Lt => x < y,
                            Op::Le => x <= y,
                            Op::Gt => x > y,
                            _ => x >= y,
                        },
                        _ => false,
                    },
                }
            }
        }
    }
}

/// Whether `src` holds for `vars` (a condition that doesn't parse is false; the free check
/// reports it).
#[must_use]
pub fn holds(src: Option<&str>, vars: &Map<String, Value>) -> bool {
    match src.map(str::trim).filter(|s| !s.is_empty()) {
        None => true,
        Some(s) => parse(s).is_ok_and(|e| e.eval(vars)),
    }
}

/// A value as text in a template.
#[must_use]
pub fn display(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Number(n) => n
            .as_f64()
            .filter(|f| f.fract() == 0.0 && f.abs() < 1e15)
            .map_or_else(|| n.to_string(), |f| format!("{f:.0}")),
        other => other.to_string(),
    }
}

fn names_in(s: &str) -> Vec<String> {
    let re = regex::Regex::new(r"\{([A-Za-z_][A-Za-z0-9_.\-]*)\}").expect("valid regex");
    re.captures_iter(s).map(|c| c[1].to_owned()).collect()
}

/// Every `{name}` in a value's strings.
#[must_use]
pub fn template_names(v: &Value) -> Vec<String> {
    match v {
        Value::String(s) => names_in(s),
        Value::Array(a) => a.iter().flat_map(template_names).collect(),
        Value::Object(o) => o.values().flat_map(template_names).collect(),
        _ => Vec::new(),
    }
}

/// Fills `{name}` templates in a value's strings. A string that is exactly one template takes
/// the value as it is (`"{rollout}"` → `10`); unknown names stay as written.
#[must_use]
pub fn fill(v: &Value, vars: &Map<String, Value>) -> Value {
    match v {
        Value::String(s) => {
            let names = names_in(s);
            if names.len() == 1
                && *s == format!("{{{}}}", names[0])
                && let Some(value) = vars.get(&names[0])
            {
                return value.clone();
            }
            let mut out = s.clone();
            for n in names {
                if let Some(value) = vars.get(&n) {
                    out = out.replace(&format!("{{{n}}}"), &display(value));
                }
            }
            Value::String(out)
        }
        Value::Array(a) => Value::Array(a.iter().map(|x| fill(x, vars)).collect()),
        Value::Object(o) => {
            Value::Object(o.iter().map(|(k, x)| (k.clone(), fill(x, vars))).collect())
        }
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn vars() -> Map<String, Value> {
        json!({ "track": "production", "rollout": 10, "version": "1.4.0", "release.notes": "New shop", "ok": true })
            .as_object()
            .unwrap()
            .clone()
    }

    #[test]
    fn conditions() {
        let v = vars();
        assert!(holds(Some("track == 'production'"), &v));
        assert!(!holds(Some("track != \"production\""), &v));
        assert!(holds(Some("track == 'production' && rollout < 100"), &v));
        assert!(holds(Some("!(rollout >= 50) || track == 'internal'"), &v));
        assert!(holds(Some("ok"), &v));
        assert!(!holds(Some("missing"), &v));
        assert!(holds(None, &v));
        assert!(parse("track ==").is_err());
        assert!(parse("track == 'x").is_err());
        assert_eq!(parse("a && b.c == 1").unwrap().names(), ["a", "b.c"]);
    }
}
