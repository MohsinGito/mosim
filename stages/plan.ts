import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tool } from '../server/project';
import { DIR, ROOT, VERSION, claude, live, log, prompt, save, state } from './agent';

type Question = { id: string; question: string; options?: { label: string }[] };
type Answer = { id: string; answer: string; note?: string };

const json = (f: string) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);

export function check(v: string) {
  const r = spawnSync('bun', [tool.planner, 'check', v], { encoding: 'utf8' });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  writeFileSync(join(ROOT, v, 'plan-check.log'), out);
  return { ok: r.status === 0, out };
}

// Answers are kept in plan-asked.json so the app can show what was decided.
function answersText(qs: Question[], as: Answer[]) {
  const asked = json(join(DIR, 'plan-asked.json')) ?? [];
  const lines = qs.map((q, i) => {
    const a = as.find((x) => x.id === q.id);
    asked.push({ ...q, answer: a?.answer ?? '', note: a?.note ?? '', at: Date.now() });
    const text = a?.answer ? `${a.answer}${a.note ? ` (${a.note})` : ''}` : 'no answer: decide from the source and say so in Why';
    return `${i + 1}. ${q.question}\n   Answer: ${text}`;
  });
  writeFileSync(join(DIR, 'plan-asked.json'), JSON.stringify(asked, null, 2));
  return `The user answered:\n\n${lines.join('\n')}\n\nWrite each into decisions.md (Why: "user, ${new Date().toISOString().slice(0, 10)}") and carry on.`;
}

export async function plan() {
  const ps = (state.plan ??= { step: 'running' });
  const qFile = join(DIR, 'plan-questions.json');
  const aFile = join(DIR, 'plan-answers.json');
  let text: string;
  if (ps.session && existsSync(aFile)) text = answersText(json(qFile) ?? [], json(aFile) ?? []);
  else if (ps.session && ps.step !== 'done') text = 'Carry on planning where you stopped.';
  else text = prompt('plan', { VERSION, QUESTIONS: qFile });
  rmSync(qFile, { force: true });
  rmSync(aFile, { force: true });

  ps.step = 'running';
  ps.note = undefined;
  save();
  live.step = 'planning';
  log(`plan ${VERSION}: ${ps.session ? 'continue' : 'start'}`);
  const r = await claude(text, join(DIR, 'plan-session.log'), {
    resume: ps.session,
    summary: join(DIR, 'plan-summary.md'),
    onSession: (id) => ((ps.session = id), save()),
  });
  if (r.code !== 0) return done('failed', `planner exited ${r.code}; see plan-session.log`);

  const qs = json(qFile);
  if (qs?.length) return done('questions', `${qs.length} question${qs.length > 1 ? 's' : ''} for you`);
  live.step = 'check';
  const c = check(VERSION);
  done(c.ok ? 'done' : 'failed', c.ok ? undefined : `check failed: ${c.out.trim().split('\n').at(-1)}`);
}

function done(step: 'questions' | 'done' | 'failed', note?: string) {
  state.plan!.step = step;
  state.plan!.note = note;
  save();
  log(`plan ${VERSION}: ${step}${note ? ` (${note})` : ''}`);
}
