import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobDir, type Job } from '../stages/job';
import { cfg, prompt as fill, tool } from './project';
import { messages } from './data';

const ROOT = join(cfg.data, 'jobs');
const KINDS = ['character', 'animation', 'studio', 'audio', 'players', 'ask'];

const alive = (pid?: number) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function read(id: string): Job | null {
  const f = join(jobDir(id), 'job.json');
  if (!existsSync(f)) return null;
  const j: Job = JSON.parse(readFileSync(f, 'utf8'));
  // A runner killed from outside leaves "running" behind.
  if (j.step === 'running' && !alive(j.pid)) j.step = 'failed', j.note ??= 'stopped';
  return j;
}

const write = (j: Job) => writeFileSync(join(jobDir(j.id), 'job.json'), JSON.stringify(j, null, 2));
const view = ({ prompt, ...j }: Job) => ({ ...j, result: j.result?.replace(/^STATUS:.*$/im, '').trim() });

export function list(target?: string) {
  if (!existsSync(ROOT)) return [];
  return readdirSync(ROOT)
    .map(read)
    .filter((j): j is Job => !!j && (!target || j.target === target))
    .sort((a, b) => b.updated - a.updated)
    .map(view);
}

export function get(id: string) {
  const j = read(id.replace(/[^\w-]/g, ''));
  if (!j) throw new Error('No such job.');
  return { ...view(j), messages: j.session ? messages(j.session).items : [] };
}

function run(j: Job) {
  const fd = openSync(join(jobDir(j.id), 'runner.log'), 'a');
  const p = spawn('bun', [tool.job, j.id], { detached: true, stdio: ['ignore', fd, fd] });
  p.unref();
  j.step = 'running';
  j.pid = p.pid;
  write(j);
  return view(j);
}

export function prompt(name: string, vars: Record<string, string>) {
  return fill('base', vars) + '\n\n' + fill(name, vars);
}

// Two agents on the same target would fight over its files.
export function create(kind: string, title: string, target: string, text: string, model?: string) {
  if (!KINDS.includes(kind)) throw new Error('bad kind');
  const busy = list(target).find((j) => j.step === 'running');
  if (busy && target) throw new Error(`"${busy.title}" is still working on ${target}. Wait or stop it.`);
  const slug = (target || title).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30);
  const id = `${kind}-${slug}-${Date.now().toString(36)}`;
  mkdirSync(jobDir(id), { recursive: true });
  const now = Date.now();
  const j: Job = { id, kind, title: title.slice(0, 120), target, prompt: text, step: 'queued', cost: 0, created: now, updated: now };
  if (model) j.model = model.replace(/[^\w.-]/g, '');
  return run(j);
}

export function say(id: string, text: string) {
  const j = read(id.replace(/[^\w-]/g, '')) ?? (() => { throw new Error('No such job.'); })();
  if (j.step === 'running') throw new Error('The agent is still working. Wait or stop it.');
  if (!text.trim()) throw new Error('Empty message.');
  writeFileSync(join(jobDir(j.id), 'say.txt'), text.trim());
  return run(j);
}

export function stop(id: string) {
  const j = read(id.replace(/[^\w-]/g, ''));
  if (!j?.pid || !alive(j.pid)) throw new Error('Not running.');
  const tree = (pid: number): number[] => [
    ...spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number).flatMap(tree),
    pid,
  ];
  for (const p of tree(j.pid)) spawnSync('kill', ['-TERM', String(p)]);
  return { stopped: j.pid };
}
