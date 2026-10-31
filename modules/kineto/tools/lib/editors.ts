import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

/** A running editor: `bun <skill>/tools/kineto.ts [run] editor ...`. */
const EDITOR_CMD = /^\S*\bbun\s+\S*tools\/kineto\.ts\s+(run\s+)?editor(\s|$)/;
const EXIT_WAIT_MS = 2000, POLL_MS = 50;

/** Sends a signal; false when the process is already gone. */
function signal(pid: number, sig: NodeJS.Signals | 0) {
  try {
    process.kill(pid, sig);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw e;
  }
}
const alive = (pid: number) => signal(pid, 0);

/** Pids of other Kineto editor processes on this machine (any copy of the skill, any port). */
export function editorPids(): number[] {
  if (process.platform === 'win32') return [];
  const ps = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  if (ps.status !== 0) throw new Error(`ps failed: ${ps.stderr}`);
  return ps.stdout.split('\n').flatMap((line) => {
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    const pid = m ? Number(m[1]) : 0;
    return m && pid !== process.pid && EDITOR_CMD.test(m[2]) ? [pid] : [];
  });
}

/** Stops every other editor: SIGCONT (a suspended one can't handle SIGTERM), SIGTERM, then SIGKILL if it hangs. */
export async function stopEditors(): Promise<number[]> {
  const pids = editorPids();
  for (const pid of pids) if (signal(pid, 'SIGCONT')) signal(pid, 'SIGTERM');
  const end = Date.now() + EXIT_WAIT_MS;
  while (pids.some(alive) && Date.now() < end) await sleep(POLL_MS);
  for (const pid of pids) signal(pid, 'SIGKILL');
  return pids;
}
