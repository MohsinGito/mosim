//! The game's docs (`docs/**/*.md`).

use mosim_project::Project;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::Result;
use crate::util::split_frontmatter;

/// One doc in the Docs outline.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DocEntry {
    /// Project-relative path.
    pub path: String,
    /// Path inside `docs` without `.md` (`gdd/combat`).
    pub id: String,
    pub title: String,
    /// `draft` or `decided` (frontmatter `status`), `draft` when absent.
    pub status: String,
    pub words: u32,
}

/// Lists docs, the conventional ones first (brief, world, gdd, economy, decisions).
pub fn list(project: &Project) -> Result<Vec<DocEntry>> {
    let root = project.docs_dir();
    let mut out = Vec::new();
    walk(project, &root, &mut out);
    let order = |id: &str| {
        ["brief", "world", "gdd", "economy", "decisions"]
            .iter()
            .position(|p| id == *p || id.starts_with(&format!("{p}/")))
            .unwrap_or(9)
    };
    out.sort_by(|a, b| {
        order(&a.id)
            .cmp(&order(&b.id))
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(out)
}

/// The docs plus each skin's doc (`skins/<id>`), for the Docs reader. Skin docs are written by
/// the Reskin tab, so they read here but don't save here.
pub fn with_skins(project: &Project) -> Result<Vec<DocEntry>> {
    let mut out = list(project)?;
    for skin in crate::skins::list(project) {
        let text = std::fs::read_to_string(project.root().join(&skin.path)).unwrap_or_default();
        let (_, body) = split_frontmatter(&text);
        out.push(DocEntry {
            path: skin.path,
            id: format!("skins/{}", skin.id),
            title: skin.title,
            status: if skin.status == crate::skins::SkinStatus::Draft {
                "draft"
            } else {
                "decided"
            }
            .to_owned(),
            words: u32::try_from(body.split_whitespace().count()).unwrap_or(u32::MAX),
        });
    }
    Ok(out)
}

fn walk(project: &Project, root: &std::path::Path, out: &mut Vec<DocEntry>) {
    for path in mosim_project::fsutil::files_under(root, |_| false) {
        if path.extension().is_none_or(|e| e != "md") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Some(rel) = project.relative(&path) else {
            continue;
        };
        let id = mosim_project::fsutil::relative_slash(root, &path)
            .unwrap_or_default()
            .trim_end_matches(".md")
            .to_owned();
        let status = status_of(&text);
        let (_, body) = split_frontmatter(&text);
        let title = body
            .lines()
            .find_map(|l| l.strip_prefix("# "))
            .map_or_else(|| id.clone(), |t| t.trim().to_owned());
        out.push(DocEntry {
            path: rel,
            id,
            title,
            status,
            words: u32::try_from(body.split_whitespace().count()).unwrap_or(u32::MAX),
        });
    }
}

/// A doc that matches a Docs search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DocHit {
    /// The doc's id (`features/arena`).
    pub id: String,
    /// The `##` heading above the first matching line, if any.
    pub heading: Option<String>,
    /// The first matching line, trimmed of markdown marks.
    pub snippet: String,
    /// Lines that match.
    pub matches: u32,
}

/// Docs whose title, id or text hold every word of `query` (any case), title matches first.
pub fn search(project: &Project, query: &str, limit: usize) -> Result<Vec<DocHit>> {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let mut hits = Vec::new();
    for doc in list(project)? {
        let Ok(text) = std::fs::read_to_string(project.root().join(&doc.path)) else {
            continue;
        };
        let (_, body) = split_frontmatter(&text);
        let lower = body.to_lowercase();
        let named = format!("{} {}", doc.title, doc.id).to_lowercase();
        if !words
            .iter()
            .all(|w| lower.contains(w.as_str()) || named.contains(w.as_str()))
        {
            continue;
        }
        let mut heading = None;
        let mut first: Option<(Option<String>, String)> = None;
        let mut matches = 0u32;
        for line in body.lines() {
            if let Some(h) = line.strip_prefix("## ") {
                heading = Some(h.trim().to_owned());
            }
            let l = line.to_lowercase();
            if line.starts_with("# ") || !words.iter().any(|w| l.contains(w.as_str())) {
                continue;
            }
            matches += 1;
            if first.is_none() {
                first = Some((heading.clone(), clean_line(line)));
            }
        }
        let (heading, snippet) = first.unwrap_or_default();
        let rank = u8::from(!words.iter().all(|w| named.contains(w.as_str())));
        hits.push((
            rank,
            DocHit {
                id: doc.id,
                heading,
                snippet,
                matches,
            },
        ));
    }
    hits.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.matches.cmp(&a.1.matches)));
    Ok(hits.into_iter().take(limit).map(|(_, h)| h).collect())
}

