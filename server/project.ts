import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export const KLIN = resolve(import.meta.dir, '..');

export type Config = {
  name: string;
  slug: string;
  data: string;
  plans: string;
  docs: string[];
  gate: string[];
  dev: { server?: { cmd: string; port: number }; client?: { cmd: string; port: number } };
  qa: { adapter?: string; designWidth: number; notes?: string };
  notes: { plan?: string; build?: string; art?: string };
  art: { requests: string; png: string; sheets: string };
  audio: { dir: string };
  characters: { source: string; shipped: string };
  studio: { profile: string; library?: string };
  feel: { dir: string };
  liveops?: string;
};

const DEFAULTS: Omit<Config, 'name' | 'slug'> = {
  data: '.klin',
  plans: 'docs/plans',
  docs: ['AGENTS.md', 'CLAUDE.md'],
  gate: ['bun run typecheck', 'bun run test', 'bun run build'],
  dev: {},
  qa: { designWidth: 720 },
  notes: {},
  art: { requests: '.claude/requests/art', png: 'public/assets/PNG', sheets: 'public/assets/SpriteSheets' },
  audio: { dir: 'public/assets/audio' },
  characters: { source: 'art-source/anim', shipped: 'public/assets/anim' },
  studio: { profile: 'tools/promotions' },
  feel: { dir: 'art-source/feel' },
};

// A game's Klin folder. It ignores itself, so it never lands in git.
export const DOT = '.klin';
const CONFIG_NAMES = [`${DOT}/klin.json`, 'klin.json'];

// Game root: KLIN_GAME, else the nearest folder up from cwd that has a klin.json.
function findGame() {
  if (process.env.KLIN_GAME) return resolve(process.env.KLIN_GAME);
  for (let d = process.cwd(); ; d = dirname(d)) {
    // Inside the game's own Klin folder: the game is the folder around it.
    if (basename(d) === DOT && existsSync(join(d, 'klin.json'))) return dirname(d);
    if (CONFIG_NAMES.some((n) => existsSync(join(d, n)))) return d;
    if (dirname(d) === d) throw new Error('No klin.json here or above. Run Klin from a game folder, or set one up with: klin init');
  }
}

export const GAME = findGame();
process.chdir(GAME);
mkdirSync(DOT, { recursive: true });
if (!existsSync(`${DOT}/.gitignore`)) writeFileSync(`${DOT}/.gitignore`, '*\n');

const raw = JSON.parse(readFileSync(CONFIG_NAMES.map((n) => join(GAME, n)).find(existsSync)!, 'utf8'));
export const cfg: Config = {
  ...DEFAULTS,
  ...raw,
  slug: raw.slug ?? raw.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  qa: { ...DEFAULTS.qa, ...raw.qa },
  art: { ...DEFAULTS.art, ...raw.art },
  audio: { ...DEFAULTS.audio, ...raw.audio },
  characters: { ...DEFAULTS.characters, ...raw.characters },
  studio: { ...DEFAULTS.studio, ...raw.studio },
  feel: { ...DEFAULTS.feel, ...raw.feel },
};

export const deps = JSON.parse(readFileSync(join(KLIN, 'deps.json'), 'utf8')) as {
  tools: Tool[];
  keys: { id: string; name: string; for: string; url: string }[];
};
export type Tool = {
  id: string; name: string; for: string; want: string;
  bin?: string; args?: string[]; paths?: string[]; file?: string; npm?: string;
  install: string; update?: string; auth?: string[]; login?: string;
};

export const tool = {
  kineto: join(KLIN, 'modules/kineto/tools/kineto.ts'),
  art: join(KLIN, 'agents/art.ts'),
  seedance: join(KLIN, 'modules/studio/scripts/video/seedance.py'),
  driver: join(KLIN, 'stages/driver.mjs'),
  planner: join(KLIN, 'stages/planner.ts'),
  stages: join(KLIN, 'stages/klin.ts'),
  job: join(KLIN, 'stages/job.ts'),
};

const ENV = join(KLIN, '.env');

