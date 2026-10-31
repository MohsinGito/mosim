import { existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readPng, type RGBA } from './image';

export interface Part { name: string; file: string; img: RGBA }

/** parts/*.png, sorted by name; throws on mixed canvas sizes or missing alpha. */
export async function loadParts(dir: string): Promise<Part[]> {
  const pdir = join(dir, 'parts');
  if (!existsSync(pdir)) throw new Error(`No parts/ folder in ${dir}`);
  const files = readdirSync(pdir).filter((f) => f.toLowerCase().endsWith('.png')).sort();
  if (!files.length) throw new Error(`parts/ has no PNGs`);
  const parts: Part[] = [];
  for (const f of files) parts.push({ name: basename(f, '.png'), file: join(pdir, f), img: await readPng(join(pdir, f)) });
  const { width, height } = parts[0].img;
  const problems: string[] = [];
  for (const p of parts) {
    if (p.img.width !== width || p.img.height !== height) problems.push(`${p.name}.png is ${p.img.width}x${p.img.height}, expected ${width}x${height} (all parts share one canvas)`);
    let clear = 0;
    for (let i = 3; i < p.img.data.length; i += 4) if (p.img.data[i] < 8) clear++;
    if (clear < p.img.data.length / 40) problems.push(`${p.name}.png has almost no transparent pixels: needs a transparent background`);
  }
  if (problems.length) throw new Error('Parts problems:\n  ' + problems.join('\n  '));
  return parts;
}
