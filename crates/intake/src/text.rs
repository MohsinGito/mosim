//! Text out of sources, for free: HTML to text, `.docx` XML to markdown, splitting by heading.
//! Everything here treats its input as untrusted data: it only reads and copies text.

use mosim_engine::util::estimate_tokens;

/// The most a digest holds (doc 15: digests are capped; anything bigger is split).
pub const DIGEST_TOKENS: u32 = 6_000;

/// One section of a source's text.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Section {
    pub heading: String,
    pub body: String,
}

/// Splits markdown-ish text into sections by heading. Text with no `#` headings uses short
/// title-like lines after a blank line (PDF text keeps those). Sections over the digest cap
/// are cut into parts at paragraph breaks.
#[must_use]
pub fn split_sections(text: &str, fallback_title: &str) -> Vec<Section> {
    let has_md = text.lines().any(|l| heading_level(l).is_some());
    let mut out: Vec<Section> = Vec::new();
    let mut current = Section {
        heading: fallback_title.to_owned(),
        body: String::new(),
    };
    let mut prev_blank = true;
    for line in text.lines() {
        let heading = if has_md {
            heading_level(line).map(|(_, h)| h.to_owned())
        } else if prev_blank && looks_like_title(line) {
            Some(line.trim().to_owned())
        } else {
            None
        };
        if let Some(h) = heading {
            if !current.body.trim().is_empty() {
                out.push(std::mem::take(&mut current));
            }
            current.heading = h;
            current.body.clear();
        } else {
            current.body.push_str(line);
            current.body.push('\n');
        }
        prev_blank = line.trim().is_empty();
    }
    if !current.body.trim().is_empty() {
        out.push(current);
    }
    out.into_iter().flat_map(cap).collect()
}

fn heading_level(line: &str) -> Option<(usize, &str)> {
    let hashes = line.chars().take_while(|c| *c == '#').count();
    if !(1..=4).contains(&hashes) {
        return None;
    }
    let rest = line[hashes..].strip_prefix(' ')?.trim();
    (!rest.is_empty()).then_some((hashes, rest))
}

fn looks_like_title(line: &str) -> bool {
    let t = line.trim();
    let words = t.split_whitespace().count();
    (1..=6).contains(&words)
        && t.len() <= 60
        && t.chars()
            .next()
            .is_some_and(|c| c.is_uppercase() || c.is_ascii_digit())
        && !t.ends_with(['.', ',', ';', ':'])
        && t.chars().any(char::is_alphabetic)
}

fn cap(section: Section) -> Vec<Section> {
    if estimate_tokens(&section.body) <= DIGEST_TOKENS {
        return vec![section];
    }
    let mut parts = Vec::new();
    let mut body = String::new();
    for para in section.body.split("\n\n") {
        if !body.is_empty() && estimate_tokens(&body) + estimate_tokens(para) > DIGEST_TOKENS {
            parts.push(std::mem::take(&mut body));
        }
        body.push_str(para);
        body.push_str("\n\n");
    }
    if !body.trim().is_empty() {
        parts.push(body);
    }
    // A single paragraph over the cap: cut by characters (4 per token).
    let max_chars = DIGEST_TOKENS as usize * 4;
    let parts: Vec<String> = parts
        .into_iter()
        .flat_map(|p| {
            if p.len() <= max_chars {
                return vec![p];
            }
            let chars: Vec<char> = p.chars().collect();
            chars
                .chunks(max_chars)
                .map(|c| c.iter().collect())
                .collect()
        })
        .collect();
    let n = parts.len();
    parts
        .into_iter()
        .enumerate()
        .map(|(i, body)| Section {
            heading: format!("{} ({}/{n})", section.heading, i + 1),
            body,
        })
        .collect()
}

/// Lowercase words joined by single spaces, quotes and dashes unified: how quotes are compared.
#[must_use]
pub fn normalize(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '‘' | '’' | '`' => '\'',
            '“' | '”' => '"',
            '–' | '—' => '-',
            c => c,
        })
        .collect::<String>()
        .split_whitespace()
        .map(str::to_lowercase)
        .collect::<Vec<_>>()
        .join(" ")
        .trim_matches(|c: char| c == '*' || c == '_')
        .to_owned()
}

