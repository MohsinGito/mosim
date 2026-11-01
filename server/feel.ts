// The Feel tab: feedback sequences (VFX, shake, sound…) in <feel.dir>/<slug>/feel.json, made by agents or by hand.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import * as jobs from './jobs';
import { cfg } from './project';

const DIR = () => resolve(cfg.feel.dir);
const TYPES = ['shake', 'zoom', 'flash', 'hitstop', 'particles', 'ring', 'sprite', 'popup', 'sound', 'haptic', 'squash'];
const ASSETS: Record<string, string[]> = { textures: ['.png', '.webp'], sheets: ['.png', '.webp'], sounds: ['.mp3', '.wav', '.ogg', '.m4a'] };
const MIME: Record<string, string> = { '.png': 'image/png', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4' };

const okSlug = (s: string) => /^[a-z0-9][a-z0-9-]{0,40}$/.test(s);
const dir = (slug: string) => {
  if (!okSlug(slug)) throw new Error('Bad name.');
  return join(DIR(), slug);
};
const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
const seqOf = (slug: string) => JSON.parse(read(join(dir(slug), 'feel.json')) || '{"layers":[]}');
const busy = (slug: string) => jobs.list(`feel-${slug}`).find((j) => j.step === 'running' || j.step === 'waiting');

export function list() {
  if (!existsSync(DIR())) return [];
  return readdirSync(DIR(), { withFileTypes: true })
    .filter((d) => d.isDirectory() && okSlug(d.name) && existsSync(join(DIR(), d.name, 'feel.json')))
    .map((d) => {
      let s: any = {};
      try { s = seqOf(d.name); } catch {}
      const j = busy(d.name);
      return { slug: d.name, name: s.name ?? d.name, moment: s.moment ?? '', layers: (s.layers ?? []).length, at: statSync(join(DIR(), d.name, 'feel.json')).mtimeMs, job: j ? { id: j.id, step: j.step } : null };
    })
    .sort((a, b) => b.at - a.at);
}

export function detail(slug: string) {
  const d = dir(slug);
  if (!existsSync(join(d, 'feel.json'))) throw new Error('No such sequence.');
  const files = Object.fromEntries(Object.entries(ASSETS).map(([k, ext]) => [k, existsSync(join(d, k)) ? readdirSync(join(d, k)).filter((f) => ext.includes(extname(f).toLowerCase())).sort().map((f) => `${k}/${f}`) : []]));
  return { slug, seq: seqOf(slug), raw: read(join(d, 'feel.json')), request: read(join(d, 'request.md')), files, jobs: jobs.list(`feel-${slug}`).slice(0, 5), dir: relative(process.cwd(), d) };
}

// The editor's JSON, checked enough that the runtime can play it.
function check(seq: any) {
  if (!seq || typeof seq !== 'object' || !Array.isArray(seq.layers)) throw new Error('A sequence needs a "layers" list.');
  seq.layers.forEach((l: any, i: number) => {
    if (!l || !TYPES.includes(l.type)) throw new Error(`Layer ${i + 1}: type must be one of ${TYPES.join(', ')}.`);
    if (l.t != null && (typeof l.t !== 'number' || l.t < 0)) throw new Error(`Layer ${i + 1}: t is ms from the start.`);
  });
  return seq;
}

export function save(slug: string, seq: unknown) {
  const d = dir(slug);
  if (!existsSync(d)) throw new Error('No such sequence.');
  writeFileSync(join(d, 'feel.json'), JSON.stringify(check(seq), null, 2) + '\n');
  return detail(slug);
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

// A new sequence from a preset (or empty); with an ask, an agent takes it from there.
export function create(o: { name?: string; ask?: string; seq?: unknown; model?: string }) {
  const name = String(o.name ?? '').trim();
  if (!name) throw new Error('Name the moment, e.g. "Coin pickup".');
  const base = slugify(name) || 'feel';
  let slug = base;
  for (let i = 2; existsSync(join(DIR(), slug)); i++) slug = `${base}-${i}`;
  const d = dir(slug);
  mkdirSync(d, { recursive: true });
  const seq: any = o.seq && typeof o.seq === 'object' ? check(structuredClone(o.seq)) : { layers: [] };
  writeFileSync(join(d, 'feel.json'), JSON.stringify({ ...seq, name, moment: seq.moment ?? name, layers: seq.layers }, null, 2) + '\n');
  const ask = String(o.ask ?? '').trim();
  writeFileSync(join(d, 'request.md'), `# ${name}\n\n${ask || '(made by hand)'}\n`);
  const job = ask ? agent(slug, 'feel', ask, o.model) : null;
  return { slug, job };
}

function agent(slug: string, prompt: 'feel' | 'feel-wire', ask: string, model?: string) {
  const d = dir(slug);
  const vars = { ASK: ask || '(nothing extra)', NAME: seqOf(slug).name ?? slug, SEQ_DIR: relative(process.cwd(), d), FEEL_JSON: relative(process.cwd(), join(d, 'feel.json')) };
  const title = `${prompt === 'feel' ? 'Feel' : 'Wire in'} · ${vars.NAME}`;
  return jobs.create('feel', title, `feel-${slug}`, jobs.prompt(prompt, vars), model);
}

export const revise = (o: { slug: string; ask: string; model?: string }) => {
  if (!String(o.ask ?? '').trim()) throw new Error('Say what to change.');
  return agent(String(o.slug), 'feel', String(o.ask).trim(), o.model);
};
export const wire = (o: { slug: string; ask?: string; model?: string }) => agent(String(o.slug), 'feel-wire', String(o.ask ?? '').trim(), o.model);

// A texture, sheet or sound of a sequence. The game's page loads these too, so they allow any origin.
export function file(slug: string, rel: string) {
  const d = dir(slug);
  const f = resolve(d, rel);
  const [kind] = relative(d, f).split('/');
  if (!f.startsWith(d + '/') || !ASSETS[kind]?.includes(extname(f).toLowerCase()) || !existsSync(f)) return null;
  return { path: f, type: MIME[extname(f).toLowerCase()] };
}
