// The Style tab: the game's style guide and its reference images, in .klin/style/.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import * as jobs from './jobs';
import { STYLE_DIR, STYLE_KEYS, readStyle } from './project';

const REFS = join(STYLE_DIR, 'refs');
const IMG = /\.(png|jpe?g|webp)$/i;
const refs = () => (existsSync(REFS) ? readdirSync(REFS).filter((f) => IMG.test(f)).sort() : []);

export function get() {
  const s = readStyle();
  const r = refs();
  return { ...s, refs: r, empty: !r.length && !s.palette.length && STYLE_KEYS.every((k) => !s[k].trim()) };
}

export function save(b: any) {
  const s = readStyle();
  for (const k of STYLE_KEYS) if (typeof b[k] === 'string') s[k] = b[k].trim().slice(0, 4000);
  if (Array.isArray(b.palette)) s.palette = b.palette.map(String).filter((c: string) => /^#[0-9a-f]{3,8}$/i.test(c)).slice(0, 16);
  mkdirSync(STYLE_DIR, { recursive: true });
  writeFileSync(join(STYLE_DIR, 'style.json'), JSON.stringify(s, null, 2) + '\n');
  return get();
}

// A dropped image (data URL) joins the references under a safe name.
export function addRef(b: { name?: string; data?: string }) {
  const m = String(b.data ?? '').match(/^data:image\/(png|jpeg|webp);base64,(.+)$/);
  if (!m) throw new Error('PNG, JPEG or WebP only.');
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const stem = String(b.name ?? 'ref').replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'ref';
  mkdirSync(REFS, { recursive: true });
  let name = `${stem}.${ext}`;
  for (let i = 2; existsSync(join(REFS, name)); i++) name = `${stem}-${i}.${ext}`;
  writeFileSync(join(REFS, name), Buffer.from(m[2], 'base64'));
  return get();
}

export function removeRef(name: string) {
  const f = file(name);
  if (!f) throw new Error('No such reference.');
  rmSync(f);
  return get();
}

export function file(name: string) {
  const f = resolve(REFS, basename(name));
  return IMG.test(f) && existsSync(f) ? f : null;
}

// An agent reads the game and fills in the guide; the user edits from there.
export function draft(o: { ask?: string; model?: string }) {
  const text = jobs.prompt('style', { ASK: String(o.ask ?? '').trim() || '(nothing extra)', STYLE_FILE: join(STYLE_DIR, 'style.json'), STYLE_REFS: REFS });
  return jobs.create('style', 'Style guide', 'style', text, o.model);
}
