import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { castFiles } from './cast';
import { project } from './project';

const KINETO = resolve(import.meta.dir, '../..');
export const SAMPLES = join(KINETO, 'examples');
const TYPES: Record<string, string> = {
  '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.atlas': 'text/plain', '.skel': 'application/octet-stream',
};

export interface Target { name: string; skeleton: string; atlas: string }
export interface Reply { status: number; body: string | Buffer; type: string }

/** Finds the atlas for a skeleton: --atlas, same base name, or the only/closest .atlas beside it. */
function findAtlas(skeleton: string, given?: string): string {
  if (given) return resolve(given);
  const dir = dirname(skeleton), base = basename(skeleton, extname(skeleton));
  if (existsSync(join(dir, `${base}.atlas`))) return join(dir, `${base}.atlas`);
  const atlases = readdirSync(dir).filter((f) => f.endsWith('.atlas'));
  const best = atlases.find((a) => base.startsWith(basename(a, '.atlas'))) ?? (atlases.length === 1 ? atlases[0] : undefined);
  if (!best) throw new Error(`No atlas for ${skeleton}; pass --atlas <file>`);
  return join(dir, best);
}

/** A character dir (out/<name>.json), a .json/.skel path, or a folder holding one skeleton file. */
export function resolveSkeleton(arg: string, atlas?: string): Target {
  const abs = resolve(arg);
  if (abs.endsWith('.skel') && existsSync(abs)) return { name: basename(abs, '.skel'), skeleton: abs, atlas: findAtlas(abs, atlas) };
  const p = project(arg);
  if (existsSync(p.json)) return { name: p.name, skeleton: p.json, atlas: findAtlas(p.json, atlas) };
  const files = existsSync(abs) && statSync(abs).isDirectory()
    ? readdirSync(abs).filter((f) => f.endsWith('.json') || f.endsWith('.skel')) : [];
  if (files.length === 1) return resolveSkeleton(join(abs, files[0]), atlas);
  throw new Error(`No skeleton at ${p.json}`);
}

/** An example's export folder: `out/` for a character folder, else the folder itself. */
const sampleDir = (name: string) => (existsSync(join(SAMPLES, name, 'out')) ? join(SAMPLES, name, 'out') : join(SAMPLES, name));

/** Example skeletons in examples/<name>/ (or its out/): one .json or .skel plus its atlas and pages. */
function samples() {
  if (!existsSync(SAMPLES)) return null;
  return readdirSync(SAMPLES, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => {
    const files = readdirSync(sampleDir(d.name));
    const skeleton = files.find((f) => f.endsWith('.json')) ?? files.find((f) => f.endsWith('.skel'));
    const atlas = files.find((f) => f.endsWith('.atlas'));
    return skeleton && atlas ? [{ name: d.name, skeleton, atlas }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The editor's API over one skeleton or a cast of folders (cast mode re-scans per request).
 * `handle` takes a path under /api/ and returns null for paths it doesn't own.
 */
export function editorApi(paths: string[], atlas?: string) {
  const roots = paths.map((p) => resolve(p));
  const root = roots[0] ?? null;
  let single: Target | null = null;
  if (roots.length === 1) {
    try {
      single = resolveSkeleton(paths[0], atlas);
    } catch (e) {
      if (!existsSync(root!) || !statSync(root!).isDirectory()) throw e;
    }
  }
  const target = (url: URL): Target | null => {
    if (single) return single;
    if (!root) return null;
    const cast = castFiles(roots);
    const name = url.searchParams.get('c') ?? [...cast.keys()][0];
    const file = name ? cast.get(name) : undefined;
    return file ? resolveSkeleton(file) : null;
  };
  const reply = (status: number, body: string | Buffer, type = 'application/json'): Reply => ({ status, body, type });
  const file = (f: string | null) =>
    f && existsSync(f) && statSync(f).isFile() ? reply(200, readFileSync(f), TYPES[extname(f)] ?? 'application/octet-stream') : reply(404, 'missing', 'text/plain');
  /** files/<group>/<name>/<file>: group is `sample` (examples/<name>), `fx` (an example's effect art) or `project`. */
  const fileFor = (url: URL, parts: string[]): string | null => {
    const [group, name, f] = parts.map((s) => basename(decodeURIComponent(s)));
    if (group === 'sample') return join(sampleDir(name), f);
    if (group === 'fx') return join(SAMPLES, name, 'fx', f);
    const t = group === 'project' ? target(url) : null;
    return t ? join(dirname(f.endsWith('.atlas') || /\.(png|webp)$/.test(f) ? t.atlas : t.skeleton), f) : null;
  };
  const save = (t: Target, body: string) => {
    if (!t.skeleton.endsWith('.json')) throw new Error('Binary skeletons are view-only');
    const json = JSON.parse(body);
    // A shipped export has no review folder: keep its backup out of the game's assets.
    const out = basename(dirname(t.skeleton)) === 'out';
    const review = out ? join(dirname(t.skeleton), '..', 'review') : join(tmpdir(), 'kineto-backups');
    mkdirSync(review, { recursive: true });
    copyFileSync(t.skeleton, join(review, `.backup-${t.name}.json`));
    writeFileSync(t.skeleton, JSON.stringify(json, null, 2));
    return t.skeleton;
  };

  async function handle(url: URL, method: string, body: () => Promise<string>): Promise<Reply | null> {
    const sub = url.pathname.replace(/^.*?\/api\//, '');
    const parts = sub.split('/');
    try {
      if (parts[0] === 'files' && parts.length === 4) return file(fileFor(url, parts.slice(1)));
      if (sub === 'samples') return reply(200, JSON.stringify({ dir: SAMPLES, samples: samples(), hasProject: !!root }));
      if (sub !== 'project' && sub !== 'skeleton') return null;
      const t = target(url);
      if (!t) {
        const msg = !root ? 'No project' : castFiles(roots).size ? `No character ${url.searchParams.get('c')}` : `No characters in ${root}`;
        return reply(404, msg, 'text/plain');
      }
      if (sub === 'project' && method === 'GET') {
        return reply(200, JSON.stringify({
          name: t.name,
          cast: single || !root ? undefined : [...castFiles(roots).keys()],
          skeleton: basename(t.skeleton),
          atlas: basename(t.atlas),
          path: t.skeleton,
        }));
      }
      if (sub === 'skeleton' && method === 'PUT') {
        try {
          return reply(200, JSON.stringify({ ok: true, path: save(t, await body()) }));
        } catch (e) {
          return reply(400, JSON.stringify({ ok: false, error: String(e) }));
        }
      }
    } catch (e) {
      return reply(500, String(e), 'text/plain');
    }
    return null;
  }

  return { handle, roots, single, count: () => castFiles(roots).size };
}
