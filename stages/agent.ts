// Shared by every stage: state, logs, prompts, gate and `claude -p` sessions.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeArgs } from '../agents/claude';
import { tokensCost, usageTokens } from '../agents/transcripts';
import { cfg } from '../server/project';

export { prompt } from '../server/project';
export const ROOT = cfg.data;

export type PhaseState = { step: 'phase' | 'gate' | 'done' | 'failed'; art: string[]; note?: string; session?: string };
export type PlanState = { step: 'running' | 'questions' | 'done' | 'failed'; session?: string; note?: string };
export type Tester = { step: 'running' | 'done' | 'failed'; session?: string };
export type QaState = {
  step: 'gate' | 'testing' | 'verify' | 'review' | 'fixing' | 'done' | 'failed';
  testers: Record<string, Tester>;
  lead?: string;
  fix?: string;
  items?: number[];
  note?: string;
};
export type State = { version: string; cost: number; plan?: PlanState; phases: Record<string, PhaseState>; qa?: QaState };

export let VERSION = '';
export let DIR = '';
export let state: State;
export const args = process.argv.slice(2);
export const flag = (name: string) => args.includes(`--${name}`);
export const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

export const live = { stage: '', phase: '-', step: 'start', tokens: 0, cost: 0, model: '', last: '', started: Date.now(), agents: {} as Record<string, string> };

export function init(version: string, stage: string) {
  VERSION = version;
  DIR = join(ROOT, version);
  mkdirSync(DIR, { recursive: true });
  const file = join(DIR, 'state.json');
  state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version, cost: 0, phases: {} };
  state.cost ??= 0;
  state.phases ??= {};
  live.stage = stage;
  const progress = setInterval(() => console.log(progressLine()), 5 * 60_000);
  // For ui/server.ts.
  const writeLive = () => writeFileSync(join(DIR, 'live.json'), JSON.stringify({ ...live, min: Math.round((Date.now() - live.started) / 60000), k: Math.round(live.tokens / 1000) }));
  const timer = setInterval(writeLive, 10_000);
  writeLive();
  process.on('exit', () => {
    clearInterval(progress);
    clearInterval(timer);
    rmSync(join(DIR, 'live.json'), { force: true });
  });
}

export const save = () => writeFileSync(join(DIR, 'state.json'), JSON.stringify(state, null, 2));
export const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
export const progressLine = () =>
  `progress: ${live.stage} · ${live.stage === 'build' ? `phase ${live.phase} · ` : ''}${live.step} · ${Math.round((Date.now() - live.started) / 60000)} min · $${state.cost.toFixed(2)} + ~$${live.cost.toFixed(2)} live (${Math.round(live.tokens / 1000)}k tokens) · ${live.last}`;

export function run(cmd: string, cmdArgs: string[], logFile: string, onLine?: (line: string) => void): Promise<{ code: number; tail: string }> {
  return new Promise((resolve) => {
    let out = '';
    let buf = '';
    const p = spawn(cmd, cmdArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', (b: Buffer) => {
      out += b.toString();
      if (!onLine) return;
      buf += b.toString();
      const lines = buf.split('\n');
      buf = lines.pop()!;
      lines.forEach(onLine);
    });
    p.stderr.on('data', (b: Buffer) => (out += b.toString()));
    p.on('close', (code) => {
      writeFileSync(logFile, out);
      resolve({ code: code ?? 1, tail: out.slice(-6000) });
    });
  });
}

export async function gate(prefix: string) {
  for (const cmd of cfg.gate) {
    const r = await run('sh', ['-c', cmd], join(DIR, `${prefix}-gate-${gateName(cmd)}.log`));
    if (r.code !== 0) return `${cmd} failed:\n${r.tail}`;
  }
  return null;
}

export const gateName = (cmd: string) => cmd.split(/\s+/).at(-1)!.replace(/\W+/g, '-');

type ClaudeOpts = { resume?: string; onSession?: (id: string) => void; summary?: string; agent?: string };

// Several sessions can run at once (QA testers): each tracks its own cumulative cost.
export async function claude(text: string, logFile: string, o: ClaudeOpts = {}) {
  const model = opt('model');
  const seen = new Set<string>();
  let total = 0;
  let mine = { tokens: 0, cost: 0 };
  let result = '';
  const onLine = (line: string) => {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (e.type === 'system' && e.subtype === 'init') o.onSession?.(e.session_id);
    if (e.type === 'assistant') {
      const m = e.message ?? {};
      if (m.model) live.model = m.model;
      if (!seen.has(m.id)) {
        seen.add(m.id);
        const t = usageTokens(m.usage);
        const add = { tokens: t.input + t.output + t.write5m + t.write1h, cost: tokensCost(live.model, t) };
        mine = { tokens: mine.tokens + add.tokens, cost: mine.cost + add.cost };
        live.tokens += add.tokens;
        live.cost += add.cost;
      }
      for (const c of m.content ?? []) {
        let last = '';
        if (c.type === 'tool_use') last = `${c.name} ${(c.input?.command ?? c.input?.file_path ?? '').slice(0, 60)}`;
        else if (c.type === 'text' && c.text.trim()) last = c.text.trim().split('\n')[0].slice(0, 80);
        if (!last) continue;
        live.last = last;
        if (o.agent) live.agents[o.agent] = last;
      }
    }
    if (e.type === 'result') {
      // total_cost_usd is cumulative for this process; add only the new part.
      state.cost += (e.total_cost_usd ?? 0) - total;
      total = e.total_cost_usd ?? 0;
      live.tokens -= mine.tokens;
      live.cost -= mine.cost;
      mine = { tokens: 0, cost: 0 };
      result = e.result ?? result;
      if (o.summary && e.result) writeFileSync(o.summary, e.result);
      save();
    }
  };
  const r = await run(
    'claude',
    claudeArgs(text, { model, resume: o.resume }),
    logFile,
    onLine,
  );
  return { code: r.code, result };
}
