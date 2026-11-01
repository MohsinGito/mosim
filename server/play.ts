// The Play tab: the game's dev servers (klin.json `dev`), checked, started and stopped from the app.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, openSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { cfg } from './project';

type Dev = { cmd: string; port: number };
const devs = () => Object.entries(cfg.dev).filter(([, s]) => s?.cmd && s.port) as [string, Dev][];
// The page the tab shows: the client, or the server when a game serves itself.
const game = () => cfg.dev.client ?? cfg.dev.server;
const logFile = (name: string) => join(cfg.data, `play-dev-${name}.log`);

// A TCP probe, not lsof: it runs on every poll and must not block the server.
const up = (port: number) => new Promise<boolean>((ok) => {
  const s = connect({ port, host: 'localhost', autoSelectFamily: true });
  const done = (v: boolean) => (s.destroy(), ok(v));
  s.setTimeout(600);
  s.once('connect', () => done(true));
  s.once('error', () => done(false));
  s.once('timeout', () => done(false));
});

// Process groups this app started, so Stop leaves other copies alone when it can.
const started = new Map<string, { pid: number; at: number }>();
const tail = (f: string, n = 40) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').slice(-n).join('\n').trim() : '');

export async function status() {
  const g = game();
  const list = await Promise.all(devs().map(async ([name, s]) => ({ name, port: s.port, cmd: s.cmd, up: await up(s.port), since: started.get(name)?.at ?? 0 })));
  const live = !!g && (await up(g.port));
  // Starting until it answers; after 90 s it has failed, and the log says why.
  const starting = !live && list.some((d) => !d.up && d.since && Date.now() - d.since < 90_000);
  const failed = !live && !starting && list.some((d) => !d.up && d.since);
  const log = failed || starting ? list.filter((d) => d.since).map((d) => tail(logFile(d.name))).join('\n').trim() : '';
  return { configured: !!g, url: g ? `http://localhost:${g.port}/` : '', port: g?.port ?? 0, live, starting, failed, log, servers: list, designWidth: cfg.qa.designWidth };
}

export async function start() {
  if (!devs().length) throw new Error('No dev servers in klin.json. Add dev.client { cmd, port }.');
  for (const [name, s] of devs()) {
    if (await up(s.port)) continue;
    const fd = openSync(logFile(name), 'w');
    const p = spawn('sh', ['-c', s.cmd], { detached: true, stdio: ['ignore', fd, fd] });
    p.unref();
    if (p.pid) started.set(name, { pid: p.pid, at: Date.now() });
  }
  return status();
}

export async function stop() {
  for (const [name, s] of devs()) {
    const mine = started.get(name);
    started.delete(name);
    if (mine) {
      try {
        process.kill(-mine.pid, 'SIGTERM');
        continue;
      } catch {}
    }
    // Started elsewhere (QA, a terminal): stop whatever listens on its port.
    const pids = spawnSync('lsof', [`-iTCP:${s.port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).stdout.split('\n').map(Number).filter(Boolean);
    for (const pid of pids) try { process.kill(pid, 'SIGTERM'); } catch {}
  }
  for (let i = 0; i < 20 && (await Promise.all(devs().map(([, s]) => up(s.port)))).some(Boolean); i++) await Bun.sleep(150);
  return status();
}