// ---------------------------------------------------------------------------------------------
// HTML

/// Readable text of a page: scripts and styles dropped, headings kept as `#` lines.
#[must_use]
pub fn html_to_text(html: &str) -> String {
    let mut text = html.to_owned();
    for tag in ["script", "style", "noscript", "svg", "template", "head"] {
        text = drop_blocks(&text, tag);
    }
    let mut out = String::with_capacity(text.len() / 2);
    let mut rest = text.as_str();
    while let Some(open) = rest.find('<') {
        out.push_str(&decode_entities(&rest[..open]));
        let Some(close) = rest[open..].find('>') else {
            rest = "";
            break;
        };
        let tag = rest[open + 1..open + close].trim().to_ascii_lowercase();
        let name: String = tag
            .trim_start_matches('/')
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        match name.as_str() {
            "h1" | "h2" | "h3" | "h4" if !tag.starts_with('/') => {
                let level = name[1..].parse::<usize>().unwrap_or(2).min(4);
                out.push_str("\n\n");
                out.push_str(&"#".repeat(level));
                out.push(' ');
            }
            "h1" | "h2" | "h3" | "h4" | "p" | "div" | "section" | "article" | "ul" | "ol"
            | "table" | "header" | "footer" | "main" => out.push_str("\n\n"),
            "br" | "li" | "tr" => out.push('\n'),
            "td" | "th" => out.push(' '),
            _ => {}
        }
        rest = &rest[open + close + 1..];
    }
    out.push_str(&decode_entities(rest));
    tidy(&out)
}

/// Collapses runs of spaces and blank lines.
fn tidy(text: &str) -> String {
    let mut out = String::new();
    let mut blank = 0;
    for line in text.lines() {
        let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if line.is_empty() || line.chars().all(|c| c == '#' || c == ' ') {
            blank += 1;
            continue;
        }
        if !out.is_empty() {
            out.push_str(if blank > 0 { "\n\n" } else { "\n" });
        }
        blank = 0;
        out.push_str(&line);
    }
    out
}

fn drop_blocks(html: &str, tag: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(html.len());
    let mut at = 0;
    while let Some(start) = lower[at..].find(&open).map(|i| i + at) {
        // `<header` is not `<head`.
        let next = lower[start + open.len()..].chars().next();
        if next.is_some_and(|c| c.is_ascii_alphanumeric() || c == '-') {
            out.push_str(&html[at..start + open.len()]);
            at = start + open.len();
            continue;
        }
        out.push_str(&html[at..start]);
        match lower[start..].find(&close) {
            Some(end) => at = start + end + close.len(),
            None => return out,
        }
    }
    out.push_str(&html[at..]);
    out
}

/// Decodes the common named entities and numeric ones.
#[must_use]
pub fn decode_entities(text: &str) -> String {
    if !text.contains('&') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let tail = &rest[amp..];
        let Some(semi) = tail.find(';').filter(|i| *i <= 10) else {
            out.push('&');
            rest = &tail[1..];
            continue;
        };
        let entity = &tail[1..semi];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" | "#39" => Some('\''),
            "nbsp" => Some(' '),
            "mdash" => Some('—'),
            "ndash" => Some('–'),
            "hellip" => Some('…'),
            "rsquo" => Some('’'),
            "lsquo" => Some('‘'),
            "rdquo" => Some('”'),
            "ldquo" => Some('“'),
            e => e
                .strip_prefix("#x")
                .or_else(|| e.strip_prefix("#X"))
                .and_then(|h| u32::from_str_radix(h, 16).ok())
                .or_else(|| e.strip_prefix('#').and_then(|d| d.parse().ok()))
                .and_then(char::from_u32),
        };
        if let Some(c) = decoded {
            out.push(c);
            rest = &tail[semi + 1..];
        } else {
            out.push('&');
            rest = &tail[1..];
        }
    }
    out.push_str(rest);
    out
}

/// The page `<title>`.
#[must_use]
pub fn html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let open_end = lower[start..].find('>')? + start + 1;
    let end = lower[open_end..].find("</title>")? + open_end;
    let title = decode_entities(html[open_end..end].trim());
    (!title.is_empty()).then_some(title)
}

