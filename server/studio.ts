import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, relative, resolve } from 'node:path';
import { cfg, tool } from './project';
import * as jobs from './jobs';

const PROFILE = cfg.studio.profile;
const SEEDANCE = tool.seedance;
const MEDIA = ['.mp4', '.mov', '.webm', '.png', '.jpg', '.jpeg', '.webp', '.gif'];

function game() {
  const f = join(PROFILE, 'game.json');
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
}

// Same default as studio/scripts/core/game.py.
export function library() {
  const lib = cfg.studio.library ?? game().library ?? `~/Movies/content-studio/${cfg.slug}`;
  return resolve(lib.replace(/^~/, homedir()));
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'job';

function walk(dir: string, depth: number): string[] {
  if (!existsSync(dir) || depth < 0) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.name.startsWith('.') ? [] : d.isDirectory() ? walk(join(dir, d.name), depth - 1) : MEDIA.includes(extname(d.name).toLowerCase()) ? [join(dir, d.name)] : [],
  );
}

const item = (lib: string) => (f: string) => {
  const s = statSync(f);
  return { path: relative(lib, f), name: basename(f), video: /\.(mp4|mov|webm)$/i.test(f), size: s.size, at: s.mtimeMs };
};

const takes = new Map<string, number>();
const alive = (pid?: number) => {
  try {
    return !!pid && process.kill(pid, 0);
  } catch {
    return false;
  }
};

export function overview() {
  const g = game();
  const lib = library();
  const at = item(lib);
  const shots = existsSync(join(lib, 'shots'))
    ? readdirSync(join(lib, 'shots')).filter((s) => existsSync(join(lib, 'shots', s, 'clip.mp4'))).map((s) => ({ ...at(join(lib, 'shots', s, 'clip.mp4')), name: s }))
    : [];
  return {
    profile: existsSync(join(PROFILE, 'game.json')) ? PROFILE : null,
    name: g.name ?? cfg.name,
    port: g.port ?? null,
    brand: g.brand ?? {},
    art: g.art ?? '',
    library: lib,
    plans: existsSync(join(PROFILE, 'plans')) ? readdirSync(join(PROFILE, 'plans')).filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json')) : [],
    deliveries: walk(join(lib, 'deliveries'), 3).map(at).sort((a, b) => b.at - a.at).slice(0, 120),
    ai: walk(join(lib, 'ai'), 0).map(at).sort((a, b) => b.at - a.at),
    shots: shots.sort((a, b) => b.at - a.at),
    pending: [...takes].filter(([, pid]) => alive(pid)).map(([name]) => name),
    jobs: jobs.list().filter((j) => j.kind === 'studio'),
  };
}

export function mediaFile(rel: string) {
  const lib = library();
  const file = resolve(lib, rel);
  if (!file.startsWith(lib + '/') || !MEDIA.includes(extname(file).toLowerCase()) || !existsSync(file)) return null;
  return file;
}

type NewJob = { type: string; title: string; brief: string; lengths?: string[]; ratios?: string[]; model?: string };

export function create(o: NewJob) {
  const title = String(o.title ?? '').trim();
  if (!title || !String(o.brief ?? '').trim()) throw new Error('Give it a name and a brief.');
  const out = join(library(), 'deliveries', slug(title));
  mkdirSync(out, { recursive: true });
  const text = jobs.prompt('studio', {
    TYPE: String(o.type ?? 'Video'), TITLE: title, BRIEF: o.brief.trim(),
    LENGTHS: o.lengths?.join(', ') || 'you pick', RATIOS: o.ratios?.join(', ') || '9:16',
    PROFILE, OUT: out,
  });
  return jobs.create('studio', `${o.type} · ${title}`, `studio:${slug(title)}`, text, o.model);
}

type Take = { prompt: string; seconds?: number; aspect?: string; image?: string; name?: string; dry?: boolean };

// Seedance takes go straight to the library's ai/ folder; --dry-run prints the cost guess without spending.
export function seedance(o: Take) {
  const prompt = String(o.prompt ?? '').trim();
  if (!prompt) throw new Error('Write a prompt.');
  if (!process.env.OPENROUTER_API_KEY) throw new Error('No OpenRouter key. Set it in Setup.');
  const dir = join(library(), 'ai');
  mkdirSync(dir, { recursive: true });
  const name = `${slug(o.name || prompt.split(/\s+/).slice(0, 4).join(' '))}-${Date.now().toString(36)}`;
  const args = [SEEDANCE, 'gen', '--prompt', prompt, '--seconds', String(Math.min(15, Math.max(2, Number(o.seconds) || 5))), '--aspect', ['9:16', '16:9', '1:1', '4:5'].includes(o.aspect!) ? o.aspect! : '9:16', '--out', join(dir, `${name}.mp4`)];
  const m = String(o.image ?? '').match(/^data:image\/(png|jpeg|webp);base64,(.+)$/);
  if (m) {
    const first = join(dir, `${name}-first.${m[1] === 'jpeg' ? 'jpg' : m[1]}`);
    writeFileSync(first, Buffer.from(m[2], 'base64'));
    args.push('--first', first);
  }
  if (o.dry) {
    const r = spawnSync('python3', [...args, '--dry-run'], { encoding: 'utf8', timeout: 60_000 });
    return { dry: (r.stdout + r.stderr).trim().slice(-2000) };
  }
  const fd = openSync(join(dir, `${name}.log`), 'w');
  const p = spawn('python3', args, { detached: true, stdio: ['ignore', fd, fd] });
  p.unref();
  takes.set(name, p.pid!);
  return { name };
}
