import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { start } from '../agents/art';
import { ART, art } from './data';
import { readStyle } from './project';
import * as style from './style';

export function all() {
  if (!existsSync(ART)) return [];
  return readdirSync(ART, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(ART, d.name, 'request.md')))
    .map((d) => ({ ...art(d.name), at: statSync(join(ART, d.name)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
}

type Ask = { slug: string; title: string; for?: string; style?: string; files: { name: string; desc: string }[]; refs?: string[] };

export function request(o: Ask) {
  const slug = String(o.slug ?? '').trim();
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) throw new Error('Slug: lowercase letters, digits and -.');
  if (existsSync(join(ART, slug))) throw new Error('That slug is taken.');
  const files = (o.files ?? []).filter((f) => f.name?.trim() && f.desc?.trim());
  if (!files.length) throw new Error('List at least one image.');
  for (const f of files) if (!/^[\w-]+\.png$/.test(f.name.trim())) throw new Error(`${f.name}: use name.png`);
  const dir = join(ART, slug);
  mkdirSync(join(dir, 'reference'), { recursive: true });
  const refs = (o.refs ?? []).flatMap((r, i) => {
    const m = String(r).match(/^data:image\/(png|jpeg|webp);base64,(.+)$/);
    if (!m) return [];
    const name = `ref-${i + 1}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
    writeFileSync(join(dir, 'reference', name), Buffer.from(m[2], 'base64'));
    return [name];
  });
  // No style given: the game's style guide speaks for it, with a few of its references.
  const guide = readStyle().art;
  if (!o.style?.trim() && !refs.length)
    for (const r of style.get().refs.slice(0, 3)) {
      copyFileSync(style.file(r)!, join(dir, 'reference', `style-${r}`));
      refs.push(`style-${r}`);
    }
  const look = [guide, refs.length ? `Match ${refs.map((r) => `reference/${r}`).join(', ')}.` : ''].filter(Boolean).join(' ');
  const md = [
    `# ${o.title.trim() || slug}`,
    o.for?.trim() ? `For: ${o.for.trim()}` : '',
    o.style?.trim() ? `Style: ${o.style.trim()}` : look ? `Style: ${look}` : '',
    '',
    'Files:',
    ...files.map((f) => `- ${f.name.trim()} — ${f.desc.trim()}`),
    '',
    'Return: separate PNGs with real transparency; preserve full-resolution originals.',
  ].filter((l, i) => l || i > 2).join('\n');
  writeFileSync(join(dir, 'request.md'), md + '\n');
  start([slug]);
  return { slug };
}
