import { existsSync, readFileSync } from 'node:fs';
import { TextureAtlas } from '../engine/core/TextureAtlas';
import { readSkeleton } from '../engine/doc/read';
import type { Args } from './lib/args';
import { BUDGETS, fitsTier, measure, type Metric, overBudget } from './lib/budget';
import { project } from './lib/project';

const LABELS: Record<Metric, string> = {
  bones: 'bones', slots: 'slots', meshVertices: 'mesh vertices', weightedVertices: 'weighted vertices',
  clipping: 'clipping attachments', pages: 'atlas pages', pageSize: 'largest page px', batches: 'draw batches',
  physics: 'physics constraints',
};

/** Web cost of a character against the art tier budgets (tools/lib/web-budgets.json). Exits 1 when over. */
export async function run(a: Args) {
  const p = project(a.pos[0] ?? '.');
  const atlasPath = a.str('atlas', p.atlas)!;
  if (!existsSync(p.json) || !existsSync(atlasPath)) throw new Error(`Need ${p.json} and its .atlas. Run kineto rig first`);
  const data = readSkeleton(JSON.parse(readFileSync(p.json, 'utf8')), p.name);
  const use = measure(data, new TextureAtlas(readFileSync(atlasPath, 'utf8')));
  const fit = fitsTier(use);
  const tier = a.has('tier') ? a.num('tier', 4) : fit?.tier ?? 4;
  const budget = BUDGETS.find((b) => b.tier === tier);
  if (!budget) throw new Error(`--tier must be 0-${BUDGETS.length - 1}`);
  const over = new Set(overBudget(use, budget));

  console.log(`${p.name}: ${fit ? `fits tier ${fit.tier}` : 'over every tier'}. Checked against tier ${tier}:`);
  for (const k of Object.keys(LABELS) as Metric[]) {
    console.log(`  ${over.has(k) ? 'OVER' : 'ok  '} ${LABELS[k].padEnd(22)} ${String(use[k]).padStart(5)} / ${budget[k]}`);
  }
  if (use.batches > 1) console.log(`  batches break on ${use.pageBreaks} page change(s) and ${use.blendBreaks} blend change(s) in draw order`);
  if (use.clipping) console.log('  warn: clipping is CPU heavy (every clipped triangle is cut each frame). Keep the mask small and its slot range short');
  if (over.size) process.exitCode = 1;
}
