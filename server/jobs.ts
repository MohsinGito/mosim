import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as term from '../agents/term';
import { sessionStats } from '../agents/transcripts';
import { jobDir, transcript, type Job } from '../stages/job';
import { cfg, prompt as fill, tool } from './project';

const ROOT = join(cfg.data, 'jobs');
const KINDS = ['character', 'animation', 'studio', 'audio', 'players', 'ask', 'style', 'feel', 'terminal'];

// Each job is one tmux session on Klin's tmux server.
const tty = (id: string) => `klin-${id}`;
const clean = (id: string) => id.replace(/[^\w-]/g, '');

const alive = (pid?: number) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

type Stats = { turns: number; tokens: number; context: number };

function read(id: string): (Job & { stats?: Stats }) | null {
  const f = join(jobDir(id), 'job.json');
  if (!existsSync(f)) return null;
  const j: Job & { stats?: Stats } = JSON.parse(readFileSync(f, 'utf8'));
  // A session killed from outside leaves "running" behind.
  if (j.step === 'running' && !(j.tmux ? term.alive(tty(j.id)) : alive(j.pid))) j.step = 'failed', j.note ??= 'stopped';
  const s = j.session ? sessionStats(j.session) : null;
  if (s) {
    j.stats = { turns: s.turns, tokens: s.tokens, context: s.context };
    // Interactive sessions report no cost: count it from the transcript.
    if (j.tmux) j.cost = s.cost;
  }
  return j;
}

const must = (id: string) => read(clean(id)) ?? (() => { throw new Error('No such job.'); })();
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
  return view(must(id));
}

// Starts the job's session: its prompt, a reply in say.txt, or the session as it was.
function run(j: Job) {
  term.start(tty(j.id), process.cwd(), ['bun', tool.job, j.id]);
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
  const j: Job = { id, kind, title: title.slice(0, 120), target, prompt: text, step: 'running', cost: 0, created: now, updated: now, tmux: true };
  if (model) j.model = model.replace(/[^\w.-]/g, '');
  write(j);
  return run(j);
}

// A blank terminal: plain Claude Code in the game folder, with Klin's guard.
export function blank() {
  const now = Date.now();
  const id = `terminal-${now.toString(36)}`;
  mkdirSync(jobDir(id), { recursive: true });
  const j: Job = { id, kind: 'terminal', title: 'New session', target: '', prompt: '', step: 'waiting', cost: 0, created: now, updated: now, tmux: true, untitled: true };
  write(j);
  return run(j);
}

// A reply from outside the terminal: typed into the live session, or it starts the session again with it.
export async function say(id: string, text: string) {
  const j = must(id);
  if (j.step === 'running') throw new Error('The agent is still working. Wait or stop it.');
  if (!text.trim()) throw new Error('Empty message.');
  if (term.alive(tty(j.id))) {
    await term.type(tty(j.id), text.trim());
    return view(j);
  }
  writeFileSync(join(jobDir(j.id), 'say.txt'), text.trim());
  return run(j);
}

// Ends the agent's session. Opening it again resumes the conversation.
export function stop(id: string) {
  const j = must(id);
  if (!term.alive(tty(j.id))) throw new Error('Not running.');
  term.kill(tty(j.id));
  if (j.step === 'running') Object.assign(j, { step: 'failed', note: 'stopped' });
  write(j);
  return view(j);
}

// Deletes a session from Klin: its terminal and its job. Claude's own transcript stays in ~/.claude.
export function remove(id: string) {
  const j = must(id);
  term.kill(tty(j.id));
  rmSync(jobDir(j.id), { recursive: true, force: true });
  return { deleted: j.id };
}

// A new terminal nobody typed into isn't kept.
export function discard(id: string) {
  const j = read(clean(id));
  const used = !j?.untitled || (j.session && existsSync(transcript(j.session)));
  return used ? { kept: true } : remove(j!.id);
}

// The app's terminal for a job. A job with no live session gets its conversation resumed first.
export async function terminal(id: string, cols: number, rows: number, onData: (d: Uint8Array) => void, onExit: () => void) {
  const j = must(id);
  if (!term.alive(tty(j.id))) {
    if (!j.session) throw new Error('This agent never started a session.');
    run(j);
    for (let i = 0; i < 20 && !term.alive(tty(j.id)); i++) await Bun.sleep(50);
  }
  const t = term.attach(tty(j.id), cols, rows, onData, onExit);
  return {
    ...t,
    // A finished agent's session isn't kept running once nobody is watching it.
    close: () => {
      t.close();
      setTimeout(() => {
        const now = read(j.id);
        if (!now || term.clients(tty(j.id))) return;
        if (now.untitled) discard(j.id);
        else if (now.step !== 'running' && now.step !== 'waiting') term.kill(tty(j.id));
      }, 500);
    },
  };
}
