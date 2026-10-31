import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import type { SkeletonData as RuntimeData } from '../../engine/core/SkeletonData';
import { TextureAtlas } from '../../engine/core/TextureAtlas';
import type { SkeletonData } from '../../engine/doc/data';
import { readSkeleton } from '../../engine/doc/read';
import { docToRuntime } from '../../engine/runtime';
import type { Image } from './raster';

/** `data` is the editable doc; `runtime()` builds core data from it (call again after editing `data`). */
export interface Loaded { data: SkeletonData; atlas: TextureAtlas; jsonPath: string; atlasPath: string; runtime(): RuntimeData }

/** Loads <name>.json + its .atlas (same base name, or the only .atlas next to it). Each page's texture is its Image. */
export async function loadProject(jsonPath: string, atlasPath?: string): Promise<Loaded> {
  const base = jsonPath.replace(/\.json$/, '');
  atlasPath ??= [`${base}.atlas`, `${base}.atlas.txt`].find(existsSync);
  if (!atlasPath) throw new Error(`No atlas next to ${jsonPath}; pass --atlas`);
  const data = readSkeleton(JSON.parse(readFileSync(jsonPath, 'utf8')), base.split('/').pop());
  const atlas = new TextureAtlas(readFileSync(atlasPath, 'utf8'));
  for (const p of atlas.pages) {
    const { data: px, info } = await sharp(join(dirname(atlasPath), p.name)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    p.setTexture({ width: info.width, height: info.height, data: new Uint8Array(px), pma: p.pma } satisfies Image);
  }
  return { data, atlas, jsonPath, atlasPath, runtime: () => docToRuntime(data, atlas) };
}

export async function writePng(path: string, rgba: Uint8Array, width: number, height: number) {
  await sharp(Buffer.from(rgba), { raw: { width, height, channels: 4 } }).png().toFile(path);
}
