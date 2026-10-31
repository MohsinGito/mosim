import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { start as artStart } from '../agents/art';
import { claudeDetached } from '../agents/claude';
import { check } from '../stages/plan';
import { cfg, prompt, tool } from './project';
import { ART, ROOT, agentPids, art, chatPids, json, read, review, reviewFile, runner, sh } from './data';

class Refused extends Error {}
export const isRefused = (e: unknown) => e instanceof Refused;
const refuse = (msg: string): never => {
  throw new Refused(msg);
};

const slugOk = (s: string) => /^[\w-]+$/.test(s) || refuse('bad slug');
const versionOk = (v: string) => /^V\d+$/.test(v) || refuse('bad version');

function detached(cmd: string, args: string[], log: string) {
  const fd = openSync(log, 'a');
  const p = spawn(cmd, args, { detached: true, stdio: ['ignore', fd, fd] });
  p.unref();
  return p.pid;
}

// Two agents editing the same tree at once breaks both.
function idle(v: string) {
  if (runner(v)) refuse('Klin is running a stage. Stop it first.');
  if (agentPids().length) refuse('An agent is still answering. Wait or stop it.');
}

type RunOpts = { mode?: 'next' | 'all' | 'phase'; phase?: string; commit?: boolean; model?: string; items?: number[] };

export function start(v: string, stage: string, o: RunOpts = {}) {
  versionOk(v);
  idle(v);
  if (!['plan', 'build', 'qa', 'fix'].includes(stage)) refuse('bad stage');
  if (stage !== 'plan' && !existsSync(join(cfg.plans, v, 'README.md'))) refuse('Plan this version first.');
  const args = [tool.stages, stage, v];
  if (stage === 'build' && o.mode === 'all') args.push('--all');
  if (stage === 'build' && o.mode === 'phase') args.push('--phase', String(o.phase).replace(/\D/g, '') || refuse('no phase'));
  if (stage === 'build' && o.commit) args.push('--commit');
  if (stage === 'fix') args.push('--items', (o.items ?? []).map(Number).filter(Boolean).join(',') || refuse('Pick at least one item.'));
  if (o.model) args.push('--model', o.model.replace(/[^\w.-]/g, ''));
  const dir = join(ROOT, v);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'klin.log'), `[app] bun ${args.slice(1).join(' ')}\n`, { flag: 'a' });
  return { pid: detached('bun', args, join(dir, 'klin.log')) };
}

export function answer(v: string, answers: { id: string; answer: string; note?: string }[], model?: string) {
  versionOk(v);
  if (!Array.isArray(answers) || !answers.length) refuse('No answers.');
  const clean = answers.map((a) => ({ id: String(a.id), answer: String(a.answer ?? '').slice(0, 2000), note: String(a.note ?? '').slice(0, 2000) }));
  idle(v);
  writeFileSync(join(ROOT, v, 'plan-answers.json'), JSON.stringify(clean, null, 2));
  return start(v, 'plan', { model });
}

export function planCheck(v: string) {
  versionOk(v);
  if (!existsSync(join(cfg.plans, v))) refuse('No plan folder yet.');
  mkdirSync(join(ROOT, v), { recursive: true });
  return check(v);
}

function tree(pid: number): number[] {
  const kids = sh('pgrep', ['-P', String(pid)]).split('\n').filter(Boolean).map(Number);
  return [...kids.flatMap(tree), pid];
}

const kill = (pid: number) => tree(pid).forEach((p) => spawnSync('kill', ['-TERM', String(p)]));

// Art jobs run detached on purpose and keep going; a rerun continues the saved session.
export function stop(v: string) {
  const pid = runner(v)?.pid ?? refuse('Klin is not running.');
  kill(pid);
  writeFileSync(join(ROOT, v, 'klin.log'), '[app] stopped by user\n', { flag: 'a' });
  return { stopped: pid };
}

