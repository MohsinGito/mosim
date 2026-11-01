import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { KLIN, cfg, deps, readEnv, type Tool } from './project';

const LOGS = join(cfg.data, 'setup');
const latest = new Map<string, { v: string | null; at: number }>();
const installs = new Map<string, number>();

const num = (s: string | null) => s?.match(/\d+(\.\d+){0,2}/)?.[0] ?? null;
function older(a: string, b: string) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Registry lookups are slow: refresh in the background, at most every 6 h.
function latestOf(url: string, pick: (j: any) => string | undefined) {
  const hit = latest.get(url);
  if (!hit || Date.now() - hit.at > 6 * 3600_000) {
    latest.set(url, { v: hit?.v ?? null, at: Date.now() });
    fetch(url, { signal: AbortSignal.timeout(8000) })
      .then((r) => r.json())
      .then((j: any) => latest.set(url, { v: num(pick(j) ?? null), at: Date.now() }))
      .catch(() => {});
  }
  return latest.get(url)!.v;
}

const which = (t: Tool) => (t.bin ? Bun.which(t.bin) ?? t.paths?.find(existsSync) ?? null : null);

// Where a tool came from decides both its newest version and how to update it:
// a Homebrew copy only updates through brew, and only to what brew ships (claude-code is the stable channel).
type Source = { url: string; pick: (j: any) => string | undefined; update: string };
function source(t: Tool, path: string | null): Source | null {
  if (!path || !t.npm) return null;
  let real = path;
  try {
    real = realpathSync(path);
  } catch {}
  const cask = real.match(/\/Caskroom\/([^/]+)\//)?.[1];
  if (cask) return { url: `https://formulae.brew.sh/api/cask/${cask}.json`, pick: (j) => j.version, update: `brew upgrade --cask ${cask}` };
  const formula = real.match(/\/Cellar\/([^/]+)\//)?.[1];
  if (formula) return { url: `https://formulae.brew.sh/api/formula/${formula}.json`, pick: (j) => j.versions?.stable, update: `brew upgrade ${formula}` };
  // Claude's own installer follows the channel in its settings and updates itself.
  if (t.id === 'claude' && real.includes('/.local/share/claude/')) {
    let channel = 'latest';
    try {
      channel = JSON.parse(readFileSync(join(homedir(), '.claude/settings.json'), 'utf8')).autoUpdatesChannel === 'stable' ? 'stable' : 'latest';
    } catch {}
    return { url: `https://registry.npmjs.org/${t.npm}/${channel}`, pick: (j) => j.version, update: 'claude update' };
  }
  return { url: `https://registry.npmjs.org/${t.npm}/latest`, pick: (j) => j.version, update: `npm i -g ${t.npm}@latest` };
}

function check(t: Tool) {
  const path = which(t);
  let version: string | null = null;
  let found = false;
  if (t.file) {
    found = existsSync(isAbsolute(t.file) ? t.file : join(KLIN, t.file));
    if (found && t.file.endsWith('package.json')) version = JSON.parse(readFileSync(join(KLIN, t.file), 'utf8')).version;
  } else if (path) {
    const r = spawnSync(path, t.args ?? ['--version'], { encoding: 'utf8', timeout: 8000 });
    found = r.status === 0;
    version = found ? num(`${r.stdout}\n${r.stderr}`) : null;
  }
  const from = found ? source(t, path) : null;
  const newest = from ? latestOf(from.url, from.pick) : null;
  const tooOld = !!(found && version && /^\d/.test(t.want) && older(version, t.want));
  const behind = !!(found && version && t.want === 'latest' && newest && older(version, newest));
  let auth: { ok: boolean; text: string } | null = null;
  if (found && path && t.auth) {
    const r = spawnSync(path, t.auth, { encoding: 'utf8', timeout: 8000 });
    const text = `${r.stdout}${r.stderr}`.trim();
    let j: any = null;
    try {
      j = JSON.parse(text);
    } catch {}
    const ok = r.status === 0 && (j ? !!j.loggedIn : !/not logged/i.test(text));
    auth = { ok, text: j ? `${j.loggedIn ? 'Signed in' : 'Signed out'}${j.authMethod ? ` (${j.authMethod})` : ''}` : text.split('\n')[0].slice(0, 120) };
  }
  const pid = installs.get(t.id);
  const status = !found ? 'missing' : tooOld ? 'old' : auth && !auth.ok ? 'signed-out' : behind ? 'update' : 'ok';
  return {
    id: t.id, name: t.name, for: t.for, want: t.want, version, latest: newest, path, status,
    auth, install: t.install, update: from?.update ?? t.update ?? null, login: t.login ?? null,
    running: !!(pid && alive(pid)),
    log: existsSync(join(LOGS, `${t.id}.log`)) ? readFileSync(join(LOGS, `${t.id}.log`), 'utf8').slice(-3000) : null,
  };
}

const mask = (v: string) => (v.length > 10 ? `${v.slice(0, 4)}…${v.slice(-4)}` : '••••');

let cached: { at: number; data: ReturnType<typeof scan> } | null = null;

// Checks spawn a dozen processes: cached briefly unless asked fresh or an install is running.
export function setup(fresh = false) {
  const busy = [...installs.values()].some(alive);
  if (fresh || busy || !cached || Date.now() - cached.at > 30_000) cached = { at: Date.now(), data: scan() };
  return cached.data;
}

function scan() {
  const file = readEnv();
  const tools = deps.tools.map(check);
  const keys = deps.keys.map((k) => {
    const v = file[k.id] || process.env[k.id] || '';
    return { ...k, set: !!v, masked: v ? mask(v) : '', from: file[k.id] ? 'Klin .env' : v ? 'shell' : null };
  });
  const missing = tools.filter((t) => t.status === 'missing' || t.status === 'old' || t.status === 'signed-out').length + keys.filter((k) => !k.set).length;
  return { tools, keys, missing, updates: tools.filter((t) => t.status === 'update').length };
}

// Commands come from deps.json only; the client names a tool, never a command.
export function install(id: string, action: 'install' | 'update') {
  const t = deps.tools.find((x) => x.id === id);
  const cmd = t && (action === 'update' ? source(t, which(t))?.update ?? t.update ?? t.install : t.install);
  if (!cmd) throw new Error('unknown tool');
  if (installs.has(id) && alive(installs.get(id)!)) throw new Error('Already running.');
  mkdirSync(LOGS, { recursive: true });
  const fd = openSync(join(LOGS, `${id}.log`), 'w');
  const p = spawn('bash', ['-lc', `echo "$ ${cmd.replace(/"/g, '\\"')}"; ${cmd}`], { detached: true, stdio: ['ignore', fd, fd] });
  p.unref();
  installs.set(id, p.pid!);
  return { pid: p.pid };
}
