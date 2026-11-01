// Every Klin project on this machine, like an editor's Open Recent. No game is loaded here, so the welcome page uses it too.
//   bun projects.ts pick [dir]     the game `klin` should open: dir's, else cwd's, else the most recent ('' = none). Exit 3: dir has none.
//   bun projects.ts init [dir] [name]   set Klin up in a folder; prints its path
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const KLIN = resolve(import.meta.dir, '..');
const MAX = 20;
export const LOG = join(process.env.TMPDIR ?? '/tmp', 'klin.log');
// The server last started from here, if it died before taking over (on success it stops this one first).
let opening: { path: string; failed?: string } | null = null;

type Entry = { path: string; name: string; opened: number };
export type Project = Entry & { branch: string };

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
const HOME = real(homedir());
const STORE = join(HOME, '.klin', 'projects.json');
const expand = (p: string) => resolve(p.replace(/^~(?=$|\/)/, HOME));
const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

export const configOf = (dir: string) => [join(dir, '.klin', 'klin.json'), join(dir, 'klin.json')].find(existsSync) ?? null;

// The game around a folder: the nearest one up with a klin.json (inside .klin counts as the game around it).
export function findUp(dir: string) {
  for (let d = real(expand(dir)); ; d = dirname(d)) {
    if (basename(d) === '.klin' && existsSync(join(d, 'klin.json'))) return dirname(d);
    if (configOf(d)) return d;
    if (dirname(d) === d) return null;
  }
}

