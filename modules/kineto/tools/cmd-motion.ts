import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { SkeletonData } from '../engine/doc/data';
import { readSkeleton } from '../engine/doc/read';
import { writeSkeleton } from '../engine/doc/write';
import type { Args } from './lib/args';
import { project } from './lib/project';
import { compileMotion } from './motion/compile';
import { loadLibrary } from './motion/library';
import type { MotionSpec } from './motion/spec';

// Sorted keys: a reload orders timelines differently without changing them.
const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as any)[k])])) : v;
const hashOf = (data: SkeletonData, name: string) => {
  const j = writeSkeleton(data).animations?.[name];
  return createHash('sha1').update(JSON.stringify(canon(j ?? null))).digest('hex').slice(0, 12);
};

export async function run(a: Args) {
  const p = project(a.pos[0] ?? '.');
  const dir = join(p.dir, 'motions');
  const only = new Set(a.pos.slice(1));
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json') && (!only.size || only.has(basename(f, '.json')))) : [];
  if (!files.length) throw new Error(`No motion specs in ${dir}${only.size ? ` matching ${[...only].join(', ')}` : ''}`);
  const data = readSkeleton(JSON.parse(readFileSync(p.json, 'utf8')), p.name);
  const meta = ((data.extra.skeleton as any).kineto ??= {});
  const generated: Record<string, string> = (meta.generated ??= {});
  const loops: Record<string, boolean> = (meta.loops ??= {});
  const library = loadLibrary(p.dir);
  for (const f of files) {
    const spec = JSON.parse(readFileSync(join(dir, f), 'utf8')) as MotionSpec;
    spec.name ??= basename(f, '.json');
    const existing = data.animations.findIndex((x) => x.name === spec.name);
    if (existing >= 0 && generated[spec.name] && hashOf(data, spec.name) !== generated[spec.name] && !a.has('force')) {
      console.log(`skip ${spec.name}: changed since it was compiled (editor or retarget; --force to overwrite)`);
      continue;
    }
    const anim = compileMotion(data, spec, library);
    if (existing >= 0) data.animations[existing] = anim;
    else data.animations.push(anim);
    generated[spec.name] = hashOf(data, spec.name);
    loops[spec.name] = spec.loop ?? false;
    console.log(`${spec.name}: ${spec.frames} frames @ ${spec.fps ?? data.fps}fps, ${anim.timelines.length} timelines`);
  }
  writeFileSync(p.json, JSON.stringify(writeSkeleton(data), null, 1));
}
