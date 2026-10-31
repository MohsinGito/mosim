import type { AttachmentLoader } from './attachments/AttachmentLoader';
import { BoundingBoxAttachment } from './attachments/BoundingBoxAttachment';
import { ClippingAttachment } from './attachments/ClippingAttachment';
import { MeshAttachment } from './attachments/MeshAttachment';
import { PathAttachment } from './attachments/PathAttachment';
import { PointAttachment } from './attachments/PointAttachment';
import { RegionAttachment } from './attachments/RegionAttachment';
import type { Sequence } from './attachments/Sequence';
import type { Skin } from './Skin';
import type { TextureAtlas } from './TextureAtlas';

export class AtlasAttachmentLoader implements AttachmentLoader {
  atlas: TextureAtlas;
  allowMissingRegions: boolean;

  constructor(atlas: TextureAtlas, allowMissingRegions = false) {
    this.atlas = atlas;
    this.allowMissingRegions = allowMissingRegions;
  }

  protected findRegions(name: string, basePath: string, sequence: Sequence) {
    const regions = sequence.regions;
    for (let i = 0, n = regions.length; i < n; i++) regions[i] = this.findRegion(name, sequence.getPath(basePath, i));
  }

  protected findRegion(name: string, path: string) {
    const region = this.atlas.findRegion(path);
    if (!region && !this.allowMissingRegions)
      throw new Error(`Region not found in atlas: ${path} (attachment: ${name})`);
    return region;
  }

  newRegionAttachment(
    _skin: Skin,
    _placeholder: string,
    name: string,
    path: string,
    sequence: Sequence,
  ): RegionAttachment {
    this.findRegions(name, path, sequence);
    return new RegionAttachment(name, sequence);
  }

  newMeshAttachment(_skin: Skin, _placeholder: string, name: string, path: string, sequence: Sequence): MeshAttachment {
    this.findRegions(name, path, sequence);
    return new MeshAttachment(name, sequence);
  }

  newBoundingBoxAttachment(_skin: Skin, _placeholder: string, name: string): BoundingBoxAttachment {
    return new BoundingBoxAttachment(name);
  }

  newPathAttachment(_skin: Skin, _placeholder: string, name: string): PathAttachment {
    return new PathAttachment(name);
  }

  newPointAttachment(_skin: Skin, _placeholder: string, name: string): PointAttachment {
    return new PointAttachment(name);
  }

  newClippingAttachment(_skin: Skin, _placeholder: string, name: string): ClippingAttachment {
    return new ClippingAttachment(name);
  }
}
