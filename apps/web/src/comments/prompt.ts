/**
 * A comment's tag at the agent CLI's prompt (doc 32): `[Comment 3]` (a reference: `[Ref 3]`), typed by Mosim, read back
 * from the terminal's screen to keep Mosim's list and the prompt the same.
 */

export function tagOf(n: number, ref = false): string {
  return ref ? `[Ref ${n}]` : `[Comment ${n}]`;
}

/** Whether a tag shows on the terminal's screen. */
export function onScreen(rows: readonly string[], tag: string): boolean {
  return rows.some((r) => r.includes(tag));
}

/** Box edges a CLI draws around its prompt. */
const EDGES = /[│┃║|]/g;
/** A rule line (the prompt's top or bottom). */
const RULE = /^[─━═╭╮╰╯\-—\s]+$/;

/**
 * The keys that delete a tag Mosim typed at the prompt: to the end of the line, back over what
 * follows the tag, then the tag and the space before it. Only when that is certain: the tag is
 * on the prompt's last row and only other comment tags follow it. Null otherwise (the user's own
 * words are after it), so nothing they typed is touched.
 */
export function untypeKeys(rows: readonly string[], tag: string): string | null {
  let i = -1;
  for (let y = rows.length - 1; y >= 0; y--) {
    if (rows[y]?.includes(tag)) {
      i = y;
      break;
    }
  }
  const row = rows[i];
  if (row === undefined) return null;
  const at = row.lastIndexOf(tag);
  const after = row.slice(at + tag.length).replace(/[\s│┃║|]+$/, "");
  if (!/^( \[(Comment|Ref) \d+\])*$/.test(after)) return null;
  // The prompt ends on this row: under it, blank rows until its bottom rule.
  for (const r of rows.slice(i + 1)) {
    const t = r.replace(EDGES, "").trim();
    if (!t) continue;
    if (RULE.test(t)) break;
    return null;
  }
  const back = tag.length + (row[at - 1] === " " ? 1 : 0);
  return `\x05${"\x1b[D".repeat(after.length)}${"\x7f".repeat(back)}`;
}