/// A markdown line as plain text, at most 160 chars.
fn clean_line(line: &str) -> String {
    let t = line
        .trim()
        .trim_start_matches(['#', '-', '*', '>', '|', ' '])
        .replace(['*', '`'], "");
    match t.char_indices().nth(160) {
        Some((i, _)) => format!("{}…", &t[..i]),
        None => t,
    }
}

/// One entry of `decisions.md`: `## G3 · Daily reward is a calendar · 2026-10-30`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Decision {
    /// `G3`.
    pub id: String,
    pub title: String,
    pub date: Option<String>,
    pub body: String,
}

fn decisions_path(project: &Project) -> std::path::PathBuf {
    project.docs_dir().join("decisions.md")
}

/// Parses decision headings and their text.
#[must_use]
pub fn parse_decisions(text: &str) -> Vec<Decision> {
    let (_, body) = split_frontmatter(text);
    let mut out: Vec<Decision> = Vec::new();
    for line in body.lines() {
        if let Some(head) = line.strip_prefix("## ") {
            let parts: Vec<&str> = head.split(" · ").map(str::trim).collect();
            let (id, title, date) = match parts.as_slice() {
                [id, title, date, ..] => (*id, *title, Some((*date).to_owned())),
                [id, title] => (*id, *title, None),
                [title] => ("", *title, None),
                [] => continue,
            };
            out.push(Decision {
                id: id.to_owned(),
                title: title.to_owned(),
                date,
                body: String::new(),
            });
        } else if let Some(last) = out.last_mut() {
            if !last.body.is_empty() || !line.trim().is_empty() {
                last.body.push_str(line);
                last.body.push('\n');
            }
        }
    }
    for d in &mut out {
        d.body = d.body.trim().to_owned();
    }
    out
}

/// Every decision, oldest first.
pub fn decisions(project: &Project) -> Result<Vec<Decision>> {
    let path = decisions_path(project);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    Ok(parse_decisions(&mosim_project::fsutil::read_to_string(
        &path,
    )?))
}

/// A doc's frontmatter `status` (`draft` when absent).
#[must_use]
pub fn status_of(text: &str) -> String {
    split_frontmatter(text)
        .0
        .and_then(|f| f.lines().find_map(|l| l.strip_prefix("status:")))
        .map_or_else(|| "draft".to_owned(), |s| s.trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decisions_parse_and_number() {
        let text = "# Decisions\n\n## G1 · Portrait first · 2026-09-14\nPortrait.\n\n## G4 · Gems · 2026-11-04\nOne currency.\nWhy: readable.\n";
        let d = parse_decisions(text);
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].id, "G1");
        assert_eq!(d[0].title, "Portrait first");
        assert_eq!(d[0].date.as_deref(), Some("2026-09-14"));
        assert_eq!(d[1].body, "One currency.\nWhy: readable.");
        assert_eq!(status_of("---\nstatus: decided\n---\n# T"), "decided");
        assert_eq!(status_of("# T"), "draft");
    }
}
