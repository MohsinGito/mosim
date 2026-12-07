/**
 * Production builds drop the dev-only calls (doc 18): `mosim.scenario(…)`, `mosim.watch(…)` and
 * `mosim.onSceneRestart(…)` written as statements, receiver ending in `mosim` (`this.mosim`,
 * `scene.mosim`) or `game` (Three), and bot drivers (doc 22): `retention.driver(…)`, receiver
 * ending in `retention`. They already do nothing outside dev; removing them also drops their
 * closures from the bundle, like the live link.
 *
 * A small scanner, not a parser: it skips strings, template literals, comments and regex-free
 * code, and only removes a call that starts a line and ends its statement.
 */

const CALL =
  /^[ \t]*((?:this\.)?(?:[A-Za-z_$][\w$]*\.)*(?:(?:mosim|game)\s*\.\s*(?:scenario|watch|onSceneRestart)|[\w$]*retention\s*\.\s*driver)\s*\()/gm;

/** Quick check before scanning a file. */
export function mayHaveProbes(code: string): boolean {
  return /\.\s*(?:scenario|watch|onSceneRestart|driver)\s*\(/.test(code);
}

/** Indexes of `code` that are code (not inside a string, template text or comment). */
function codeMask(code: string): Uint8Array {
  const mask = new Uint8Array(code.length);
  // Stack of open template literals: the brace depth their `${` started at.
  const templates: number[] = [];
  let depth = 0;
  let i = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    const next = code[i + 1];
    const inTemplateText = templates.length > 0 && templates[templates.length - 1] === -1;
    if (inTemplateText) {
      if (c === "\\") i += 2;
      else if (c === "`") {
        templates.pop();
        i++;
      } else if (c === "$" && next === "{") {
        templates[templates.length - 1] = depth;
        depth++;
        i += 2;
      } else i++;
      continue;
    }
    if (c === "/" && next === "/") {
      while (i < n && code[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      i++;
      while (i < n && code[i] !== c && code[i] !== "\n") i += code[i] === "\\" ? 2 : 1;
      i++;
      continue;
    }
    if (c === "`") {
      templates.push(-1);
      i++;
      continue;
    }
    if (c === "{") depth++;
    if (c === "}") {
      depth--;
      if (templates.length > 0 && templates[templates.length - 1] === depth) {
        // Back to the template's text.
        templates[templates.length - 1] = -1;
        i++;
        continue;
      }
    }
    mask[i] = 1;
    i++;
  }
  return mask;
}

/** The index after the `)` matching the `(` at `open`, or -1. */
function closeOf(code: string, mask: Uint8Array, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (!mask[i]) continue;
    const c = code[i];
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** `code` without its probe statements (lines kept, so stack traces still point right). */
export function stripProbes(code: string): string {
  if (!mayHaveProbes(code)) return code;
  const mask = codeMask(code);
  let out = "";
  let from = 0;
  for (const m of code.matchAll(CALL)) {
    const group = m[1] ?? "";
    const start = (m.index ?? 0) + m[0].length - group.length;
    if (start < from || !mask[start]) continue;
    const open = (m.index ?? 0) + m[0].length - 1;
    let end = closeOf(code, mask, open);
    if (end < 0) continue;
    // Only a whole statement: `mosim.scenario(…).then(…)` stays.
    let k = end;
    while (k < code.length && (code[k] === " " || code[k] === "\t")) k++;
    if (code[k] === ";") end = k + 1;
    else if (k < code.length && code[k] !== "\n" && code[k] !== "\r" && code[k] !== "}") continue;
    const lines = code.slice(start, end).replace(/[^\n]/g, "");
    out += `${code.slice(from, start)}void 0;${lines}`;
    from = end;
  }
  return from === 0 ? code : out + code.slice(from);
}
