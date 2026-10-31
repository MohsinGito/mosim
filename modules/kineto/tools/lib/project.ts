import { existsSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

/**
 * A Kineto character folder:
 *   parts/           part PNGs, all on one canvas, in place
 *   reference.png    the whole character (optional, used to align parts)
 *   rig.json         rig spec
 *   motions/*.json   motion specs
 *   out/<name>.json + .atlas + .png   the export games load
 *   review/          renders for checking
 */
export interface Project { dir: string; name: string; json: string; atlas: string; png: string }

export function project(dirOrJson: string): Project {
  let dir = resolve(dirOrJson);
  if (dir.endsWith('.json')) {
    const name = basename(dir, '.json');
    const outDir = join(dir, '..');
    return { dir: basename(outDir) === 'out' ? join(outDir, '..') : outDir, name, json: dir, atlas: join(outDir, `${name}.atlas`), png: join(outDir, `${name}.png`) };
  }
  const name = basename(dir);
  const out = join(dir, 'out');
  const found = existsSync(out) ? readdirSync(out).find((f) => f.endsWith('.json')) : undefined;
  const n = found ? basename(found, '.json') : name;
  return { dir, name: n, json: join(out, `${n}.json`), atlas: join(out, `${n}.atlas`), png: join(out, `${n}.png`) };
}
