import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSkeleton } from '../engine/doc/read';
import type { Args } from './lib/args';
import { project } from './lib/project';
import { capturePose, loadLibrary } from './motion/library';

export async function run(a: Args) {
  const [dir, animName, frameS, name] = a.pos;
  if (!dir || !animName || frameS === undefined || !name) throw new Error('kineto pose <dir> <anim|setup> <frame> <name> [--bones a,@role] [--force]');
  const p = project(dir);
  const data = readSkeleton(JSON.parse(readFileSync(p.json, 'utf8')), p.name);
  const anim = animName === 'setup' ? null : data.animations.find((x) => x.name === animName) ?? null;
  if (animName !== 'setup' && !anim) throw new Error(`No animation ${animName}. Have: ${data.animations.map((x) => x.name).join(', ')}`);
  const lib = loadLibrary(p.dir);
  if (lib[name] && !a.has('force')) throw new Error(`poses.json already has ${name} (--force to replace)`);
  const pose = capturePose(data, anim, Number(frameS), (a.str('bones') ?? '').split(',').filter(Boolean));
  lib[name] = pose;
  const body = Object.entries(lib).map(([n, ps]) => `  ${JSON.stringify(n)}: {\n${Object.entries(ps).map(([b, v]) => `    ${JSON.stringify(b)}: ${JSON.stringify(v)}`).join(',\n')}\n  }`);
  writeFileSync(join(p.dir, 'poses.json'), `{\n${body.join(',\n')}\n}\n`);
  console.log(`poses.json: ${name} (${Object.keys(pose).filter((k) => k !== '$swap').length} bones${'$swap' in pose ? ', swaps' : ''})`);
}
