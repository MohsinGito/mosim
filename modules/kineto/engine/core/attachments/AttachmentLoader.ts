import type { Skin } from '../Skin';
import type { BoundingBoxAttachment } from './BoundingBoxAttachment';
import type { ClippingAttachment } from './ClippingAttachment';
import type { MeshAttachment } from './MeshAttachment';
import type { PathAttachment } from './PathAttachment';
import type { PointAttachment } from './PointAttachment';
import type { RegionAttachment } from './RegionAttachment';
import type { Sequence } from './Sequence';

export interface AttachmentLoader {
  newRegionAttachment(
    skin: Skin,
    placeholder: string,
    name: string,
    path: string,
    sequence: Sequence,
  ): RegionAttachment;

  newMeshAttachment(skin: Skin, placeholder: string, name: string, path: string, sequence: Sequence): MeshAttachment;

  newBoundingBoxAttachment(skin: Skin, placeholder: string, name: string): BoundingBoxAttachment;

  newPathAttachment(skin: Skin, placeholder: string, name: string): PathAttachment;

  newPointAttachment(skin: Skin, placeholder: string, name: string): PointAttachment;

  newClippingAttachment(skin: Skin, placeholder: string, name: string): ClippingAttachment;
}
