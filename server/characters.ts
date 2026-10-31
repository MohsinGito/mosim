import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { KLIN, cfg, tool } from './project';
import { editorApi } from '../modules/kineto/tools/lib/editor-api';
import * as jobs from './jobs';

const SRC = cfg.characters.source;
const SHIP = cfg.characters.shipped;
const KINETO = tool.kineto;

const nameOk = (n: string) => {
  if (!/^[a-z][a-z0-9_]{1,30}$/.test(n)) throw new Error('Name: lowercase letters, digits or _ (it becomes a folder and a code key).');
  return n;
};
const dirs = (d: string) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name) : []);
const files = (d: string, ext: string) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(ext)).sort() : []);

// The export the game or editor loads: source out/ first, else the shipped copy.
function exportDir(name: string) {
  const out = join(SRC, name, 'out');
  if (existsSync(join(out, `${name}.json`))) return out;
  if (existsSync(join(SHIP, name, `${name}.json`))) return join(SHIP, name);
  return null;
}

const animCache = new Map<string, { at: number; anims: string[]; skins: string[] }>();
function exported(name: string): { anims: string[]; skins: string[] } {
  const dir = exportDir(name);
  if (!dir) return { anims: [], skins: [] };
  const file = join(dir, `${name}.json`);
  const at = statSync(file).mtimeMs;
  const hit = animCache.get(file);
  if (hit?.at === at) return hit;
  const j = JSON.parse(readFileSync(file, 'utf8'));
  const skins = Array.isArray(j.skins) ? j.skins.map((s: any) => s.name) : Object.keys(j.skins ?? {});
  const v = { at, anims: Object.keys(j.animations ?? {}), skins };
  animCache.set(file, v);
  return v;
}

function summary(name: string) {
  const dir = join(SRC, name);
  const source = existsSync(dir);
  const shipped = existsSync(join(SHIP, name, `${name}.json`));
  const exp = exported(name);
  const motions = files(join(dir, 'motions'), '.json').map((f) => basename(f, '.json'));
  const gifs = files(join(dir, 'review'), '.gif').map((f) => basename(f, '.gif'));
  const parts = files(join(dir, 'parts'), '.png').length;
  const running = jobs.list(name).find((j) => j.step === 'running');
  const steps = {
    brief: source && existsSync(join(dir, 'brief.md')) ? 'done' : shipped ? 'skip' : 'todo',
    art: parts || shipped || exp.anims.length ? 'done' : 'todo',
    rig: existsSync(join(dir, 'rig.json')) || exp.anims.length ? 'done' : 'todo',
    animate: exp.anims.length ? 'done' : 'todo',
    review: gifs.length ? 'done' : shipped ? 'skip' : 'todo',
    ship: shipped ? 'done' : 'todo',
  };
  const anims = [...new Set([...exp.anims, ...motions])].sort().map((a) => ({
    name: a,
    spec: motions.includes(a),
    exported: exp.anims.includes(a),
    gif: gifs.includes(a) ? `/char-review?c=${name}&f=${a}.gif` : null,
    sheet: existsSync(join(dir, 'review', `${a}-sheet.png`)) ? `/char-review?c=${name}&f=${a}-sheet.png` : null,
  }));
  return {
    name, source, shipped, parts, steps, anims, skins: exp.skins,
    playable: !!exportDir(name),
    reference: ['reference.png', ...files(dir, '').filter((f) => /^concept\.(png|jpg|webp)$/.test(f))].filter((f) => existsSync(join(dir, f))).map((f) => `/char-review?c=${name}&f=${f}`)[0] ?? null,
    job: running ? { id: running.id, title: running.title, last: running.last ?? '' } : null,
    updated: Math.max(...[dir, join(SHIP, name)].filter((d) => existsSync(d)).map((d) => statSync(d).mtimeMs)),
  };
}

export const list = () =>
  [...new Set([...dirs(SRC), ...dirs(SHIP)])]
    .filter((n) => /^[a-z][a-z0-9_]*$/.test(n))
    .map(summary)
    .filter((c) => c.source || c.shipped)
    .sort((a, b) => b.updated - a.updated);

export function detail(name: string) {
  const c = summary(nameOk(name));
  const dir = join(SRC, name);
  const read = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
  return { ...c, dir: c.source ? dir : join(SHIP, name), brief: read('brief.md'), plan: read('plan.md'), jobs: jobs.list(name) };
}

// /char-file?c=wick&f=wick.atlas: the export. /char-review: the source folder's review images.
export function exportFile(name: string, f: string) {
  const dir = exportDir(nameOk(name));
  const file = dir && join(dir, basename(f));
  return file && existsSync(file) ? file : null;
}
export function reviewFile(name: string, f: string) {
  const safe = basename(f);
  const dir = join(SRC, nameOk(name));
  const file = /^(reference\.png|concept\.(png|jpg|webp))$/.test(safe) ? join(dir, safe) : join(dir, 'review', safe);
  return existsSync(file) ? file : null;
}

