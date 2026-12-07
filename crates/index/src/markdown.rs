//! Markdown Mosim reads: releases (their features and tasks), art requests, docs, Direction cards,
//! and folder READMEs (folder roles).

use crate::facts::{FileFacts, ItemFact, RefFact, line_of};
use crate::model::RefSource;

/// What a markdown file is, by its project-relative path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MarkdownKind {
    /// `release.md`: the release and its `### <id> · <title>` features.
    Release(String),
    Task(String),
    /// An art request's `request.md`.
    Art(String),
    Doc(String),
    Direction(String),
    Readme,
}

#[must_use]
pub fn classify(rel: &str) -> Option<MarkdownKind> {
    let stem = |s: &str| s.strip_suffix(".md").map(str::to_owned);
    if let Some(rest) = rel.strip_prefix(".mosim/releases/") {
        // `<release>/release.md` and `<release>/tasks/<task>.md`; `log.md` isn't an item.
        let mut parts = rest.split('/');
        return match (parts.next(), parts.next(), parts.next(), parts.next()) {
            (Some(release), Some("release.md"), None, None) => {
                Some(MarkdownKind::Release(release.to_owned()))
            }
            (Some(_), Some("tasks"), Some(file), None) => stem(file).map(MarkdownKind::Task),
            _ => None,
        };
    }
    if let Some(rest) = rel.strip_prefix(".mosim/art/") {
        // Requests can sit in folders (`characters/hero/master/request.md`).
        return rest
            .strip_suffix("/request.md")
            .filter(|id| !id.split('/').any(|s| s == "results" || s == "reference"))
            .map(|id| MarkdownKind::Art(id.to_owned()));
    }
    if let Some(rest) = rel.strip_prefix("docs/") {
        return stem(rest).map(MarkdownKind::Doc);
    }
    if let Some(rest) = rel.strip_prefix(".mosim/direction/") {
        return stem(rest)
            .filter(|s| !s.contains('/'))
            .map(MarkdownKind::Direction);
    }
    if rel.starts_with(".mosim/") {
        return None;
    }
    let name = rel.rsplit('/').next()?;
    name.eq_ignore_ascii_case("readme.md")
        .then_some(MarkdownKind::Readme)
}

/// The frontmatter as `(key, raw value)` pairs. Only flat `key: value` lines are read; the
/// engine parses frontmatter fully when it needs more.
#[must_use]
pub fn frontmatter(text: &str) -> Vec<(&str, &str)> {
    let mut lines = text.lines();
    if lines.next().map(str::trim) != Some("---") {
        return Vec::new();
    }
    lines
        .take_while(|l| l.trim() != "---")
        .filter_map(|l| {
            let (key, value) = l.split_once(':')?;
            let key = key.trim();
            (!key.is_empty() && !key.starts_with([' ', '-', '#'])).then(|| {
                let value = value.split(" #").next().unwrap_or(value).trim();
                (key, value)
            })
        })
        .collect()
}

/// `[a, b, "c"]` → `["a", "b", "c"]`.
#[must_use]
pub fn inline_list(value: &str) -> Vec<String> {
    value
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .split(',')
        .map(|s| s.trim().trim_matches(['"', '\'']).to_owned())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Most characters of a request's title (its words before `: `).
const REQUEST_TITLE_MAX: usize = 80;

/// A task's checklist lines tagged for a tab (`- [ ] [animation] Vesper moves: …`), each
/// `request:<task>/<n>` with `n` counting every checklist line from 1.
fn requests(task: &str, text: &str, facts: &mut FileFacts) {
    let mut inside = false;
    let mut n = 0;
    for (i, line) in text.lines().enumerate() {
        if let Some(h) = line.strip_prefix("## ") {
            inside = h.trim().eq_ignore_ascii_case("checklist");
            continue;
        }
        let l = line.trim();
        let Some(rest) = l
            .strip_prefix("- [ ]")
            .or_else(|| l.strip_prefix("- [x]"))
            .or_else(|| l.strip_prefix("- [X]"))
            .filter(|_| inside)
        else {
            continue;
        };
        n += 1;
        let Some((tag, words)) = rest
            .trim()
            .strip_prefix('[')
            .and_then(|r| r.split_once(']'))
        else {
            continue;
        };
        if tag.is_empty()
            || !tag
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        {
            continue;
        }
        let words = words.split(" · done when:").next().unwrap_or(words).trim();
        let head = words.split(": ").next().unwrap_or(words);
        let mut title: String = head.chars().take(REQUEST_TITLE_MAX).collect();
        if title.len() < head.len() {
            title.push('…');
        }
        facts.items.push(ItemFact {
            kind: "request",
            id: format!("{task}/{n}"),
            line: u32::try_from(i + 1).ok(),
            category: Some(tag.to_owned()),
            title: Some(title),
        });
    }
}

/// A release's `### <id> · <title>` blocks under `## Features`.
fn features(text: &str, facts: &mut FileFacts) {
    let mut inside = false;
    for (n, line) in text.lines().enumerate() {
        if let Some(h) = line.strip_prefix("## ") {
            inside = h.trim().eq_ignore_ascii_case("features");
            continue;
        }
        let Some(head) = line.strip_prefix("### ").filter(|_| inside) else {
            continue;
        };
        let (id, title) = head
            .split_once(" · ")
            .map_or((head.trim(), None), |(i, t)| (i.trim(), Some(t.trim())));
        if id.is_empty() {
            continue;
        }
        facts.items.push(ItemFact {
            kind: "feature",
            id: id.to_owned(),
            line: u32::try_from(n + 1).ok(),
            category: None,
            title: title.map(str::to_owned),
        });
    }
}

fn first_heading(text: &str) -> Option<String> {
    text.lines()
        .find_map(|l| l.strip_prefix("# "))
        .map(|h| h.trim().to_owned())
}

/// First paragraph line of a README, first sentence, without markdown headings.
fn readme_role(text: &str) -> Option<String> {
    let line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("---"))?;
    let sentence = line
        .split(". ")
        .next()
        .unwrap_or(line)
        .trim_end_matches('.');
    Some(sentence.chars().take(120).collect())
}