export function readEnv() {
  const out: Record<string, string> = {};
  for (const line of (existsSync(ENV) ? readFileSync(ENV, 'utf8') : '').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

// Klin's .env wins over the shell, so there is one place to change a key. Children (agents, scripts) inherit all of it.
export function loadEnv() {
  for (const [k, v] of Object.entries(readEnv())) if (v) process.env[k] = v;
  Object.assign(process.env, {
    KLIN_HOME: KLIN,
    KLIN_GAME: GAME,
    KLIN_ART: resolve(GAME, cfg.art.requests),
    KLIN_PNG: resolve(GAME, cfg.art.png),
    KLIN_SHEETS: resolve(GAME, cfg.art.sheets),
    KLIN_AUDIO: resolve(GAME, cfg.audio.dir),
    KLIN_FEEL: resolve(GAME, cfg.feel.dir),
    CS_PROFILE: resolve(GAME, cfg.studio.profile),
    KLIN_DATA: resolve(GAME, cfg.data),
    KLIN_CLIENT_URL: cfg.dev.client ? `http://localhost:${cfg.dev.client.port}` : '',
    KLIN_DESIGN_WIDTH: String(cfg.qa.designWidth),
    KLIN_QA_ADAPTER: cfg.qa.adapter ? resolve(GAME, cfg.qa.adapter) : '',
  });
}

export function setKey(id: string, value: string) {
  if (!deps.keys.some((k) => k.id === id)) throw new Error('unknown key');
  const v = value.trim();
  if (/[\s'"]/.test(v)) throw new Error('A key has no spaces or quotes.');
  const lines = (existsSync(ENV) ? readFileSync(ENV, 'utf8') : '').split('\n').filter((l, i, a) => l || i < a.length - 1);
  const i = lines.findIndex((l) => l.startsWith(`${id}=`));
  if (i >= 0) lines[i] = `${id}=${v}`;
  else lines.push(`${id}=${v}`);
  writeFileSync(ENV, lines.join('\n') + '\n');
  chmodSync(ENV, 0o600);
  if (v) process.env[id] = v;
  else delete process.env[id];
}

// The key's value, for Settings only (POST, same origin).
export function getKey(id: string) {
  if (!deps.keys.some((k) => k.id === id)) throw new Error('unknown key');
  return { value: readEnv()[id] ?? process.env[id] ?? '' };
}

const note = (f?: string) => (f && existsSync(f) ? readFileSync(f, 'utf8').trim() : '');

// The game's style guide (the Style tab): one file every generator reads.
export const STYLE_DIR = join(DOT, 'style');
export type Style = { summary: string; palette: string[]; art: string; motion: string; audio: string; avoid: string };
export const STYLE_KEYS = ['summary', 'art', 'motion', 'audio', 'avoid'] as const;
export function readStyle(): Style {
  const f = join(STYLE_DIR, 'style.json');
  const s = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
  return { summary: '', art: '', motion: '', audio: '', avoid: '', ...s, palette: Array.isArray(s.palette) ? s.palette : [] };
}

// The style as prompt text; references are named by path so an agent can attach them.
export function styleText() {
  const s = readStyle();
  const refs = existsSync(join(STYLE_DIR, 'refs')) ? readdirSync(join(STYLE_DIR, 'refs')).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)) : [];
  const parts = [
    s.summary && s.summary,
    s.palette.length && `Palette: ${s.palette.join(', ')}`,
    s.art && `Art: ${s.art}`,
    s.motion && `Motion and feel: ${s.motion}`,
    s.audio && `Audio: ${s.audio}`,
    s.avoid && `Avoid: ${s.avoid}`,
    refs.length && `Style references: ${refs.map((r) => `\`${STYLE_DIR}/refs/${r}\``).join(', ')}`,
  ].filter(Boolean);
  return parts.length ? parts.join('\n\n') : '(No style guide yet. Follow the game\'s existing art and the notes below.)';
}

// Every prompt can use these; prompts never name a game or a path themselves.
export function promptVars(): Record<string, string> {
  return {
    GAME: cfg.name,
    SLUG: cfg.slug,
    KLIN,
    PLANS: cfg.plans,
    ART: cfg.art.requests,
    FEEL: cfg.feel.dir,
    DATA: cfg.data,
    DOCS: cfg.docs.filter((d) => existsSync(d)).map((d) => `\`${d}\``).join(', ') || 'the README',
    GATE: cfg.gate.map((g) => `\`${g}\``).join(', '),
    CLIENT_PORT: String(cfg.dev.client?.port ?? ''),
    SERVER_PORT: String(cfg.dev.server?.port ?? ''),
    DESIGN_WIDTH: String(cfg.qa.designWidth),
    QA_NOTES: note(cfg.qa.notes),
    PLAN_NOTES: note(cfg.notes.plan),
    BUILD_NOTES: note(cfg.notes.build),
    ART_NOTES: note(cfg.notes.art),
    STYLE: styleText(),
  };
}

const PROMPTS = join(KLIN, 'prompts');

export function prompt(name: string, vars: Record<string, string> = {}) {
  const file = ['versions', 'jobs'].map((d) => join(PROMPTS, d, `${name}.md`)).find(existsSync);
  if (!file) throw new Error(`no prompt ${name}`);
  let text = readFileSync(file, 'utf8');
  for (const [k, v] of Object.entries({ ...promptVars(), ...vars })) text = text.replaceAll(`{{${k}}}`, v);
  return text;
}

export const promptFile = (name: string) => ['versions', 'jobs'].map((d) => join(PROMPTS, d, `${name}.md`)).find(existsSync)!;
