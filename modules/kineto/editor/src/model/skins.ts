import type { Attachment } from '../../../engine/core/attachments/Attachment';
import { BoundingBoxAttachment } from '../../../engine/core/attachments/BoundingBoxAttachment';
import { ClippingAttachment } from '../../../engine/core/attachments/ClippingAttachment';
import { MeshAttachment } from '../../../engine/core/attachments/MeshAttachment';
import { PathAttachment } from '../../../engine/core/attachments/PathAttachment';
import { PointAttachment } from '../../../engine/core/attachments/PointAttachment';
import { RegionAttachment } from '../../../engine/core/attachments/RegionAttachment';
import type { Skeleton } from '../../../engine/core/Skeleton';
import type { SkinEntry } from '../../../engine/core/Skin';

/** Attachments a slot can show with the current skin(s): skin entries first, then the default skin's. */
export function slotAttachments(sk: Skeleton, slotIndex: number): { name: string; attachment: Attachment }[] {
  const seen = new Map<string, Attachment>();
  const entries: SkinEntry[] = [];
  sk.skin?.getAttachmentsForSlot(slotIndex, entries);
  sk.data.defaultSkin?.getAttachmentsForSlot(slotIndex, entries);
  for (const e of entries) if (!seen.has(e.placeholder)) seen.set(e.placeholder, e.attachment);
  return [...seen].map(([name, attachment]) => ({ name, attachment }));
}

/** Short type label for an attachment. */
export function attachmentType(a: Attachment): string {
  if (a instanceof RegionAttachment) return 'region';
  if (a instanceof MeshAttachment) return 'mesh';
  if (a instanceof ClippingAttachment) return 'clipping';
  if (a instanceof BoundingBoxAttachment) return 'bounds';
  if (a instanceof PathAttachment) return 'path';
  if (a instanceof PointAttachment) return 'point';
  return 'attachment';
}