const ROLES: Record<string, string> = {
  hero: 'player hero', enemy: 'enemy', boss: 'boss', npc: 'NPC or shopkeeper', mascot: 'menu or UI character', prop: 'prop or pickup',
};

type NewChar = { name: string; role: string; look: string; personality?: string; size?: string; anims?: string[]; art: 'codex' | 'mine'; image?: string; model?: string };

export function create(o: NewChar) {
  const name = nameOk(String(o.name ?? '').trim());
  if (existsSync(join(SRC, name)) || existsSync(join(SHIP, name))) throw new Error(`${name} already exists.`);
  if (!String(o.look ?? '').trim()) throw new Error('Describe the look.');
  const dir = join(SRC, name);
  mkdirSync(join(dir, 'parts'), { recursive: true });
  let concept = '';
  const m = String(o.image ?? '').match(/^data:image\/(png|jpeg|webp);base64,(.+)$/);
  if (m) {
    writeFileSync(join(dir, `concept.${m[1] === 'jpeg' ? 'jpg' : m[1]}`), Buffer.from(m[2], 'base64'));
    concept = `concept.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  }
  const brief = [
    `# ${name}`,
    '',
    `- Role: ${ROLES[o.role] ?? o.role}`,
    `- Look: ${o.look.trim()}`,
    o.personality ? `- Personality: ${o.personality.trim()}` : '',
    o.size ? `- Size on screen: ${o.size.trim()}` : '',
    o.anims?.length ? `- Animations: ${o.anims.join(', ')}` : '- Animations: pick the set for the role',
    concept ? `- Concept image: ${concept}` : '',
  ].filter(Boolean).join('\n');
  writeFileSync(join(dir, 'brief.md'), brief + '\n');
  const art = o.art === 'mine'
    ? `The user brings the art. Write the art request (\`${KLIN}/modules/kineto/references/art-request.md\`) to \`${dir}/art-request.md\`, ask them to drop parts in \`${dir}/parts/\` and stop.`
    : `Codex makes it. Write the request (\`${KLIN}/modules/kineto/references/art-request.md\`) as the art brief, slug \`anim-${name}\`${concept ? `, with \`${dir}/${concept}\` copied into its reference/ as the identity reference` : ''}. Start it, wait, then copy the parts into \`${dir}/parts/\` and the full figure to \`${dir}/reference.png\`.`;
  const text = jobs.prompt('character', { NAME: name, BRIEF: brief, DIR: dir, SHIPPED: SHIP, ART: art });
  return jobs.create('character', `New character ${name}`, name, text, o.model);
}

type AnimAsk = { name: string; anim: string; ask: string; loop?: boolean; revise?: boolean; feel?: string[]; model?: string };

export function animate(o: AnimAsk) {
  const name = nameOk(o.name);
  const anim = String(o.anim ?? '').trim();
  if (!/^[a-z][a-z0-9_-]{0,30}$/.test(anim)) throw new Error('Animation name: lowercase letters, digits, - or _.');
  const ask = [String(o.ask ?? '').trim(), o.feel?.length ? `Feel: ${o.feel.join(', ')}.` : ''].filter(Boolean).join('\n\n');
  if (!ask) throw new Error('Say what it should do.');
  const text = jobs.prompt('animation', {
    MODE: o.revise ? 'Change the' : 'New',
    ANIM: anim, NAME: name, ASK: ask, DIR: join(SRC, name), SHIPPED: SHIP,
    LOOP: o.revise ? 'Keep it looping or one-shot, as it is now.' : o.loop ? 'It loops: the last frame flows into the first.' : 'It plays once.',
  });
  return jobs.create('animation', `${o.revise ? 'Change' : 'New'} ${anim} · ${name}`, name, text, o.model);
}

export function ship(name: string) {
  const dir = join(SRC, nameOk(name));
  if (!existsSync(join(dir, 'out', `${name}.json`))) throw new Error('Nothing to ship: no export in out/ yet.');
  const r = spawnSync('bun', [KINETO, 'ship', dir, '.'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n').slice(-3).join('\n'));
  return { ok: true, out: r.stdout.trim().split('\n').slice(-4).join('\n') };
}

// The Kineto panel's API: every character, source folders first (switching is ?c=<name>).
let editor: ReturnType<typeof editorApi> | null = null;
export function editorRequest(req: Request) {
  editor ??= editorApi([resolve(SRC), resolve(SHIP)].filter((d) => existsSync(d)));
  return editor.handle(new URL(req.url), req.method, () => req.text());
}

export const mime = (f: string) => ({ '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.atlas': 'text/plain' })[extname(f)] ?? 'application/octet-stream';
