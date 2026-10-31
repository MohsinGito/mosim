import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { costParts, describe, sessions, type Session } from '../agents/transcripts';
import { cfg } from './project';

export const ROOT = cfg.data;
const LENSES = ['ui', 'code', 'crash'];
export const ART = cfg.art.requests;

export const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : null);
export const json = (f: string) => JSON.parse(read(f) ?? 'null');
const mtime = (f: string) => (existsSync(f) ? statSync(f).mtimeMs : null);
const tail = (s: string | null, n: number) => (s ? s.trimEnd().split('\n').slice(-n).join('\n') : '');
export const sh = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8' }).stdout?.trim() ?? '';
const pngs = (d: string) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.png')).sort() : []);
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

const vdirs = (d: string) => (existsSync(d) ? readdirSync(d).filter((v) => /^V\d+$/.test(v)) : []);
const planned = () => vdirs(cfg.plans);
// A version being planned has state before it has a plan folder.
const started = () => vdirs(ROOT).filter((v) => existsSync(join(ROOT, v, 'state.json')));

export const versions = () => [...new Set([...planned(), ...started()])].sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
export const nextVersion = () => `V${Math.max(0, ...versions().map((v) => Number(v.slice(1)))) + 1}`;

export function latestVersion() {
  return started().sort((a, b) => mtime(join(ROOT, b, 'state.json'))! - mtime(join(ROOT, a, 'state.json'))!)[0] ?? versions()[0];
}

export function runner(v: string) {
  const pid = sh('pgrep', ['-f', `stages/klin\\.ts [a-z]+ ${v}( |$)`]).split('\n')[0];
  if (!pid) return null;
  const args = sh('ps', ['-o', 'args=', '-p', pid]).replace(/^.*klin\.ts /, '');
  return { pid: Number(pid), stage: args.split(' ')[0], args };
}

// Our claude -p sessions carry the release guard; the runner's own are excluded by the caller.
export function agentPids() {
  return sh('pgrep', ['-f', 'disallowedTools Bash\\(git push'])
    .split('\n')
    .filter(Boolean)
    .map((pid) => ({ pid: Number(pid), resume: sh('ps', ['-o', 'args=', '-p', pid]).match(/--resume ([\w-]+)/)?.[1] ?? null }));
}

export function chatPids() {
  const out: Record<string, number> = {};
  for (const a of agentPids()) if (a.resume) out[a.resume] = a.pid;
  return out;
}

export type Review = {
  images: Record<string, { status: 'approved' | 'changes' | 'redoing'; note?: string; at: number }>;
  redos: { slug: string; files: string[]; integrate?: number }[];
};
export const reviewFile = (slug: string) => join(ART, slug, 'review.json');
export const review = (slug: string): Review => ({ images: {}, redos: [], ...json(reviewFile(slug)) });

// "- name.png — what it shows" lines of a brief.
export function briefLines(slug: string) {
  const out: Record<string, string> = {};
  for (const m of (read(join(ART, slug, 'request.md')) ?? '').matchAll(/^- ([\w.-]+\.png)\s*[—-]\s*(.+)$/gm)) out[m[1]] = m[2];
  return out;
}

