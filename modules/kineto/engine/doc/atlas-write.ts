export interface AtlasOutPage { name: string; width: number; height: number; pma: boolean; filter: string }

/** A packed image. width/height/original* are unrotated; `degrees` 90 means stored turned on the page. */
export interface AtlasOutRegion {
  name: string;
  page: AtlasOutPage;
  x: number;
  y: number;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  originalWidth: number;
  originalHeight: number;
  degrees: number;
}

export interface AtlasOut { pages: AtlasOutPage[]; regions: AtlasOutRegion[] }

/** libGDX .atlas text (the `bounds` form), readable by core TextureAtlas. */
export function writeAtlas(atlas: AtlasOut): string {
  const out: string[] = [];
  for (const p of atlas.pages) {
    out.push(p.name, `size: ${p.width}, ${p.height}`, `filter: ${p.filter}, ${p.filter}`);
    if (p.pma) out.push('pma: true');
    for (const r of atlas.regions) {
      if (r.page !== p) continue;
      out.push(r.name, `bounds: ${r.x}, ${r.y}, ${r.width}, ${r.height}`);
      if (r.offsetX || r.offsetY || r.originalWidth !== r.width || r.originalHeight !== r.height) {
        out.push(`offsets: ${r.offsetX}, ${r.offsetY}, ${r.originalWidth}, ${r.originalHeight}`);
      }
      if (r.degrees) out.push(`rotate: ${r.degrees}`);
    }
    out.push('');
  }
  return out.join('\n');
}
