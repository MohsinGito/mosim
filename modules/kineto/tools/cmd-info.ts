import { readFileSync } from 'node:fs';
import { readSkeleton } from '../engine/doc/read';
import type { Args } from './lib/args';
import { project } from './lib/project';

export async function run(a: Args) {
  const p = project(a.pos[0] ?? '.');
  const d = readSkeleton(JSON.parse(readFileSync(p.json, 'utf8')), p.name);
  const kids = (i: number, depth: number): string[] =>
    d.bones.flatMap((b, j) => (b.parent === i ? [`${'  '.repeat(depth)}${b.name}  len ${b.length.toFixed(0)}  at ${b.x.toFixed(0)},${b.y.toFixed(0)}  rot ${b.rotation.toFixed(1)}`, ...kids(j, depth + 1)] : []));
  console.log(`${p.json}  (format ${d.version})\n${d.bones.length} bones, ${d.slots.length} slots, ${d.skins.length} skins, size ${d.width.toFixed(0)}x${d.height.toFixed(0)}\n`);
  console.log('Bones\n' + kids(-1, 1).join('\n'));
  console.log('\nSlots (back to front)\n  ' + d.slots.map((s) => `${s.name}${s.attachment ? '' : ' (empty)'}`).join(', '));
  for (const c of d.ik) console.log(`IK ${c.name}: ${c.bones.map((b) => d.bones[b].name).join(' > ')} -> ${d.bones[c.target].name}${c.bendPositive ? '' : ' (bend -)'}`);
  const names = (list: number[]) => list.map((b) => d.bones[b].name).join(', ');
  for (const c of d.transform) console.log(`Transform ${c.name}: ${names(c.bones)} <- ${d.bones[c.target].name}`);
  for (const c of d.otherConstraints) {
    const r = c.raw as Record<string, unknown>;
    if (c.type === 'path') console.log(`Path ${c.name}: ${((r.bones as string[]) ?? []).join(', ')} along ${r.slot}`);
    else console.log(`Slider ${c.name}: ${r.animation ?? '?'}${r.bone ? ` driven by ${r.bone}` : ''}`);
  }
  for (const c of d.physics) console.log(`Physics ${c.name}: ${d.bones[c.bone].name} rot ${c.rotate} inertia ${c.inertia} strength ${c.strength} damping ${c.damping}`);
  console.log(`\nSkins: ${d.skins.map((k) => `${k.name} (${[...k.attachments.values()].reduce((n, m) => n + m.size, 0)} attachments)`).join(', ')}`);
  if (d.events.length) console.log(`Events: ${d.events.map((e) => e.name).join(', ')}`);
  console.log('\nAnimations');
  for (const an of d.animations) console.log(`  ${an.name}  ${an.duration.toFixed(2)}s  ${an.timelines.length} timelines`);
}