// A project's name from its klin.json; null if it has none or it doesn't parse.
function nameOf(dir: string) {
  const f = configOf(dir);
  try {
    const name = f && JSON.parse(readFileSync(f, 'utf8')).name;
    return typeof name === 'string' && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

const load = (): Entry[] => {
  try {
    return JSON.parse(readFileSync(STORE, 'utf8')).recent ?? [];
  } catch {
    return [];
  }
};
const save = (list: Entry[]) => {
  mkdirSync(dirname(STORE), { recursive: true });
  writeFileSync(STORE, JSON.stringify({ recent: list.slice(0, MAX) }, null, 2) + '\n');
};

export function remember(path: string, name: string) {
  const p = real(path);
  save([{ path: p, name, opened: Date.now() }, ...load().filter((e) => e.path !== p)]);
}

export function forget(path: string) {
  save(load().filter((e) => e.path !== real(path)));
}

const branchOf = (dir: string) => spawnSync('git', ['-C', dir, 'branch', '--show-current'], { encoding: 'utf8' }).stdout?.trim() ?? '';

// Newest first; projects that moved or lost their klin.json drop out.
export function recent(): Project[] {
  return load().filter((e) => configOf(e.path)).map((e) => ({ ...e, name: nameOf(e.path) ?? e.name, branch: branchOf(e.path) }));
}

// A folder seen from the picker: is it (or is it inside) a project, and what would it be called?
export function inspect(path: string) {
  const dir = expand(path);
  if (!isDir(dir)) return { path: dir, exists: false, game: null, name: '' };
  const game = findUp(dir);
  let name = game ? nameOf(game) ?? basename(game) : '';
  if (!game) {
    try {
      name = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name ?? '';
    } catch {}
    name = (name.replace(/^@[^/]+\//, '') || basename(dir)).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return { path: real(dir), exists: true, game, name };
}

// Folders under a typed path, for the picker's autocomplete.
export function complete(q: string) {
  const full = expand(q || '~');
  const [dir, pre] = q.endsWith('/') || !q ? [full, ''] : [dirname(full), basename(full).toLowerCase()];
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => (e.isDirectory() || (e.isSymbolicLink() && isDir(join(dir, e.name)))) && e.name !== 'node_modules')
      .filter((e) => (pre.startsWith('.') || !e.name.startsWith('.')) && e.name.toLowerCase().startsWith(pre))
      .slice(0, 200)
      .map((e) => ({ path: join(dir, e.name), name: e.name, game: !!configOf(join(dir, e.name)) }))
      .sort((a, b) => Number(b.game) - Number(a.game) || a.name.localeCompare(b.name))
      .slice(0, 40);
  } catch {
    return [];
  }
}

// Set Klin up in a folder: a .klin/ that ignores itself, with a klin.json holding just the name (everything else has defaults).
export function init(path: string, name?: string) {
  const dir = expand(path);
  if (!isDir(dir)) throw new Error(`No folder at ${dir}`);
  const have = findUp(dir);
  if (have) return have;
  const n = (name ?? '').trim() || inspect(dir).name;
  mkdirSync(join(dir, '.klin'), { recursive: true });
  if (!existsSync(join(dir, '.klin', '.gitignore'))) writeFileSync(join(dir, '.klin', '.gitignore'), '*\n');
  writeFileSync(join(dir, '.klin', 'klin.json'), JSON.stringify({ name: n }, null, 2) + '\n');
  return real(dir);
}

// The macOS folder dialog; null when cancelled or elsewhere.
export function browse() {
  if (process.platform !== 'darwin') return null;
  const r = spawnSync('osascript', [
    '-e', 'tell application "Finder"', '-e', 'activate',
    '-e', 'set f to POSIX path of (choose folder with prompt "Open a game folder")', '-e', 'end tell', '-e', 'return f',
  ], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim().replace(/(.)\/$/, '$1') : null;
}

// Open a project: a fresh server starts on it, and replaces this one (it stops older copies once it's ready).
export function open(path: string, opts: { setup?: boolean; name?: string; port: number; current?: string | null }) {
  const at = inspect(path);
  if (!at.exists) throw new Error(`No folder at ${at.path}`);
  const game = at.game ?? (opts.setup ? init(at.path, opts.name) : null);
  if (!game) throw new Error('No Klin project in that folder yet.');
  const name = nameOf(game);
  if (!name) throw new Error(`${configOf(game)} needs a "name" (and must be valid JSON).`);
  remember(game, name);
  if (opts.current && real(opts.current) === game) return { path: game, name, same: true };
  const log = openSync(LOG, 'a');
  const at0 = statSync(LOG).size;
  const child = spawn('bun', [join(KLIN, 'server/server.ts')], {
    cwd: game,
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, KLIN_GAME: game, PORT: String(opts.port) },
  });
  const me: NonNullable<typeof opening> = (opening = { path: game });
  child.on('exit', (code) => {
    const out = readFileSync(LOG, 'utf8').slice(at0).trim();
    me.failed = out.split('\n').filter((l) => /error|Error/.test(l)).slice(-3).join('\n') || `It stopped (exit ${code}).`;
  });
  child.unref();
  return { path: game, name, same: false, log: LOG };
}

// /api/projects*, served by both the app and the welcome page.
export async function handle(req: Request, url: URL, current: string | null, port: number): Promise<Response | null> {
  if (!url.pathname.startsWith('/api/projects')) return null;
  const err = (e: unknown, code = 400) => Response.json({ error: (e as Error).message ?? String(e) }, { status: code });
  const origin = req.headers.get('origin');
  if (req.method !== 'GET' && origin && new URL(origin).host !== url.host) return err(new Error('forbidden'), 403);
  const b: any = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  try {
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /api/projects': return Response.json({ current: current && real(current), home: HOME, canBrowse: process.platform === 'darwin', recent: recent() });
      case 'GET /api/projects/opening': return Response.json(opening);
      case 'GET /api/projects/complete': return Response.json(complete(url.searchParams.get('q') ?? ''));
      case 'POST /api/projects/inspect': return Response.json(inspect(String(b.path ?? '')));
      case 'POST /api/projects/browse': {
        const path = browse();
        return Response.json(path ? inspect(path) : null);
      }
      case 'POST /api/projects/open': return Response.json(open(String(b.path ?? ''), { setup: !!b.setup, name: b.name, port, current }));
      case 'POST /api/projects/forget': return Response.json(forget(String(b.path ?? '')) ?? recent());
    }
  } catch (e) {
    return err(e);
  }
  return err(new Error('not found'), 404);
}

if (import.meta.main) {
  const [cmd, arg = '', name] = process.argv.slice(2);
  if (cmd === 'pick') {
    if (arg) {
      const game = findUp(arg);
      if (!game) process.exit(3);
      console.log(game);
    } else {
      const here = findUp(process.cwd());
      const last = here ? null : recent()[0];
      if (last) console.error(`No Klin project here; opening ${last.name} (recent). Set this folder up with: klin init`);
      console.log(here ?? last?.path ?? '');
    }
  } else if (cmd === 'init') {
    try {
      const game = init(arg || '.', name);
      remember(game, nameOf(game)!);
      console.error(`Klin is set up in ${game} (.klin/klin.json)`);
      console.log(game);
    } catch (e) {
      console.error((e as Error).message);
      process.exit(1);
    }
  } else {
    console.error('usage: projects.ts pick [dir] | init [dir] [name]');
    process.exit(1);
  }
}
