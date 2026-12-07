/**
 * Words in a Direction card body, as the core counts them (`count_words` in `direction.rs`):
 * headings included, bare marks like `-` and `#` left out.
 */
export function cardWords(body: string): number {
  return body.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** A card's text with a new body, its frontmatter kept. */
export function withBody(text: string, body: string, oldBody: string): string {
  return text.endsWith(oldBody) ? text.slice(0, text.length - oldBody.length) + body : body;
}

/** A card's text with its `skill:` line set (or removed when empty), the rest of the frontmatter kept. */
export function withSkill(text: string, skill: string): string {
  const line = skill.trim() ? `skill: ${JSON.stringify(skill.trim())}` : null;
  const end = text.startsWith("---\n") ? text.indexOf("\n---", 3) : -1;
  if (end === -1) return line ? `---\n${line}\n---\n${text}` : text;
  const kept: string[] = [];
  let inSkill = false;
  for (const l of text.slice(4, end).split("\n")) {
    if (l.startsWith("skill:")) inSkill = true;
    else if (inSkill && /^\s/.test(l)) continue;
    else inSkill = false;
    if (!inSkill) kept.push(l);
  }
  if (line) kept.push(line);
  return `---\n${kept.join("\n")}${text.slice(end)}`;
}
