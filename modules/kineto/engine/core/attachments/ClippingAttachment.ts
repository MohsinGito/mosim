import type { SlotData } from '../SlotData';
import { Color } from '../Color';
import { type Attachment, VertexAttachment } from './Attachment';

export class ClippingAttachment extends VertexAttachment {
  endSlot: SlotData | null = null;
  convex = false;
  inverse = false;
  color = new Color(0.2275, 0.2275, 0.8078, 1);

  constructor(name: string) {
    super(name);
  }

  copy(): Attachment {
    const copy = new ClippingAttachment(this.name);
    this.copyTo(copy);
    copy.endSlot = this.endSlot;
    copy.convex = this.convex;
    copy.inverse = this.inverse;
    copy.color.setFromColor(this.color);
    return copy;
  }
}
