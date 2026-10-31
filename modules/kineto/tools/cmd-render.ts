import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Args } from './lib/args';
import { loadProject } from './lib/load';
import { project } from './lib/project';
import { blockingAnimation, steppedCopy } from './motion/library';
import { Raster, rasterize } from './lib/raster';
import { fitBounds, sampleAnimation, type Sample } from './lib/sim';

const BG: [number, number, number, number] = [0.13, 0.15, 0.19, 1];
const TRAIL = [[1, 0.42, 0.3], [0.35, 0.8, 1], [1, 0.85, 0.3], [0.55, 1, 0.5], [0.95, 0.5, 1], [1, 1, 1]];

export async function run(a: Args) {
  const [dir, animName] = a.pos;
  if (!dir) throw new Error('render <char-dir> <anim|setup> [--sheet] [--gif] [--onion] [--arcs bones] [--mix from] [--blocking] [--skin name] [--size 384]');
  const p = project(dir);
  const loaded = await loadProject(a.str('json', p.json)!, a.str('atlas'));
  const data = loaded.data;
  let anim = animName && animName !== 'setup' ? data.animations.find((x) => x.name === animName) : null;
  if (animName && animName !== 'setup' && !anim) throw new Error(`No animation ${animName}. Have: ${data.animations.map((x) => x.name).join(', ')}`);
  if (anim && a.has('blocking')) {
    const block = blockingAnimation(data, p.dir, anim.name);
    if (!block) console.log(`no motions/${anim.name}.json: blocking shows the export with every curve stepped`);
    anim = { ...(block ?? steppedCopy(anim)), name: `${anim.name}-blocking` };
    data.animations.push(anim); // in memory only: render never saves
  }
  const fps = a.num('fps', data.fps || 30);
  const samples = sampleAnimation(loaded.runtime(), anim?.name ?? null, fps, { skin: a.str('skin'), mixFrom: a.str('mix'), mixTime: a.num('mix-time', 0.25), loop: !a.has('once') });
  const outDir = a.str('out', join(p.dir, 'review'))!;
  mkdirSync(outDir, { recursive: true });
  const name = anim?.name ?? 'setup';
  const size = a.num('size', 384);
  const box = fitBounds(samples);
  if (!Number.isFinite(box.width)) throw new Error(`Nothing shows. Pick a skin with --skin: ${data.skins.map((k) => k.name).join(', ')}`);
  const zoom = size / Math.max(box.width, box.height);
  const cell = { w: Math.ceil(box.width * zoom), h: Math.ceil(box.height * zoom) };
  const view = { width: cell.w, height: cell.h, x: box.x + box.width / 2, y: box.y + box.height / 2, zoom };
  const frame = (s: Sample, r = new Raster(cell.w, cell.h, BG), alpha = 1) => {
    ground(r, view);
    rasterize(r, s.list, view, alpha);
    return r;
  };
  const written: string[] = [];
  const all = !a.has('sheet') && !a.has('gif') && !a.has('onion') && !a.has('arcs');

  if (a.has('sheet') || all) {
    const step = a.num('step', Math.max(1, Math.round(samples.length / 12)));
    const picks = samples.filter((s, i) => i % step === 0 && (anim || i === 0));
    const cols = Math.min(picks.length, a.num('cols', 6));
    const rows = Math.ceil(picks.length / cols);
    const comps = picks.map((s, i) => ({ input: Buffer.from(frame(s).toRGBA()), raw: { width: cell.w, height: cell.h, channels: 4 as const }, left: (i % cols) * cell.w, top: Math.floor(i / cols) * cell.h }));
    const labels = picks.map((s, i) => ({ input: Buffer.from(label(`${s.frame}`, cell.w)), left: (i % cols) * cell.w, top: Math.floor(i / cols) * cell.h }));
    const file = join(outDir, `${name}-sheet.png`);
    await sharp({ create: { width: cols * cell.w, height: rows * cell.h, channels: 4, background: '#000' } }).composite([...comps, ...labels]).png().toFile(file);
    written.push(file);
  }
  if (anim && (a.has('gif') || all)) {
    const frames = samples.slice(0, anim && !a.has('once') ? -1 : undefined).map((s) => sharp(Buffer.from(frame(s).toRGBA()), { raw: { width: cell.w, height: cell.h, channels: 4 } }).png().toBuffer());
    const file = join(outDir, `${name}.gif`);
    await sharp(await Promise.all(frames), { join: { animated: true } }).gif({ delay: Math.round(1000 / fps), loop: 0 }).toFile(file);
    written.push(file);
  }
  if (anim && (a.has('onion') || all)) {
    const r = new Raster(cell.w, cell.h, BG);
    ground(r, view);
    const ghosts = samples.filter((_, i) => i % Math.max(1, Math.round(samples.length / 8)) === 0);
    for (const g of ghosts) rasterize(r, g.list, view, 0.22);
    rasterize(r, samples[Math.floor(samples.length / 2)].list, view, 1);
    const file = join(outDir, `${name}-onion.png`);
    await sharp(Buffer.from(r.toRGBA()), { raw: { width: cell.w, height: cell.h, channels: 4 } }).png().toFile(file);
    written.push(file);
  }
  if (anim && (a.has('arcs') || all)) {
    const wanted = typeof a.flags.arcs === 'string' ? (a.flags.arcs as string).split(',') : defaultArcBones(data);
    const idx = wanted.map((n) => data.bones.findIndex((b) => b.name === n)).filter((i) => i >= 0);
    const scale = 2;
    const big = { ...view, width: cell.w * scale, height: cell.h * scale, zoom: zoom * scale };
    const r = new Raster(big.width, big.height, BG);
    ground(r, big);
    rasterize(r, samples[0].list, big, 0.35);
    const sx = (x: number) => (x - big.x) * big.zoom + big.width / 2, sy = (y: number) => big.height / 2 - (y - big.y) * big.zoom;
    idx.forEach((b, k) => {
      const c = TRAIL[k % TRAIL.length];
      const pts = samples.map((s) => s.tips[b]);
      for (let i = 1; i < pts.length; i++) r.line(sx(pts[i - 1][0]), sy(pts[i - 1][1]), sx(pts[i][0]), sy(pts[i][1]), [c[0], c[1], c[2], 0.8], 2);
      // One dot per frame: wide gaps = fast, bunched = slow (spacing).
      pts.forEach(([x, y], i) => r.dot(sx(x), sy(y), i === 0 ? 5 : 3, [c[0], c[1], c[2], 1]));
    });
    const file = join(outDir, `${name}-arcs.png`);
    const legend = idx.map((b, k) => `<tspan fill="rgb(${TRAIL[k % TRAIL.length].map((v) => Math.round(v * 255)).join(',')})">${data.bones[b].name}</tspan>`).join('  ');
    await sharp(Buffer.from(r.toRGBA()), { raw: { width: big.width, height: big.height, channels: 4 } })
      .composite([{ input: Buffer.from(`<svg width="${big.width}" height="28"><text x="8" y="20" font-family="Helvetica" font-size="16">${legend}</text></svg>`), left: 0, top: 0 }])
      .png().toFile(file);
    written.push(file);
  }
  console.log(written.join('\n'));
}

