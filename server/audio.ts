import { existsSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { cfg } from './project';
import * as jobs from './jobs';

const SOUND = ['.mp3', '.ogg', '.wav', '.m4a', '.webm'];
const DIR = () => resolve(cfg.audio.dir);

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.name.startsWith('.') ? [] : d.isDirectory() ? walk(join(dir, d.name)) : SOUND.includes(extname(d.name).toLowerCase()) ? [join(dir, d.name)] : [],
  );
}

export function overview() {
  const dir = DIR();
  const by = new Map<string, { name: string; path: string; size: number }[]>();
  for (const f of walk(dir)) {
    const rel = relative(dir, f);
    const group = rel.includes('/') ? rel.split('/')[0] : '(top)';
    by.set(group, [...(by.get(group) ?? []), { name: rel.split('/').slice(1).join('/') || rel, path: rel, size: statSync(f).size }]);
  }
  return { dir: cfg.audio.dir, groups: [...by].sort(([a], [b]) => a.localeCompare(b)).map(([name, files]) => ({ name, files })) };
}

export function file(rel: string) {
  const dir = DIR();
  const f = resolve(dir, rel);
  return f.startsWith(dir + '/') && SOUND.includes(extname(f).toLowerCase()) && existsSync(f) ? f : null;
}

const KINDS: Record<string, string> = { sfx: 'gameplay sound effect', ui: 'UI sound', music: 'music track', ambience: 'ambience loop', voice: 'voice line' };

export function create(o: { kind: string; ask: string; model?: string }) {
  const ask = String(o.ask ?? '').trim();
  if (!ask) throw new Error('Say what it should sound like.');
  const kind = KINDS[o.kind] ?? 'sound';
  const text = jobs.prompt('audio', { KIND: kind, ASK: ask, DIR: cfg.audio.dir });
  return jobs.create('audio', `${kind[0].toUpperCase()}${kind.slice(1)} · ${ask.slice(0, 50)}`, '', text, o.model);
}
