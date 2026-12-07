#!/usr/bin/env node
// Shows only what Mosim added to an agent session, as markdown in docs/insights/<session>.md.
//
//   node scripts/context-trace.mjs <session> [--project <game dir>] [--out <file>]
//
// <session> is a Mosim session id (s20261122-062800-ef47), a Claude session id, or a transcript .jsonl.
// --project  the game folder, to find a Mosim session faster (otherwise all transcripts are searched)
//
// What counts as Mosim's:
//   - the brief it appends to the system prompt (`--append-system-prompt`), read from the
//     `api-request-shape` line of the transcript, else from the session's brief.json
//   - Mosim's skills (`--plugin-dir`), as they appear in the skills list
//   - for each message, the text Mosim's hooks added (`hook_additional_context` lines)

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const projectsDir = join(homedir(), ".claude", "projects");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------- args ----------
const args = process.argv.slice(2);
const opt = { project: null, out: null, session: null };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--project") opt.project = args[++i];
  else if (a === "--out") opt.out = args[++i];
  else if (a === "-h" || a === "--help") usage(0);
  else if (!opt.session) opt.session = a;
  else usage(1);
}
if (!opt.session) usage(1);

function usage(code) {
  console.log(
    "usage: node scripts/context-trace.mjs <mosim-session-id | claude-session-id | transcript.jsonl> [--project <dir>] [--out <file>]",
  );
  process.exit(code);
}

// ---------- find the transcript ----------
function allTranscripts() {
  if (!existsSync(projectsDir)) return [];
  const out = [];
  for (const d of readdirSync(projectsDir)) {
    let names;
    try {
      names = readdirSync(join(projectsDir, d));
    } catch {
      continue;
    }
    for (const n of names) if (n.endsWith(".jsonl")) out.push(join(projectsDir, d, n));
  }
  return out.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
}

function head(file, bytes = 1 << 20) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const got = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, got).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function readJson(p) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function findMosimSession(project, id) {
  const p = join(project, ".mosim", "local", "sessions", id);
  return existsSync(join(p, "session.json")) ? p : null;
}

const byCliId = (id) => allTranscripts().find((f) => basename(f, ".jsonl") === id) ?? null;

let transcript = null;
let mosimDir = null;
let mosimId = null;
const s = opt.session;
if (s.endsWith(".jsonl") && existsSync(s)) transcript = resolve(s);
else if (UUID.test(s)) transcript = byCliId(s);
else {
  mosimId = s;
  if (opt.project) mosimDir = findMosimSession(resolve(opt.project), s);
  if (!mosimDir) {
    // Transcripts that mention the id; the right one is whose project holds the Mosim session
    // (a chat that only talks about the id mentions it too).
    for (const f of allTranscripts()) {
      const text = head(f);
      if (!text.includes(s)) continue;
      const cwd = text.match(/"cwd":\s*"([^"]+)"/)?.[1];
      mosimDir = cwd ? findMosimSession(cwd, s) : null;
      if (mosimDir) break;
    }
  }
  const cli = mosimDir && readJson(join(mosimDir, "session.json"))?.cliSession;
  if (cli) transcript = byCliId(cli);
}
if (!transcript) {
  console.error(
    `Couldn't find a Claude transcript for "${s}". Try --project <game dir> or pass the .jsonl path.`,
  );
  process.exit(1);
}

// ---------- read it ----------
const lines = [];
for (const raw of readFileSync(transcript, "utf8").split("\n")) {
  if (!raw.trim()) continue;
  try {
    lines.push(JSON.parse(raw));
  } catch {
    /* half-written line */
  }
}
const cwd = lines.find((l) => l.cwd)?.cwd ?? null;
const cliId = lines.find((l) => l.sessionId)?.sessionId ?? basename(transcript, ".jsonl");
if (!mosimDir && cwd) {
  // A Mosim session names its scratch folder after itself.
  mosimId ??=
    JSON.stringify(lines.slice(0, 40)).match(/\/mosim\/(s\d{8}-\d{6}-[0-9a-f]{4})/)?.[1] ?? null;
  if (mosimId) mosimDir = findMosimSession(cwd, mosimId);
}
const session = mosimDir ? readJson(join(mosimDir, "session.json")) : null;
const brief = mosimDir ? readJson(join(mosimDir, "brief.json")) : null;
const settings = mosimDir ? readJson(join(mosimDir, "claude-settings.json")) : null;