function ground(r: Raster, v: { width: number; height: number; x: number; y: number; zoom: number }) {
  const y = v.height / 2 - (0 - v.y) * v.zoom;
  if (y > 0 && y < r.height) r.line(0, y, r.width, y, [1, 1, 1, 0.12], 1);
}

function label(text: string, w: number) {
  return `<svg width="${w}" height="22"><text x="6" y="16" font-family="Helvetica" font-size="14" fill="#ffffffaa">${text}</text></svg>`;
}

/** Hands, feet and head, found by role or name. */
function defaultArcBones(data: { bones: { name: string; parent: number }[]; extra: Record<string, any> }): string[] {
  const roles = data.extra.skeleton?.kineto?.roles ?? {};
  const pick: string[] = [];
  // Ends of limbs and chains, plus the head: where arcs and spacing show.
  for (const [r, v] of Object.entries(roles) as [string, string | string[]][]) {
    if (/target/.test(r)) continue;
    if (Array.isArray(v) && /^(arm|leg|tail|wing|hair|ear)/.test(r)) pick.push(v[v.length - 1]);
    else if (!Array.isArray(v) && /^(hand|foot|head|weapon|tail_tip)/.test(r)) pick.push(v);
  }
  if (pick.length) return [...new Set(pick)].slice(0, 6);
  const leaf = data.bones.filter((b, i) => !data.bones.some((c) => c.parent === i));
  return leaf.filter((b) => /hand|foot|head|tip|gun|weapon/i.test(b.name)).slice(0, 6).map((b) => b.name);
}