export function art(slug: string): any {
  const dir = join(ART, slug);
  const exit = read(`${dir}/.exit`)?.trim();
  const runs = existsSync(`${dir}/.runs`) ? readdirSync(`${dir}/.runs`).sort() : [];
  const run = runs.at(-1);
  const brief = briefLines(slug);
  const delivered = pngs(`${dir}/in`);
  const drafts = run ? pngs(`${dir}/.runs/${run}/generated`) : [];
  const rv = review(slug);
  const images = [...new Set([...Object.keys(brief), ...delivered, ...drafts])].map((name) => ({
    name,
    brief: brief[name] ?? '',
    path: delivered.includes(name) ? `in/${name}` : drafts.includes(name) ? `.runs/${run}/generated/${name}` : null,
    state: delivered.includes(name) ? 'delivered' : drafts.includes(name) ? 'draft' : 'pending',
    review: rv.images[name] ?? null,
  }));
  const gen = json(`${dir}/generation.json`);
  const warned = exit === '2' && gen?.assets?.length && !gen.missing?.length && !gen.validation_errors?.length;
  const started = existsSync(dir) && (exit != null || existsSync(`${dir}/.codex.out`));
  return {
    slug,
    title: (read(`${dir}/request.md`) ?? '').match(/^# (.+)$/m)?.[1] ?? slug,
    status: !started ? 'queued' : exit == null ? 'generating' : exit === '0' ? 'done' : warned ? 'warning' : 'failed',
    warning: warned ? gen.error : null,
    error: exit && exit !== '0' && !warned ? artError(gen, delivered.length, drafts.length) : null,
    started: mtime(`${dir}/request.md`),
    ended: mtime(`${dir}/.exit`),
    images,
    references: pngs(`${dir}/reference`).map((name) => `reference/${name}`),
    redos: rv.redos.map((r) => ({ ...r, art: art(r.slug) })),
    codex: run ? codexUsage(read(`${dir}/.runs/${run}/events.jsonl`), run) : null,
  };
}

function artError(gen: any, delivered: number, drafts: number) {
  if (gen?.error) return String(gen.error);
  const missing = gen?.missing?.length ?? 0;
  const made = delivered || drafts;
  if (missing) return `Codex finished without delivering ${missing} image${missing > 1 ? 's' : ''}${made ? `; ${made} draft${made > 1 ? 's' : ''} found in its run` : ''}.`;
  return gen?.validation_errors?.[0] ?? 'Codex failed. See .codex.out in the art folder.';
}

// Codex bills the ChatGPT plan, not dollars: tokens and plan-limit use come from its session rollout.
function codexUsage(events: string | null, run: string) {
  const thread = events?.match(/"thread_id":"([^"]+)"/)?.[1];
  const day = run.match(/^(\d{4})(\d{2})(\d{2})/);
  if (!thread || !day) return null;
  const dir = join(homedir(), '.codex/sessions', day[1], day[2], day[3]);
  const f = existsSync(dir) ? readdirSync(dir).find((x) => x.endsWith(`${thread}.jsonl`)) : null;
  const text = f ? read(join(dir, f))! : '';
  const last = text.lastIndexOf('"type":"token_count"');
  if (last < 0) return null;
  const end = text.indexOf('\n', last);
  try {
    const info = JSON.parse(text.slice(text.lastIndexOf('\n', last) + 1, end < 0 ? undefined : end)).payload;
    const t = info.info?.total_token_usage ?? {};
    return {
      model: text.match(/"model":"([^"]+)"/)?.[1] ?? '',
      tokens: { total: t.total_tokens ?? 0, input: t.input_tokens ?? 0, cached: t.cached_input_tokens ?? 0, output: t.output_tokens ?? 0 },
      plan: info.rate_limits?.plan_type ?? '',
      fiveHour: info.rate_limits?.primary?.used_percent ?? null,
      week: info.rate_limits?.secondary?.used_percent ?? null,
    };
  } catch {
    return null;
  }
}

const step = (s: string | undefined) => s ?? 'todo';

function sessionView(s: Session, chats: Record<string, number>) {
  const { id, kind, phase, model, start, end, turns, errors, tools, tokens, context, cost, subagents, subagentCost } = s;
  return {
    id, kind, phase, model, start, end, turns, errors, tokens, context, cost, subagents, subagentCost,
    parts: costParts(model, tokens),
    tools: Object.values(tools).reduce((a, b) => a + b, 0),
    toolCounts: tools,
    chatting: !!chats[id],
  };
}

// Plans written before Klin have no plan state: a README means it was planned.
function planStatus(v: string, dir: string, state: any, all: any[]) {
  const plan = join(cfg.plans, v);
  const files = existsSync(plan) ? readdirSync(plan).filter((f) => f.endsWith('.md')).sort() : [];
  const check = read(join(dir, 'plan-check.log'));
  const lines = (check ?? '').split('\n');
  return {
    step: state.plan?.step ?? (files.includes('README.md') ? 'done' : 'todo'),
    note: state.plan?.note ?? '',
    session: state.plan?.session ?? null,
    questions: json(join(dir, 'plan-questions.json')) ?? [],
    asked: json(join(dir, 'plan-asked.json')) ?? [],
    summary: read(join(dir, 'plan-summary.md')),
    check: check == null ? null : {
      at: mtime(join(dir, 'plan-check.log')),
      errors: lines.filter((l) => l.startsWith('error:')).map((l) => l.slice(6).trim()),
      warns: lines.filter((l) => l.startsWith('warn:')).map((l) => l.slice(5).trim()),
      summary: lines.filter(Boolean).at(-1) ?? '',
    },
    files: files.map((f) => ({ name: f, path: join(plan, f), at: mtime(join(plan, f)) })),
    sessions: all.filter((s) => s.kind === 'plan'),
  };
}