// Hook events that run a mosim command; text from other hooks isn't Mosim's.
const mosimHooks = new Set(
  Object.entries(settings?.hooks ?? {})
    .filter(([, list]) => list.some((h) => h.hooks?.some((x) => /mosim/.test(x.command ?? ""))))
    .map(([event]) => event),
);
const isMosimHook = (a) => (mosimHooks.size ? mosimHooks.has(a.hookEvent ?? a.hookName) : true);

// ---------- Mosim's part of the system prompt ----------
function appendedBrief() {
  const shape = lines.find((l) => l.type === "api-request-shape")?.shape;
  const text = shape?.system?.map((b) => b.text).join("\n") ?? "";
  if (brief?.system) {
    const at = text.indexOf(brief.system);
    if (at >= 0) return { text: text.slice(at).trim(), from: "the system prompt as sent" };
  }
  const at = text.indexOf("# Working with Mosim");
  if (at >= 0) return { text: text.slice(at).trim(), from: "the system prompt as sent" };
  if (brief?.system)
    return { text: [brief.system, brief.message].filter(Boolean).join("\n\n"), from: "brief.json" };
  return null;
}

const skills = (() => {
  const listing =
    lines.find((l) => l.attachment?.type === "skill_listing")?.attachment?.content ?? "";
  return listing.split("\n").filter((x) => /^- mosim:/.test(x));
})();

// ---------- messages and what Mosim's hooks added ----------
const textOf = (c) =>
  typeof c === "string"
    ? c
    : Array.isArray(c)
      ? c
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n")
      : "";
const isPrompt = (l) =>
  l.type === "user" &&
  l.message &&
  !l.isMeta &&
  (typeof l.message.content === "string" ||
    (Array.isArray(l.message.content) && !l.message.content.some((b) => b.type === "tool_result")));

const turns = [];
const beforeFirst = [];
for (const l of lines) {
  if (isPrompt(l)) turns.push({ at: l.timestamp, text: textOf(l.message.content), added: [] });
  const a = l.attachment;
  if (a?.type === "hook_additional_context" && isMosimHook(a)) {
    const item = { hook: a.hookEvent ?? a.hookName, text: [].concat(a.content).join("\n") };
    (turns.at(-1)?.added ?? beforeFirst).push(item);
  }
}

// ---------- write markdown ----------
const out = [];
const w = (t = "") => out.push(t);
const fence = (t) => {
  const ticks = "`".repeat(Math.max(3, ...[...t.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${ticks}text\n${t}\n${ticks}`;
};
const quote = (t) =>
  t
    .split("\n")
    .map((x) => `> ${x}`)
    .join("\n");
const when = (ts) =>
  ts ? new Date(ts).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "";

w(`# What Mosim sent · ${mosimId ?? cliId}`);
w();
if (session)
  w(`**${session.title}** · ${session.section}/${session.job} · Claude session \`${cliId}\``);
else w(`Claude session \`${cliId}\``);
w();

const b = appendedBrief();
w("## Added to the agent's instructions");
w();
if (b) {
  w(
    `Appended to the end of the system prompt, sent with every step. From ${b.from}, ${b.text.length.toLocaleString("en-US")} characters.`,
  );
  w();
  w(fence(b.text));
} else w("Nothing found.");
w();

if (skills.length) {
  w("## Mosim skills the agent could load");
  w();
  for (const x of skills) w(x);
  w();
}

if (beforeFirst.length) {
  w("## Added when the session started");
  w();
  for (const a of beforeFirst) w(quote(a.text));
  w();
}

turns.forEach((t, i) => {
  w(`## Message ${i + 1} · ${when(t.at)}`);
  w();
  w(i === 0 && session ? "**Sent by Mosim to start the session:**" : "**The user sent:**");
  w();
  w(quote(t.text));
  w();
  if (t.added.length) {
    w("**Mosim added with it:**");
    w();
    for (const a of t.added) w(quote(a.text));
  } else w("**Mosim added with it:** nothing");
  w();
});

const file = opt.out ? resolve(opt.out) : join(repo, "docs", "insights", `${mosimId ?? cliId}.md`);
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `${out.join("\n").trimEnd()}\n`);
console.log(`wrote ${file}`);