export function setStep(v: string, n: string, step: string) {
  versionOk(v);
  idle(v);
  if (!['phase', 'gate'].includes(step)) refuse('step must be phase or gate');
  const file = join(ROOT, v, 'state.json');
  const state = json(file) ?? { version: v, cost: 0, phases: {} };
  const ps = (state.phases[n] ??= { step, art: [] });
  ps.step = step;
  delete ps.note;
  writeFileSync(file, JSON.stringify(state, null, 2));
  return { ok: true };
}

const claude = (text: string, log: string, resume?: string) => claudeDetached(text, log, { resume });

export function message(v: string, session: string, text: string) {
  versionOk(v);
  idle(v);
  if (!/^[\w-]+$/.test(session)) refuse('bad session');
  if (!text.trim()) refuse('Empty message.');
  return { pid: claude(text.trim(), join(ROOT, v, `chat-${session.slice(0, 8)}.log`), session) };
}

export function stopChat(session: string) {
  const pid = chatPids()[session] ?? refuse('That agent is not running.');
  kill(pid);
  return { stopped: pid };
}

export function reviewImage(slug: string, name: string, status: 'approved' | 'changes' | 'clear', note = '') {
  slugOk(slug);
  if (!/^[\w.-]+\.png$/.test(name)) refuse('bad image');
  const rv = review(slug);
  if (status === 'clear') delete rv.images[name];
  else rv.images[name] = { status, note: note.trim(), at: Date.now() };
  writeFileSync(reviewFile(slug), JSON.stringify(rv, null, 2));
  return rv;
}

// The redo brief keeps the header and only the rejected files, each with the reviewer's note.
export function redoArt(slug: string) {
  slugOk(slug);
  const rv = review(slug);
  const changed = Object.entries(rv.images).filter(([, r]) => r.status === 'changes');
  if (!changed.length) refuse('Mark at least one image "needs changes" first.');
  const notes = Object.fromEntries(changed);
  const brief = read(join(ART, slug, 'request.md')) ?? refuse('No brief for this slug.');
  const lines = brief.split('\n').flatMap((line) => {
    const name = line.match(/^- ([\w.-]+\.png)\b/)?.[1];
    if (!name) return [line];
    if (!notes[name]) return [];
    return notes[name].note ? [line, `  Reviewer: ${notes[name].note}`] : [line];
  });
  const redo = `${slug}-redo${rv.redos.length + 1}`;
  const dir = join(ART, redo);
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(ART, slug, 'reference'))) cpSync(join(ART, slug, 'reference'), join(dir, 'reference'), { recursive: true });
  writeFileSync(join(dir, 'request.md'), lines.join('\n'));
  artStart([redo]);
  for (const [name] of changed) rv.images[name].status = 'redoing';
  rv.redos.push({ slug: redo, files: changed.map(([n]) => n) });
  writeFileSync(reviewFile(slug), JSON.stringify(rv, null, 2));
  return { redo };
}

export function integrateRedo(v: string, phase: string, slug: string, redo: string) {
  versionOk(v);
  slugOk(slug);
  slugOk(redo);
  idle(v);
  const rv = review(slug);
  const entry = rv.redos.find((r) => r.slug === redo) ?? refuse('Unknown redo.');
  if (!['done', 'warning'].includes(art(redo).status)) refuse('The redo is not finished yet.');
  const vars = { PHASE: phase.replace(/\D/g, ''), VERSION: v, SLUG: slug, REDO: redo, FILES: entry.files.join(', ') };
  const text = prompt('art-redo', vars);
  entry.integrate = Date.now();
  for (const f of entry.files) if (rv.images[f]?.status === 'redoing') delete rv.images[f];
  writeFileSync(reviewFile(slug), JSON.stringify(rv, null, 2));
  return { pid: claude(text, join(ROOT, v, `phase-${vars.PHASE}-art-${redo}.log`)) };
}
