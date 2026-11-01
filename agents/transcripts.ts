// Reads the runner's `claude -p` transcripts in ~/.claude/projects: live cost, tokens and activity.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promptFile } from '../server/project';

// $ per million tokens, API list price. Cache writes: 5m = 1.25x input, 1h = 2x input.
const PRICES: Record<string, { in: number; out: number; read: number }> = {
  'claude-fable-5-1': { in: 10, out: 50, read: 0.25 },
  'claude-opus-5-5': { in: 4, out: 20, read: 0.2 },
  'claude-sonnet-5-5': { in: 2, out: 10, read: 0.2 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, read: 0.01 },
};

export type Tokens = { input: number; output: number; write5m: number; write1h: number; read: number };
const zero = (): Tokens => ({ input: 0, output: 0, write5m: 0, write1h: 0, read: 0 });

export function usageTokens(u: any): Tokens {
  const w1h = u?.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  return {
    input: u?.input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
    write1h: w1h,
    write5m: (u?.cache_creation_input_tokens ?? 0) - w1h,
    read: u?.cache_read_input_tokens ?? 0,
  };
}

export function costParts(model: string, t: Tokens) {
  const p = PRICES[model] ?? PRICES['claude-opus-5-5'];
  return {
    input: (t.input * p.in) / 1e6,
    output: (t.output * p.out) / 1e6,
    write: (t.write5m * p.in * 1.25 + t.write1h * p.in * 2) / 1e6,
    read: (t.read * p.read) / 1e6,
  };
}

export function tokensCost(model: string, t: Tokens) {
  const c = costParts(model, t);
  return c.input + c.output + c.write + c.read;
}

export type Event = { t: string; kind: 'tool' | 'text' | 'error'; name: string; detail: string };
export type Session = {
  id: string;
  kind: Kind;
  // Phase number for build kinds, lens for QA testers.
  phase: string;
  model: string;
  start: string;
  end: string;
  turns: number;
  tools: Record<string, number>;
  errors: number;
  tokens: Tokens;
  context: number;
  cost: number;
  subagents: number;
  subagentCost: number;
  events: Event[];
};

// Sessions are told apart by the first line of the prompt that started them.
const KINDS = { build: 'phase', fix: 'fix', art: 'art-redo', plan: 'plan', qa: 'qa-common', lead: 'qa-lead', qafix: 'qa-fix' } as const;
export type Kind = keyof typeof KINDS;

function header(name: string, v: string) {
  const line = readFileSync(promptFile(name), 'utf8').split('\n')[0];
  const esc = line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const src = esc.replace(/\\\{\\\{(\w+)\\\}\\\}/g, (_, k) => (k === 'PHASE' ? '(\\d+)' : k === 'LENS' ? '(\\w+)' : k === 'VERSION' ? v : '.*?'));
  return new RegExp('^' + src);
}

const short = (s: string, n = 140) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export function describe(c: any): string {
  const i = c.input ?? {};
  const path = (p: string) => p.replace(process.cwd() + '/', '');
  if (c.name === 'Bash') return i.description ? `${i.description} — ${i.command}` : i.command ?? '';
  if (i.file_path) return path(i.file_path);
  if (c.name === 'Skill') return i.skill ?? '';
  if (c.name === 'Agent') return i.description ?? '';
  if (i.pattern) return i.pattern;
  return JSON.stringify(i);
}

// One message spans several lines (one per content block) that repeat its usage: count each id once.
function fresh() {
  return {
    model: '',
    start: '',
    end: '',
    ids: new Set<string>(),
    tools: {} as Record<string, number>,
    errors: 0,
    tokens: zero(),
    cost: 0,
    context: 0,
    events: [] as Event[],
    first: '',
  };
}

