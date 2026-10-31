import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtlas } from '../engine/doc/atlas-write';
import { readSkeleton } from '../engine/doc/read';
import { writeSkeleton } from '../engine/doc/write';
import type { Args } from './lib/args';
import { buildRig } from './lib/build-rig';
import { writeRgba } from './lib/image';
import { keepAnimations } from './lib/keep-animations';
import { pack } from './lib/pack';
import { loadParts } from './lib/parts';
import { validate, type RigSpec } from './lib/rigspec';

export async function run(a: Args) {
  const dir = a.pos[0] ?? '.';
  const specPath = join(dir, 'rig.json');
  if (!existsSync(specPath)) throw new Error(`No rig.json in ${dir}. See references/rig-spec.md`);
  const spec: RigSpec = JSON.parse(readFileSync(specPath, 'utf8'));
  const parts = await loadParts(dir);
  const errs = validate(spec, new Set(parts.map((p) => p.name)));
  if (errs.length) {
    console.error('rig.json problems:\n  ' + errs.join('\n  '));
    process.exit(1);
  }
  const { data, images, warnings } = buildRig(spec, parts);
  const packed = pack([...images].map(([name, img]) => ({ name, img })), spec.name);

  const out = join(dir, 'out');
  mkdirSync(out, { recursive: true });
  const jsonPath = join(out, `${spec.name}.json`);
  const json = writeSkeleton(data);
  if (existsSync(jsonPath)) {
    const kept = keepAnimations(JSON.parse(readFileSync(jsonPath, 'utf8')), json);
    warnings.push(...kept.warnings);
    if (kept.count) console.log(`kept ${kept.count} animation(s) from the previous export`);
  }
  readSkeleton(json, spec.name);
  writeFileSync(jsonPath, JSON.stringify(json, null, 1));
  writeFileSync(join(out, `${spec.name}.atlas`), writeAtlas(packed.atlas));
  for (const [name, img] of packed.images) await writeRgba(join(out, name), img);

  const meshes = [...data.skins[0].attachments.values()].flatMap((m) => [...m.values()]).filter((x) => x.type === 'mesh').length;
  console.log(`${jsonPath}\n  ${data.bones.length} bones, ${data.slots.length} slots, ${meshes} meshes, ${data.ik.length} ik, ${data.transform.length} transform, ${data.otherConstraints.length} path, ${data.physics.length} physics, ${data.skins.length} skin(s), ${packed.atlas.pages.length} page(s) ${packed.atlas.pages.map((p) => `${p.width}x${p.height}`).join(', ')}`);
  for (const w of warnings) console.warn('  warning: ' + w);
}
