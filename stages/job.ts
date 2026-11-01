#!/usr/bin/env bun
// bun <klin>/stages/job.ts <id>, inside the job's tmux session. Runs interactive Claude Code for one agent job:
// the first prompt, a reply the app left in say.txt, or just the session to carry on in. Hooks keep job.json current.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { claudeTui } from '../agents/claude';
import { KLIN, cfg, loadEnv } from '../server/project';

export type Job = {
  id: string; kind: string; title: string; target: string; prompt: string; model?: string;
  session?: string; step: 'queued' | 'running' | 'waiting' | 'done' | 'failed';
  cost: number; created: number; updated: number; last?: string; result?: string; note?: string; pid?: number;
  // Runs in tmux (older jobs ran headless and only have a pid).
  tmux?: boolean;
  // A blank terminal: named after the first thing the user types.
  untitled?: boolean;
};

export const jobDir = (id: string) => join(cfg.data, 'jobs', id);
// Claude Code's transcript of a session run from the game folder.
export const transcript = (session: string) => join(homedir(), '.claude/projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), `${session}.jsonl`);

// Every hook runs one small script that updates job.json.
export function hooks(file: string) {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const run = [{ hooks: [{ type: 'command', command: `bun ${q(join(KLIN, 'stages/job-hook.ts'))} ${q(resolve(file))}` }] }];
  const tools = [{ matcher: '*', hooks: run[0].hooks }];
  return JSON.stringify({ hooks: { UserPromptSubmit: run, PreToolUse: tools, PostToolUse: tools, Notification: run, Stop: run } });
}

if (import.meta.main) {
  loadEnv();
  const id = process.argv[2];
  const dir = jobDir(id ?? '');
  const file = join(dir, 'job.json');
  if (!id || !existsSync(file)) throw new Error('Usage: job.ts <id>');
  const load = (): Job => JSON.parse(readFileSync(file, 'utf8'));
  const job = load();

  const sayFile = join(dir, 'say.txt');
  const said = existsSync(sayFile) ? readFileSync(sayFile, 'utf8') : '';
  rmSync(sayFile, { force: true });
  // A started session is resumed; a new one gets its id up front, so the app knows its transcript.
  const started = !!job.session && existsSync(transcript(job.session));
  const text = said || (started ? '' : job.prompt);
  job.session ??= crypto.randomUUID();
  Object.assign(job, { tmux: true, pid: undefined, note: undefined, updated: Date.now(), ...(text ? { step: 'running' } : {}) });
  writeFileSync(file, JSON.stringify(job, null, 2));

  const args = claudeTui({ model: job.model, settings: hooks(file), name: job.title, ...(started ? { resume: job.session } : { session: job.session }) });
  const r = spawnSync('claude', [...args, ...(text ? ['--', text] : [])], { stdio: 'inherit' });

  // Claude quit (/exit, a crash): a turn in progress ends there.
  const now = load();
  if (now.step === 'running') Object.assign(now, { step: 'failed', note: r.status ? `claude exited ${r.status}` : 'ended' });
  now.updated = Date.now();
  writeFileSync(file, JSON.stringify(now, null, 2));
}
