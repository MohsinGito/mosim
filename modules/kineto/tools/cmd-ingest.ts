import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Args } from './lib/args';
import { align } from './lib/align';
import { blank, over, readPng, transform, writeRgba } from './lib/image';
import { overlaps, partInfo } from './lib/joints';
import { writeOverlay } from './lib/overlay';
import { loadParts } from './lib/parts';

export async function run(a: Args) {
  const dir = a.pos[0] ?? '.';
  const parts = await loadParts(dir);
  const { width, height } = parts[0].img;
  console.log(`${parts.length} parts, canvas ${width}x${height}`);

  const refPath = join(dir, 'reference.png');
  const ref = existsSync(refPath) ? await readPng(refPath) : null;
  if (ref && (ref.width !== width || ref.height !== height)) throw new Error(`reference.png is ${ref.width}x${ref.height}; parts are ${width}x${height}`);
  if (ref && !a.has('no-align')) {
    const keep = join(dir, 'parts', '.original');
    const skip = new Set((a.str('skip') ?? '').split(',').filter(Boolean));
    // Swaps and --follow parts aren't in the reference: they take their lead part's fit.
    const lead = new Map(parts.filter((p) => p.name.includes('--')).map((p) => [p.name, p.name.split('--')[0]]));
    for (const pair of (a.str('follow') ?? '').split(',').filter(Boolean)) {
      const [part, to] = pair.split('=');
      if (!part || !to) throw new Error(`--follow wants part=lead, got "${pair}"`);
      lead.set(part, to);
    }
    for (const p of parts) {
      const follows = lead.get(p.name);
      if (follows) { console.log(`  with  ${p.name} (moves with ${follows})`); continue; }
      if (skip.has(p.name)) { console.log(`  skip  ${p.name}`); continue; }
      const fit = align(p.img, ref, a.num('range', 24));
      const moved = Math.hypot(fit.dx, fit.dy) >= 0.5 || Math.abs(fit.scale - 1) >= 0.004 || Math.abs(fit.deg) >= 0.25;
      const gain = fit.base - fit.cost;
      const tag = `${p.name}: offset ${fit.dx.toFixed(1)},${fit.dy.toFixed(1)} scale ${fit.scale.toFixed(3)} rot ${fit.deg.toFixed(2)}  match ${(1 - fit.cost).toFixed(2)} (was ${(1 - fit.base).toFixed(2)})`;
      if (!moved || gain < 0.02) { console.log(`  ok    ${tag}`); continue; }
      mkdirSync(keep, { recursive: true });
      for (const q of [p, ...parts.filter((q) => lead.get(q.name) === p.name)]) {
        if (!existsSync(join(keep, `${q.name}.png`))) copyFileSync(q.file, join(keep, `${q.name}.png`));
        q.img = transform(q.img, fit.dx, fit.dy, fit.scale, fit.deg);
        await writeRgba(q.file, q.img);
      }
      console.log(`  fixed ${tag}`);
    }
  }

  const review = join(dir, 'review');
  mkdirSync(review, { recursive: true });
  let base = ref;
  if (!base) {
    base = blank(width, height);
    for (const p of parts) over(base, p.img);
  }
  const joints = overlaps(parts);
  const info = parts.map((p) => partInfo(p.name, p.img)).filter((x) => x !== null);
  const lines = (xs: unknown[]) => xs.map((x) => '  ' + JSON.stringify(x)).join(',\n');
  writeFileSync(join(review, 'joints.json'), `{"canvas": [${width}, ${height}],\n"parts": [\n${lines(info)}\n],\n"overlaps": [\n${lines(joints)}\n]}\n`);
  await writeOverlay(join(review, 'parts-overlay.png'), base, parts, joints);
  console.log(`wrote review/parts-overlay.png and review/joints.json (${joints.length} overlaps)`);
}