#[must_use]
pub fn analyze(kind: &MarkdownKind, text: &str) -> FileFacts {
    let mut facts = FileFacts::default();
    let fm = frontmatter(text);
    let get = |key: &str| fm.iter().find(|(k, _)| *k == key).map(|(_, v)| *v);
    let refs_from = |key: &str, from: &str, facts: &mut FileFacts| {
        for raw in get(key).map(inline_list).unwrap_or_default() {
            let Ok(r) = raw.parse::<mosim_project::ContentRef>() else {
                continue;
            };
            facts.refs.push(RefFact {
                kind: r.kind.as_str(),
                id: r.id,
                from_ref: Some(from.to_owned()),
                line: line_of(text, &raw),
                col: None,
                source: RefSource::Doc,
                snippet: None,
            });
        }
    };
    let unquote = |v: &str| v.trim_matches(['"', '\'']).to_owned();
    match kind {
        MarkdownKind::Release(id) => {
            facts.items.push(ItemFact {
                kind: "release",
                id: get("id").map_or_else(|| id.clone(), unquote),
                line: Some(1),
                category: get("phase").map(unquote).filter(|p| !p.is_empty()),
                title: get("name").map(unquote),
            });
            features(text, &mut facts);
        }
        MarkdownKind::Art(id) => facts.items.push(ItemFact {
            kind: "art",
            id: id.clone(),
            line: Some(1),
            category: get("folder").map(unquote),
            title: get("title").map(unquote),
        }),
        MarkdownKind::Task(id) => {
            let title = get("title").map(|t| t.trim_matches(['"', '\'']).to_owned());
            facts.items.push(ItemFact {
                kind: "task",
                id: id.clone(),
                line: Some(1),
                category: get("status").map(str::to_owned),
                title,
            });
            refs_from("touches", &format!("task:{id}"), &mut facts);
            requests(id, text, &mut facts);
        }
        MarkdownKind::Doc(id) => facts.items.push(ItemFact {
            kind: "doc",
            id: id.clone(),
            line: Some(1),
            category: get("status").map(str::to_owned),
            title: first_heading(text),
        }),
        MarkdownKind::Direction(id) => {
            facts.items.push(ItemFact {
                kind: "direction",
                id: id.clone(),
                line: Some(1),
                category: None,
                title: first_heading(text),
            });
            refs_from("goldens", &format!("direction:{id}"), &mut facts);
        }
        MarkdownKind::Readme => facts.role = readme_role(text),
    }
    facts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tagged_checklist_lines_are_requests() {
        let text = "---\ntitle: Prologue\n---\n## Why\n- [ ] [art] not a checklist line\n## Checklist\n\n- [ ] [art] Vesper master: field master\n- [ ] Stage 20 replay\n- [x] [animation] Vesper moves: idle, walk · done when: lint passes\n## Notes\n";
        let facts = analyze(&MarkdownKind::Task("prologue".into()), text);
        let requests: Vec<_> = facts
            .items
            .iter()
            .filter(|i| i.kind == "request")
            .map(|i| {
                (
                    i.id.as_str(),
                    i.title.as_deref(),
                    i.category.as_deref(),
                    i.line,
                )
            })
            .collect();
        assert_eq!(
            requests,
            [
                ("prologue/1", Some("Vesper master"), Some("art"), Some(8)),
                (
                    "prologue/3",
                    Some("Vesper moves"),
                    Some("animation"),
                    Some(10)
                ),
            ]
        );
    }
}
