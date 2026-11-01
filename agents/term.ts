// Klin's agents run as interactive Claude Code inside tmux, on Klin's own tmux server.
// They keep running when the app or the browser goes away; the app attaches to them through a PTY.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const CONF = join(import.meta.dir, 'tmux.conf');
const BASE = ['-L', 'klin', '-f', CONF];

// Klin itself may run under Claude Code or tmux; its agents must not look nested.
function env() {
  const e: Record<string, string | undefined> = { ...process.env, TERM: 'xterm-256color' };
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'TMUX', 'TMUX_PANE']) delete e[k];
  return e;
}

const tmux = (...args: string[]) => spawnSync('tmux', [...BASE, ...args], { encoding: 'utf8', env: env() });

// `=` makes tmux match the name exactly, not as a prefix.
export const alive = (name: string) => tmux('has-session', '-t', `=${name}`).status === 0;

export function start(name: string, cwd: string, cmd: string[]) {
  const r = tmux('new-session', '-d', '-s', name, '-x', '200', '-y', '50', '-c', cwd, '--', ...cmd);
  if (r.status !== 0) throw new Error(r.stderr.trim() || 'tmux failed to start');
}

export const kill = (name: string) => void tmux('kill-session', '-t', `=${name}`);

export const clients = (name: string) => tmux('list-clients', '-t', `=${name}`).stdout.split('\n').filter(Boolean).length;

// Typed into the session as one paste, then sent.
export async function type(name: string, text: string) {
  const buf = `say-${name}`;
  const load = spawnSync('tmux', [...BASE, 'load-buffer', '-b', buf, '-'], { input: text, env: env() });
  if (load.status !== 0) throw new Error('tmux could not take the message');
  tmux('paste-buffer', '-p', '-d', '-b', buf, '-t', `=${name}`);
  await Bun.sleep(150);
  tmux('send-keys', '-t', `=${name}`, 'Enter');
}

export type Attached = { write: (data: string) => void; resize: (cols: number, rows: number) => void; close: () => void };

// One viewer: a tmux client in a PTY. Closing it detaches; the session lives on.
export function attach(name: string, cols: number, rows: number, onData: (d: Uint8Array) => void, onExit: () => void): Attached {
  const p = Bun.spawn(['tmux', ...BASE, 'attach-session', '-t', `=${name}`], {
    env: env(),
    terminal: { cols, rows, name: 'xterm-256color', data: (_, d) => onData(d) },
  });
  void p.exited.then(onExit);
  return {
    write: (d) => p.terminal?.write(d),
    resize: (c, r) => p.terminal?.resize(c, r),
    close: () => {
      p.kill();
      p.terminal?.close();
    },
  };
}
