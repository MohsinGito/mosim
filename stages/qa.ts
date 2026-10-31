import { spawn, spawnSync } from 'node:child_process';
import { existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cfg } from '../server/project';
import { DIR, VERSION, claude, gate, gateName, live, log, opt, prompt, run, save, state, type QaState } from './agent';
import { phaseFiles } from './build';

export const LENSES = ['ui', 'code', 'crash'];
const PORTS: Record<string, number> = { ui: 9301, code: 9302, crash: 9303 };

const listening = (port: number) => !!spawnSync('lsof', [`-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).stdout.trim();

// Left running after QA: the user may want to play the build.
async function servers() {
  const list = Object.entries(cfg.dev).filter(([, s]) => s?.cmd && s.port) as [string, { cmd: string; port: number }][];
  for (const [name, s] of list) {
    if (listening(s.port)) continue;
    const fd = openSync(join(DIR, `qa-dev-${name}.log`), 'a');
    spawn('sh', ['-c', s.cmd], { detached: true, stdio: ['ignore', fd, fd] }).unref();
    log(`qa: started ${s.cmd}`);
  }
  const up = () => list.every(([, s]) => listening(s.port));
  for (let i = 0; i < 90 && !up(); i++) await Bun.sleep(1000);
  return up();
}

function context() {
  const phases = phaseFiles(VERSION);
  const built = phases.filter((p) => state.phases[p.n]?.step === 'done').map((p) => p.n);
  const gateText = existsSync(join(DIR, 'qa-gate.md')) ? readFileSync(join(DIR, 'qa-gate.md'), 'utf8') : '';
  return {
    PHASES: phases.map((p) => `\`${p.file}\``).join(', '),
    CONTEXT: `Built phases (gate passed): ${built.join(', ') || 'none'}. Not built: ${phases.filter((p) => !built.includes(p.n)).map((p) => p.n).join(', ') || 'none'}.\n\n${gateText}`,
  };
}

function step(q: QaState, s: QaState['step'], note?: string) {
  q.step = s;
  q.note = note;
  live.step = s;
  save();
  log(`qa ${VERSION}: ${s}${note ? ` (${note})` : ''}`);
}

export async function qa() {
  // A finished round starts over; a stopped one picks up where it was.
  const old = state.qa;
  const q: QaState = (state.qa = old && ['gate', 'testing', 'verify'].includes(old.step) ? old : { step: 'gate', testers: {} });

  if (q.step === 'gate') {
    const lines = [];
    for (const cmd of cfg.gate) {
      const r = await run('sh', ['-c', cmd], join(DIR, `qa-gate-${gateName(cmd)}.log`));
      lines.push(`- ${cmd}: ${r.code === 0 ? 'pass' : `FAIL\n\n\`\`\`\n${r.tail.slice(-1500)}\n\`\`\``}`);
    }
    writeFileSync(join(DIR, 'qa-gate.md'), `Gate:\n${lines.join('\n')}\n`);
    step(q, 'testing');
  }

  if (q.step === 'testing') {
    if (!(await servers())) return step(q, 'failed', 'game servers did not start; see qa-dev*.log');
    const ctx = context();
    await Promise.all(
      LENSES.filter((l) => q.testers[l]?.step !== 'done').map(async (lens) => {
        const t = (q.testers[lens] ??= { step: 'running' });
        const resume = t.session;
        t.step = 'running';
        const vars = { ...ctx, VERSION, LENS: lens, PLAYER: `qa-${lens}`, PORT: String(PORTS[lens]), OUT: join(DIR, `qa-${lens}.md`) };
        const text = resume ? 'Carry on testing and finish your report.' : prompt('qa-common', vars) + '\n\n' + prompt(`qa-${lens}`, vars);
        const r = await claude(text, join(DIR, `qa-${lens}-session.log`), { resume, agent: lens, onSession: (id) => ((t.session = id), save()) });
        t.step = r.code === 0 ? 'done' : 'failed';
        save();
      }),
    );
    const failed = LENSES.filter((l) => q.testers[l].step !== 'done');
    if (failed.length) return step(q, 'failed', `tester ${failed.join(', ')} stopped early; run QA again to continue`);
    step(q, 'verify');
  }

  if (q.step === 'verify') {
    const vars = { ...context(), VERSION, DIR, FINDINGS: join(DIR, 'qa-findings.json') };
    const r = await claude(q.lead ? 'Carry on verifying and finish qa-bugs.md and the findings file.' : prompt('qa-lead', vars), join(DIR, 'qa-lead-session.log'), {
      resume: q.lead,
      agent: 'lead',
      summary: join(DIR, 'qa-summary.md'),
      onSession: (id) => ((q.lead = id), save()),
    });
    if (r.code !== 0 || !existsSync(join(DIR, 'qa-findings.json'))) return step(q, 'failed', 'lead did not finish; run QA again to continue');
    step(q, 'review', 'pick what to fix');
  }
}

export async function fix() {
  const q = state.qa;
  if (!q || !['review', 'done', 'failed', 'fixing'].includes(q.step)) throw new Error('Run QA first.');
  const items = (opt('items') ?? '').split(',').map(Number).filter(Boolean);
  if (!items.length) throw new Error('No items: --items 1,2,5');
  q.items = items;
  step(q, 'fixing');
  const vars = { VERSION, ITEMS: items.join(', '), FINDINGS: join(DIR, 'qa-findings.json') };
  const r = await claude(prompt('qa-fix', vars), join(DIR, 'qa-fix-session.log'), {
    agent: 'fix',
    summary: join(DIR, 'qa-fix-summary.md'),
    onSession: (id) => ((q.fix = id), save()),
  });
  if (r.code !== 0) return step(q, 'failed', 'fix session stopped early; see qa-fix-session.log');
  live.step = 'gate';
  let err = await gate('qa-fix');
  if (err) {
    log('qa fix: gate failed, one more try');
    await claude(`The gate fails:\n\n\`\`\`\n${err}\n\`\`\`\n\nFix the cause. Don't weaken tests.`, join(DIR, 'qa-fix-session-2.log'), { resume: q.fix, agent: 'fix' });
    err = await gate('qa-fix');
  }
  if (err) return step(q, 'failed', `gate failed after fixes: ${err.split('\n')[0]}`);
  step(q, 'done');
}