function qaStatus(v: string, dir: string, state: any, all: any[]) {
  const q = state.qa;
  return {
    step: q?.step ?? 'todo',
    note: q?.note ?? '',
    items: q?.items ?? [],
    gate: read(join(dir, 'qa-gate.md')),
    doc: existsSync(join(cfg.plans, v, 'qa-bugs.md')) ? join(cfg.plans, v, 'qa-bugs.md') : null,
    summary: read(join(dir, 'qa-summary.md')),
    findings: json(join(dir, 'qa-findings.json')) ?? [],
    testers: LENSES.map((lens) => {
      const report = read(join(dir, `qa-${lens}.md`));
      return {
        lens,
        step: q?.testers?.[lens]?.step ?? 'todo',
        session: q?.testers?.[lens]?.session ?? null,
        report: report ? `qa-${lens}.md` : null,
        found: (report?.match(/^### /gm) ?? []).length,
      };
    }),
    sessions: all.filter((s) => ['qa', 'lead', 'qafix'].includes(s.kind)),
  };
}

export function status(v: string) {
  const dir = join(ROOT, v);
  const state = json(join(dir, 'state.json')) ?? { phases: {} };
  const run = runner(v);
  const live = run ? json(join(dir, 'live.json')) : null;
  const agents = run ? [] : agentPids();
  const chats = run ? {} : chatPids();
  const all = sessions(v).map((s) => sessionView(s, chats));
  const plan = join(cfg.plans, v);
  const files = existsSync(plan) ? readdirSync(plan).filter((f) => /^phase-\d+-.+\.md$/.test(f)) : [];
  const logs = existsSync(dir) ? readdirSync(dir).filter((l) => l.endsWith('.log')) : [];
  const phases = files
    .map((f) => {
      const n = f.match(/^phase-(\d+)/)![1];
      const ps = state.phases?.[n];
      const slugs = (ps?.art?.length ? ps.art : (json(join(dir, `phase-${n}-art.json`)) ?? [])) as string[];
      return {
        n,
        file: join(plan, f),
        name: f.replace(/^phase-\d+-|\.md$/g, '').replaceAll('-', ' '),
        step: step(ps?.step),
        note: ps?.note ?? '',
        session: ps?.session ?? null,
        art: slugs.map(art),
        logs: logs.filter((l) => l.startsWith(`phase-${n}-`)).map((l) => ({ name: l, at: mtime(join(dir, l)) })),
        summary: read(join(dir, `phase-${n}-summary.md`)),
        sessions: all.filter((s) => ['build', 'fix', 'art'].includes(s.kind) && s.phase === n),
      };
    })
    .sort((a, b) => Number(a.n) - Number(b.n));
  return {
    version: v,
    plansDir: cfg.plans,
    versions: versions(),
    next: nextVersion(),
    planned: existsSync(join(plan, 'README.md')),
    now: Date.now(),
    runner: run ? { ...run, live } : null,
    chats: Object.keys(chats),
    agentBusy: agents.length > 0,
    release: read(join(dir, 'release.md')),
    reportedCost: state.cost ?? 0,
    runnerLog: tail(read(join(dir, 'klin.log')), 80),
    logs: logs.filter((l) => !/^(phase|plan|qa)-/.test(l)),
    planLogs: logs.filter((l) => l.startsWith('plan-')),
    qaLogs: logs.filter((l) => l.startsWith('qa-')),
    git: {
      branch: sh('git', ['branch', '--show-current']),
      stat: tail(sh('git', ['diff', '--stat', 'HEAD']), 1),
    },
    plan: planStatus(v, dir, state, all),
    phases,
    qa: qaStatus(v, dir, state, all),
  };
}

const projectDir = () => join(homedir(), '.claude/projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));

const resultText = (c: any) =>
  typeof c.content === 'string' ? c.content : (c.content ?? []).map((x: any) => x.text ?? '').join('\n');

// The whole session as chat items; tool results are folded into their tool call.
export function messages(id: string) {
  const file = join(projectDir(), `${id.replace(/[^\w-]/g, '')}.jsonl`);
  if (!existsSync(file)) return { items: [], mtime: null };
  const items: any[] = [];
  const tools = new Map<string, any>();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.isMeta || e.isSidechain) continue;
    const content = e.message?.content;
    if (e.type === 'user') {
      if (typeof content === 'string') {
        items.push({ kind: 'user', t: e.timestamp, text: content });
        continue;
      }
      for (const c of content ?? []) {
        if (c.type === 'text' && c.text.trim()) items.push({ kind: 'user', t: e.timestamp, text: c.text });
        if (c.type === 'tool_result') {
          const tool = tools.get(c.tool_use_id);
          if (tool) Object.assign(tool, { result: short(resultText(c), 1500), error: !!c.is_error });
        }
      }
    }
    if (e.type !== 'assistant') continue;
    for (const c of content ?? []) {
      if (c.type === 'text' && c.text.trim()) items.push({ kind: 'text', t: e.timestamp, text: c.text });
      if (c.type === 'tool_use') {
        const tool = { kind: 'tool', t: e.timestamp, name: c.name, detail: short(describe(c), 400), result: null, error: false };
        tools.set(c.id, tool);
        items.push(tool);
      }
    }
  }
  return { items: items.slice(-600), mtime: mtime(file) };
}
