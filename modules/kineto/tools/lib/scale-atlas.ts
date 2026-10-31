import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { TextureAtlas } from '../../engine/core/TextureAtlas';
import type { RGBA } from './image';
import { pack, type Packed } from './pack';

/** Every region of an atlas cut out (upright), resized by `k` and packed again into smaller pages. */
export async function scaleAtlas(atlasPath: string, k: number, baseName: string): Promise<Packed> {
  const atlas = new TextureAtlas(readFileSync(atlasPath, 'utf8'));
  const items: { name: string; img: RGBA }[] = [];
  const trims = new Map<string, { offsetX: number; offsetY: number; originalWidth: number; originalHeight: number }>();
  for (const page of atlas.pages) {
    const file = join(dirname(atlasPath), page.name);
    for (const r of page.regions) {
      const turned = r.degrees === 90;
      const w = Math.max(1, Math.round(r.width * k)), h = Math.max(1, Math.round(r.height * k));
      // The atlas stores a `rotate: 90` region turned a quarter counter-clockwise; a clockwise turn makes it upright.
      // Two pipelines: sharp applies a rotate before an extract in the same chain.
      const cut = await sharp(file).extract({ left: r.x, top: r.y, width: turned ? r.height : r.width, height: turned ? r.width : r.height }).png().toBuffer();
      const { data, info } = await sharp(cut).rotate(turned ? 90 : 0).resize(w, h, { fit: 'fill' })
        .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      items.push({ name: r.name, img: { width: info.width, height: info.height, data: new Uint8Array(data) } });
      trims.set(r.name, {
        offsetX: Math.round(r.offsetX * k), offsetY: Math.round(r.offsetY * k),
        originalWidth: Math.max(w, Math.round(r.originalWidth * k)), originalHeight: Math.max(h, Math.round(r.originalHeight * k)),
      });
    }
  }
  const packed = pack(items, baseName);
  const pma = atlas.pages.some((p) => p.pma);
  for (const p of packed.atlas.pages) p.pma = pma;
  for (const r of packed.atlas.regions) Object.assign(r, trims.get(r.name));
  return packed;
}
