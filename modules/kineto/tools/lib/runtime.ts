import { AtlasAttachmentLoader } from '../../engine/core/AtlasAttachmentLoader';
import { Physics } from '../../engine/core/Physics';
import { Skeleton } from '../../engine/core/Skeleton';
import type { SkeletonData as RuntimeData } from '../../engine/core/SkeletonData';
import { SkeletonJson } from '../../engine/core/SkeletonJson';
import { TextureAtlas, TextureAtlasPage, TextureAtlasRegion } from '../../engine/core/TextureAtlas';
import type { SkeletonData } from '../../engine/doc/data';
import { writeSkeleton } from '../../engine/doc/write';
import { docToRuntime } from '../../engine/runtime';

/** Gives every image a 1x1 placeholder region, so bones and attachments load without the atlas (nothing draws). */
class PlaceholderLoader extends AtlasAttachmentLoader {
  private readonly page = new TextureAtlasPage('placeholder');

  constructor() {
    super(new TextureAtlas(''));
    this.page.width = this.page.height = 1;
  }

  protected findRegion(_name: string, path: string) {
    const r = new TextureAtlasRegion(this.page, path);
    r.width = r.height = r.originalWidth = r.originalHeight = 1;
    r.u2 = r.v2 = 1;
    return r;
  }
}

/** Core data for a doc: with its atlas when drawing, without for pose maths (bones, constraints, swaps). */
export function runtimeData(doc: SkeletonData, atlas?: TextureAtlas): RuntimeData {
  return atlas ? docToRuntime(doc, atlas) : new SkeletonJson(new PlaceholderLoader()).readSkeletonData(writeSkeleton(doc));
}

/** A skeleton in its setup pose with world transforms, constraints applied, physics `mode`. */
export function setupSkeleton(data: RuntimeData, mode = Physics.reset): Skeleton {
  const sk = new Skeleton(data);
  sk.setupPose();
  sk.updateWorldTransform(mode);
  return sk;
}