/// A `<meta>` tag's content by `name` or `property` (`og:description`).
#[must_use]
pub fn html_meta(html: &str, key: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut at = 0;
    while let Some(i) = lower[at..].find("<meta") {
        let start = at + i;
        let end = lower[start..].find('>').map_or(lower.len(), |e| start + e);
        let tag = &html[start..end];
        let attrs = attributes(tag);
        let named = attrs.iter().any(|(k, v)| {
            (k == "name" || k == "property" || k == "itemprop") && v.eq_ignore_ascii_case(key)
        });
        if named && let Some((_, content)) = attrs.iter().find(|(k, _)| k == "content") {
            let content = decode_entities(content.trim());
            if !content.is_empty() {
                return Some(content);
            }
        }
        at = end;
    }
    None
}

/// `key="value"` pairs of one tag (keys lowercased).
fn attributes(tag: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let bytes = tag.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && !bytes[i].is_ascii_alphabetic() {
            i += 1;
        }
        let key_start = i;
        while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || b"-_:".contains(&bytes[i])) {
            i += 1;
        }
        let key = tag[key_start..i].to_ascii_lowercase();
        while i < bytes.len() && bytes[i] == b' ' {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i] == b' ' {
            i += 1;
        }
        let Some(&quote) = bytes.get(i) else { break };
        let value = if quote == b'"' || quote == b'\'' {
            let start = i + 1;
            let end = tag[start..]
                .find(quote as char)
                .map_or(tag.len(), |e| start + e);
            i = end + 1;
            &tag[start..end]
        } else {
            let start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                i += 1;
            }
            &tag[start..i]
        };
        out.push((key, value.to_owned()));
    }
    out
}

// ---------------------------------------------------------------------------------------------
// .docx

/// The text of a `word/document.xml`, with Heading styles as `#` lines.
#[must_use]
pub fn docx_to_markdown(xml: &str) -> String {
    let mut out = String::new();
    for para in xml.split("</w:p>") {
        let level = para.find("w:pStyle w:val=\"").and_then(|i| {
            let style = &para[i + 16..];
            let style = &style[..style.find('"')?];
            let lower = style.to_ascii_lowercase();
            if lower == "title" {
                return Some(1);
            }
            lower
                .strip_prefix("heading")
                .and_then(|n| n.trim().parse::<usize>().ok())
                .map(|n| n.clamp(1, 4))
        });
        let mut text = String::new();
        let mut rest = para;
        while let Some(i) = rest.find("<w:t") {
            let after = &rest[i + 4..];
            // `<w:tab/>`, `<w:tbl>` etc. are not text runs.
            if !after.starts_with('>') && !after.starts_with(' ') {
                if after.starts_with("ab") {
                    text.push('\t');
                }
                rest = after;
                continue;
            }
            let Some(open_end) = after.find('>') else {
                break;
            };
            let body = &after[open_end + 1..];
            let Some(end) = body.find("</w:t>") else {
                break;
            };
            text.push_str(&decode_entities(&body[..end]));
            rest = &body[end..];
        }
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        if let Some(level) = level {
            out.push('\n');
            out.push_str(&"#".repeat(level));
            out.push(' ');
        }
        out.push_str(text);
        out.push_str("\n\n");
    }
    out.trim().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sections_split_by_heading_and_cap() {
        let s = split_sections("Intro line\n# Loop\nTap.\n## Economy\nGold.\n", "pitch");
        let heads: Vec<_> = s.iter().map(|s| s.heading.as_str()).collect();
        assert_eq!(heads, ["pitch", "Loop", "Economy"]);
        let pdf = "Overview\nA cosy idle game.\n\nEconomy\nGold and gems.\n";
        let heads: Vec<_> = split_sections(pdf, "pdf")
            .into_iter()
            .map(|s| s.heading)
            .collect();
        assert_eq!(heads, ["Overview", "Economy"]);
        let long = format!("# Big\n{}", "word ".repeat(40_000));
        let parts = split_sections(&long, "x");
        assert!(parts.len() > 1);
        assert!(
            parts
                .iter()
                .all(|p| estimate_tokens(&p.body) <= DIGEST_TOKENS + 10)
        );
    }
}
