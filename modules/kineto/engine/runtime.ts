import { AtlasAttachmentLoader } from './core/AtlasAttachmentLoader';
import { SkeletonBinary } from './core/SkeletonBinary';
import type { SkeletonData } from './core/SkeletonData';
import { SkeletonJson } from './core/SkeletonJson';
import type { TextureAtlas } from './core/TextureAtlas';
import type { SkeletonData as DocData } from './doc/data';
import { readSkeleton } from './doc/read';
import { writeSkeleton } from './doc/write';

/**
 * Runtime skeleton data from a file: Kineto 4.3 JSON (object or text) or `.skel` bytes.
 * Older JSON (3.8 / 4.0-4.2) goes through the doc model, which writes it as 4.3.
 */
export function loadSkeletonData(file: string | object | Uint8Array | ArrayBuffer, atlas: TextureAtlas): SkeletonData {
  const loader = new AtlasAttachmentLoader(atlas);
  if (file instanceof Uint8Array || file instanceof ArrayBuffer) return new SkeletonBinary(loader).readSkeletonData(file);
  const json = typeof file === 'string' ? JSON.parse(file) : (file as Record<string, any>);
  const version: string = json.skeleton?.format ?? '';
  if (version.startsWith('4.3') || json.constraints) return new SkeletonJson(loader).readSkeletonData(json);
  return new SkeletonJson(loader).readSkeletonData(writeSkeleton(readSkeleton(json)));
}

/** Runtime skeleton data for an edited doc. Call again after each edit. */
export function docToRuntime(doc: DocData, atlas: TextureAtlas): SkeletonData {
  return new SkeletonJson(new AtlasAttachmentLoader(atlas)).readSkeletonData(writeSkeleton(doc));
}
