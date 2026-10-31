import { existsSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { Args } from './lib/args';
import { autorig } from './lib/autorig';
import { readPng } from './lib/image';
import { loadParts } from './lib/parts';
import type { RigSpec } from './lib/rigspec';

export async function run(a: Args) {
  const dir = a.pos[0] ?? '.';
  const specPath = join(dir, 'rig.json');
  if (existsSync(specPath) && !a.has('force')) throw new Error(`${specPath} exists. Pass --force to replace it`);
  const parts = await loadParts(dir);
  const refPath = join(dir, 'reference.png');
  const ref = existsSync(refPath) ? await readPng(refPath) : null;
  const { spec, report, warnings } = autorig(a.str('name', basename(resolve(dir)))!, parts, ref);
  writeFileSync(specPath, format(spec));
  console.log(`wrote ${specPath}: ${spec.bones.length} bones, ${spec.ik?.length ?? 0} ik, ${spec.physics?.length ?? 0} physics\n\nslots, back to front:\n  ${report.join('\n  ')}`);
  for (const w of warnings) console.warn('warning: ' + w);
  console.log(`\nnext: kineto rig ${dir}, then kineto render ${dir} setup`);
}

/** One bone, slot or constraint per line, like the hand-written examples. */
function format(spec: RigSpec): string {
  const lines = Object.entries(spec).map(([k, v]) => {
    if (Array.isArray(v) && v.length && typeof v[0] === 'object') return `  "${k}": [\n${v.map((x) => '    ' + JSON.stringify(x)).join(',\n')}\n  ]`;
    if (v && typeof v === 'object' && !Array.isArray(v)) return `  "${k}": {\n${Object.entries(v).map(([r, b]) => `    "${r}": ${JSON.stringify(b)}`).join(',\n')}\n  }`;
    return `  "${k}": ${JSON.stringify(v)}`;
  });
  return `{\n${lines.join(',\n')}\n}\n`;
}
