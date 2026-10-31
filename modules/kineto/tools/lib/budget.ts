import { readFileSync } from 'node:fs';
import type { TextureAtlas } from '../../engine/core/TextureAtlas';
import type { Attachment, SkeletonData } from '../../engine/doc/data';

export interface Budget {
  tier: number; bones: number; slots: number; meshVertices: number; weightedVertices: number; clipping: number;
  pages: number; pageSize: number; batches: number; physics: number;
}
export type Metric = Exclude<keyof Budget, 'tier'>;
export type Usage = Record<Metric, number> & { blendBreaks: number; pageBreaks: number };

export const BUDGETS: Budget[] = JSON.parse(readFileSync(new URL('./web-budgets.json', import.meta.url), 'utf8')).tiers;

/** What a character costs a web renderer. Vertices count each slot's largest attachment across skins (worst case). */
export function measure(data: SkeletonData, atlas: TextureAtlas): Usage {
  const perSlot = data.slots.map((_, i) => data.skins.flatMap((s) => [...(s.attachments.get(i)?.values() ?? [])]));
  const most = (atts: Attachment[], weighted: boolean) =>
    Math.max(0, ...atts.map((a) => (a.type === 'mesh' && (!weighted || a.weighted) ? a.uvs.length / 2 : 0)));
  const pageOf = (a: Attachment) => {
    if (a.type !== 'region' && a.type !== 'mesh') return null;
    const region = atlas.findRegion(a.path) ?? atlas.regions.find((r) => r.name.startsWith(a.path));
    return region ? region.page.name : null;
  };
  let batches = 0, blendBreaks = 0, pageBreaks = 0, page: string | null = null, blend: string | null = null;
  data.slots.forEach((slot, i) => {
    const shown = perSlot[i].find((a) => a.name === slot.attachment) ?? perSlot[i].find((a) => pageOf(a));
    const p = shown && pageOf(shown);
    if (!p) return;
    if (page === null) batches = 1;
    else if (p !== page || slot.blend !== blend) {
      batches++;
      if (p !== page) pageBreaks++;
      if (slot.blend !== blend) blendBreaks++;
    }
    page = p;
    blend = slot.blend;
  });
  return {
    bones: data.bones.length,
    slots: data.slots.length,
    meshVertices: perSlot.reduce((n, atts) => n + most(atts, false), 0),
    weightedVertices: perSlot.reduce((n, atts) => n + most(atts, true), 0),
    clipping: perSlot.reduce((n, atts) => n + atts.filter((a) => a.type === 'clipping').length, 0),
    pages: atlas.pages.length,
    pageSize: Math.max(0, ...atlas.pages.map((p) => Math.max(p.width, p.height))),
    batches, blendBreaks, pageBreaks,
    physics: data.physics.length,
  };
}

/** Metrics over the tier's budget. */
export function overBudget(use: Usage, budget: Budget): Metric[] {
  return (Object.keys(budget) as (keyof Budget)[]).filter((k): k is Metric => k !== 'tier' && use[k] > budget[k]);
}

/** Lowest tier whose budget the character fits, or null when it is over even tier 4. */
export function fitsTier(use: Usage): Budget | null {
  return BUDGETS.find((b) => !overBudget(use, b).length) ?? null;
}
