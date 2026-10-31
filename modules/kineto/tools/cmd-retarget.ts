import { readFileSync, writeFileSync } from 'node:fs';
import { readSkeleton } from '../engine/doc/read';
import { writeSkeleton } from '../engine/doc/write';
import type { Args } from './lib/args';
import { project } from './lib/project';
import { height, mapBones, retarget } from './lib/retarget';

export async function run(a: Args) {
  const [from, to, ...names] = a.pos;
  if (!from || !to) throw new Error('kineto retarget <from-dir|json> <to-dir|json> [anim...] [--mode world] [--scale n] [--map a=b,c=d] [--as name] [--force]');
  const ps = project(from), pt = project(to);
  const src = readSkeleton(JSON.parse(readFileSync(ps.json, 'utf8')), ps.name);
  const tgt = readSkeleton(JSON.parse(readFileSync(pt.json, 'utf8')), pt.name);
  const mode = a.str('mode', 'relative');
  if (mode !== 'relative' && mode !== 'world') throw new Error('--mode is relative or world');
  const manual = Object.fromEntries((a.str('map') ?? '').split(',').filter(Boolean).map((p) => p.split('=')));
  const scale = a.has('scale') ? a.num('scale', 1) : height(tgt) / Math.max(1e-6, height(src));
  const bones = mapBones(src, tgt, manual);
  const list = names.length ? names.map((n) => src.animations.find((x) => x.name === n) ?? die(`The source has no animation ${n}`)) : src.animations;
  if (a.str('as') && list.length !== 1) die('--as needs exactly one animation');

  const matched = [...bones].filter(([, m]) => m.how !== 'name').map(([s, m]) => `${src.bones[s].name} -> ${tgt.bones[m.target].name} (${m.how})`);
  console.log(`${ps.name} -> ${pt.name}, ${mode}, scale ${scale.toFixed(3)}, ${bones.size}/${src.bones.length} bones matched${matched.length ? '\n  ' + matched.join('\n  ') : ''}`);

  const sMeta = (src.extra.skeleton as any)?.kineto ?? {};
  const tMeta = ((tgt.extra.skeleton as any).kineto ??= {});
  let wrote = 0;
  for (const anim of list) {
    const name = a.str('as') ?? anim.name;
    const at = tgt.animations.findIndex((x) => x.name === name);
    if (at >= 0 && !a.has('force')) { console.log(`skip ${name}: the target has it (--force to replace)`); continue; }
    const r = retarget(src, tgt, anim, bones, { scale, mode, fps: tgt.fps || src.fps || 30 });
    r.anim.name = name;
    if (at >= 0) tgt.animations[at] = r.anim;
    else tgt.animations.push(r.anim);
    // Not a compiled hash, so `motion` won't overwrite it without --force.
    (tMeta.generated ??= {})[name] = `retarget:${ps.name}`;
    if (sMeta.loops?.[anim.name] !== undefined) (tMeta.loops ??= {})[name] = sMeta.loops[anim.name];
    console.log(`${name}: ${r.anim.timelines.length}/${anim.timelines.length} timelines${r.notes.length ? '\n  ' + r.notes.join('\n  ') : ''}`);
    wrote++;
  }
  if (wrote) writeFileSync(pt.json, JSON.stringify(writeSkeleton(tgt), null, 1));
  if (wrote) console.log(`\nnext: kineto lint ${to}, then kineto render ${to} <anim>`);
}

function die(msg: string): never { throw new Error(msg); }
