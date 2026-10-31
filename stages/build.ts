import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cfg } from '../server/project';
import { DIR, VERSION, claude, flag, gate, live, log, opt, progressLine, prompt, run, save, state, type PhaseState } from './agent';

export const phaseFiles = (v: string) =>
  readdirSync(join(cfg.plans, v))
    .map((f) => f.match(/^phase-(\d+)-.+\.md$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => ({ n: m[1], file: join(cfg.plans, v, m[0]) }))
    .sort((a, b) => Number(a.n) - Number(b.n));

function fail(ps: PhaseState, note: string) {
  ps.step = 'failed';
  ps.note = note;
  save();
  log(note);
  return false;
}

// The session only exits after art is integrated or has failed, so exit = finished, never "waiting".
async function runPhase(n: string, file: string) {
  const ps = (state.phases[n] ??= { step: 'phase', art: [] });
  const artList = join(DIR, `phase-${n}-art.json`);
  const vars = { PHASE: n, FILE: file, VERSION, ART_LIST: artList };
  live.phase = n;
  if (ps.step === 'failed') ps.step = 'gate';

  if (ps.step === 'phase') {
    live.step = 'session';
    // A phase with a session already started continues it; the session owns art and finishing.
    const resume = ps.session;
    log(`phase ${n}: ${resume ? 'continue session' : 'session (build + art + integrate)'}`);
    const r = await claude(prompt(resume ? 'continue' : 'phase', vars), join(DIR, `phase-${n}-session${resume ? '-continue' : ''}.log`), {
      resume,
      summary: join(DIR, `phase-${n}-summary.md`),
      onSession: (id) => ((ps.session = id), save()),
    });
    if (r.code !== 0) return fail(ps, `build session exited ${r.code}; see phase-${n}-session log`);
    ps.art = existsSync(artList) ? JSON.parse(readFileSync(artList, 'utf8')) : [];
    ps.step = 'gate';
    save();
  }

  live.step = 'gate';
  log(`phase ${n}: gate`);
  let err = await gate(`phase-${n}`);
  if (err) {
    live.step = 'fix';
    log(`phase ${n}: gate failed, one fix try`);
    await claude(prompt('fix', { ...vars, ERROR: err }), join(DIR, `phase-${n}-fix.log`));
    err = await gate(`phase-${n}`);
  }
  if (err) return fail(ps, `gate failed: ${err.split('\n')[0]}`);
  if (flag('commit')) {
    await run('git', ['add', '-A', '.'], join(DIR, 'git.log'));
    await run('git', ['commit', '-m', `${VERSION} phase ${n}`], join(DIR, 'git.log'));
  }
  ps.step = 'done';
  ps.note = undefined;
  save();
  log(`phase ${n}: done`);
  return true;
}

export async function build() {
  const phases = phaseFiles(VERSION);
  const only = opt('phase');
  const todo = phases.filter((p) => (only ? p.n === only : state.phases[p.n]?.step !== 'done'));
  if (!todo.length) log('nothing to do');
  for (const p of todo) {
    if (!(await runPhase(p.n, p.file))) {
      console.log(progressLine());
      process.exit(1);
    }
    // Default: stop after each phase so the user can look before the next.
    if (!flag('all')) break;
  }
  console.log(progressLine());

  // All phases built: write the user's release steps, never run them.
  if (phases.every((p) => state.phases[p.n]?.step === 'done')) {
    const last = readFileSync(phases.at(-1)!.file, 'utf8');
    const steps = last.split(/^## Release/m)[1]?.split(/^## /m)[0]?.trim() ?? '(no ## Release section in the last phase)';
    writeFileSync(join(DIR, 'release.md'), `# ${VERSION} ready to release\n\nNothing was released.\n\n${steps}\n`);
    log(`BUILT: ${VERSION} every phase done. Next: QA.`);
  }
}