// Folds whole lines of a transcript into its running totals.
function feed(s: ReturnType<typeof fresh>, text: string) {
  for (const line of text.split('\n')) {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.timestamp) {
      s.start ||= e.timestamp;
      s.end = e.timestamp;
    }
    const content = e.message?.content;
    if (e.type === 'user') {
      if (!s.first) s.first = typeof content === 'string' ? content : (content?.find((c: any) => c.type === 'text')?.text ?? '');
      for (const c of Array.isArray(content) ? content : [])
        if (c.type === 'tool_result' && c.is_error) {
          s.errors++;
          const text = typeof c.content === 'string' ? c.content : (c.content?.[0]?.text ?? '');
          s.events.push({ t: e.timestamp, kind: 'error', name: 'error', detail: short(text.split('\n')[0]) });
        }
    }
    if (e.type !== 'assistant') continue;
    const m = e.message;
    if (m.model && m.model !== '<synthetic>') s.model = m.model;
    if (!s.ids.has(m.id)) {
      s.ids.add(m.id);
      const t = usageTokens(m.usage);
      for (const k of Object.keys(t) as (keyof Tokens)[]) s.tokens[k] += t[k];
      s.cost += tokensCost(s.model, t);
      s.context = t.input + t.read + t.write5m + t.write1h;
    }
    for (const c of content ?? []) {
      if (c.type === 'tool_use') {
        s.tools[c.name] = (s.tools[c.name] ?? 0) + 1;
        s.events.push({ t: e.timestamp, kind: 'tool', name: c.name, detail: short(describe(c)) });
      } else if (c.type === 'text' && c.text.trim()) {
        s.events.push({ t: e.timestamp, kind: 'text', name: 'says', detail: short(c.text.trim().split('\n')[0]) });
      }
    }
  }
}

// Transcripts only grow: each read parses just the lines added since the last one,
// so a live agent's multi-MB transcript doesn't block the server (and its terminals) on every poll.
const cache = new Map<string, { at: number; s: ReturnType<typeof fresh> }>();
function cached(file: string) {
  const size = statSync(file).size;
  let hit = cache.get(file);
  if (!hit || size < hit.at) cache.set(file, (hit = { at: 0, s: fresh() }));
  if (size === hit.at) return hit.s;
  const buf = Buffer.alloc(size - hit.at);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buf, 0, buf.length, hit.at);
  } finally {
    closeSync(fd);
  }
  // A line still being written waits for the next read.
  const end = buf.lastIndexOf(10) + 1;
  if (end) {
    feed(hit.s, buf.toString('utf8', 0, end));
    hit.at += end;
  }
  return hit.s;
}

const firstUser = (file: string) => {
  const head = readFileSync(file, 'utf8').slice(0, 64_000);
  for (const line of head.split('\n')) {
    if (!line.includes('"type":"user"')) continue;
    try {
      const c = JSON.parse(line).message?.content;
      return typeof c === 'string' ? c : (c?.find((x: any) => x.type === 'text')?.text ?? '');
    } catch {
      return '';
    }
  }
  return '';
};

const projectDir = () => join(homedir(), '.claude/projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
const subFiles = (dir: string, id: string) => {
  const subDir = join(dir, id, 'subagents');
  return existsSync(subDir) ? readdirSync(subDir).filter((x) => x.endsWith('.jsonl')).map((x) => join(subDir, x)) : [];
};

// One session so far, subagents included; null before it has a transcript.
export function sessionStats(id: string) {
  const dir = projectDir();
  const file = join(dir, `${id}.jsonl`);
  if (!existsSync(file)) return null;
  const s = cached(file);
  const t = s.tokens;
  return {
    cost: s.cost + subFiles(dir, id).reduce((a, f) => a + cached(f).cost, 0),
    turns: s.ids.size,
    tokens: t.input + t.output + t.write5m + t.write1h + t.read,
    context: s.context,
  };
}

const heads = new Map<string, string>();
export function sessions(v: string): Session[] {
  const dir = projectDir();
  if (!existsSync(dir)) return [];
  const matchers = Object.entries(KINDS).map(([kind, name]) => [kind as Kind, header(name, v)] as const);
  const out: Session[] = [];
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.jsonl'))) {
    const file = join(dir, f);
    if (!heads.has(file)) heads.set(file, firstUser(file));
    const first = heads.get(file)!;
    const hit = matchers.map(([k, re]) => [k, first.match(re)] as const).find(([, m]) => m);
    if (!hit) continue;
    const [kind, m] = hit;
    const s = cached(file);
    const id = f.replace('.jsonl', '');
    const subs = subFiles(dir, id);
    const subCost = subs.reduce((a, f) => a + cached(f).cost, 0);
    out.push({
      id,
      kind,
      phase: m![1] ?? '',
      model: s.model,
      start: s.start,
      end: s.end,
      turns: s.ids.size,
      tools: s.tools,
      errors: s.errors,
      tokens: s.tokens,
      context: s.context,
      cost: s.cost + subCost,
      subagents: subs.length,
      subagentCost: subCost,
      events: s.events.slice(-60),
    });
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}
