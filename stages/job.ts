#!/usr/bin/env bun
// bun <klin>/stages/job.ts <id>. Starts or continues one agent job; the app writes say.txt for a reply.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeArgs, events, lastAction } from '../agents/claude';
import { cfg, loadEnv } from '../server/project';

export type Job = {
  id: string; kind: string; title: string; target: string; prompt: string; model?: string;
  session?: string; step: 'queued' | 'running' | 'waiting' | 'done' | 'failed';
  cost: number; created: number; updated: number; last?: string; result?: string; note?: string; pid?: number;
};

export const jobDir = (id: string) => join(cfg.data, 'jobs', id);

if (import.meta.main) {
  loadEnv();
  const id = process.argv[2];
  const dir = jobDir(id ?? '');
  const file = join(dir, 'job.json');
  if (!id || !existsSync(file)) throw new Error('Usage: job.ts <id>');
  const job: Job = JSON.parse(readFileSync(file, 'utf8'));
  const save = () => ((job.updated = Date.now()), writeFileSync(file, JSON.stringify(job, null, 2)));

  const sayFile = join(dir, 'say.txt');
  const text = existsSync(sayFile) ? readFileSync(sayFile, 'utf8') : job.session ? 'Carry on where you stopped.' : job.prompt;
  rmSync(sayFile, { force: true });
  Object.assign(job, { step: 'running', pid: process.pid, note: undefined });
  save();

  const p = spawn('claude', claudeArgs(text, { model: job.model, resume: job.session }), { stdio: ['ignore', 'pipe', 'pipe'] });
  let spent = 0;
  let lastSave = 0;
  p.stdout.on('data', events((e) => {
    if (e.type === 'system' && e.subtype === 'init' && !job.session) (job.session = e.session_id), save();
    if (e.type === 'assistant') {
      job.last = lastAction(e, 90) || job.last;
      if (Date.now() - lastSave > 2000) (lastSave = Date.now()), save();
    }
    if (e.type === 'result') {
      // total_cost_usd counts this process only.
      job.cost += (e.total_cost_usd ?? 0) - spent;
      spent = e.total_cost_usd ?? 0;
      job.result = e.result ?? job.result;
    }
  }));
  let err = '';
  p.stderr.on('data', (b: Buffer) => (err = (err + b.toString()).slice(-4000)));
  p.on('close', (code) => {
    job.pid = undefined;
    if (code !== 0) Object.assign(job, { step: 'failed', note: err.trim().split('\n').at(-1) || `claude exited ${code}` });
    else job.step = /^STATUS:\s*done\s*$/im.test(job.result ?? '') ? 'done' : 'waiting';
    save();
    process.exit(0);
  });
}
