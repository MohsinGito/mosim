import type { AtlasOut, AtlasOutPage, AtlasOutRegion } from '../../engine/doc/atlas-write';
import { blank, type RGBA } from './image';

export interface PackInput { name: string; img: RGBA }
export interface Packed { atlas: AtlasOut; images: Map<string, RGBA> }

/** Shelf packer: smallest power-of-two page (max `max`) that fits; spills into more pages. */
export function pack(items: PackInput[], baseName: string, padding = 2, max = 4096): Packed {
  const sorted = [...items].sort((a, b) => b.img.height - a.img.height || b.img.width - a.img.width);
  const pages: AtlasOutPage[] = [];
  const regions: AtlasOutRegion[] = [];
  const images = new Map<string, RGBA>();
  let rest = sorted;
  while (rest.length) {
    const tooBig = rest.find((r) => r.img.width + padding * 2 > max || r.img.height + padding * 2 > max);
    if (tooBig) throw new Error(`${tooBig.name} (${tooBig.img.width}x${tooBig.img.height}) doesn't fit a ${max} page: shrink the art`);
    let size: [number, number] = [max, max];
    let placed: { item: PackInput; x: number; y: number }[] = [];
    for (let s = 64; s <= max; s *= 2) {
      for (const [w, h] of [[s, s / 2], [s, s]] as [number, number][]) {
        if (h < 64) continue;
        const r = shelf(rest, w, h, padding);
        if (r.length === rest.length) { size = [w, h]; placed = r; break; }
      }
      if (placed.length) break;
    }
    if (!placed.length) placed = shelf(rest, max, max, padding);
    const name = pages.length ? `${baseName}_${pages.length + 1}.png` : `${baseName}.png`;
    const page: AtlasOutPage = { name, width: size[0], height: size[1], pma: false, filter: 'Linear' };
    pages.push(page);
    const img = blank(size[0], size[1]);
    for (const { item, x, y } of placed) {
      blit(img, item.img, x, y);
      const w = item.img.width, h = item.img.height;
      regions.push({ name: item.name, page, x, y, width: w, height: h, offsetX: 0, offsetY: 0, originalWidth: w, originalHeight: h, degrees: 0 });
    }
    images.set(name, img);
    const done = new Set(placed.map((p) => p.item));
    rest = rest.filter((r) => !done.has(r));
  }
  return { atlas: { pages, regions }, images };
}

function shelf(items: PackInput[], w: number, h: number, pad: number) {
  const out: { item: PackInput; x: number; y: number }[] = [];
  let x = pad, y = pad, rowH = 0;
  for (const item of items) {
    const iw = item.img.width, ih = item.img.height;
    if (x + iw + pad > w) { x = pad; y += rowH + pad; rowH = 0; }
    if (y + ih + pad > h || iw + pad * 2 > w) continue;
    out.push({ item, x, y });
    x += iw + pad;
    rowH = Math.max(rowH, ih);
  }
  return out;
}

function blit(dst: RGBA, src: RGBA, ox: number, oy: number) {
  for (let y = 0; y < src.height; y++) {
    dst.data.set(src.data.subarray(y * src.width * 4, (y + 1) * src.width * 4), ((oy + y) * dst.width + ox) * 4);
  }
}
