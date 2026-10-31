import type { Attachment } from './attachments/Attachment';
import { VertexAttachment } from './attachments/Attachment';
import type { Pose } from './Pose';
import { Color } from './Color';

export class SlotPose implements Pose<SlotPose> {
  readonly color = new Color(1, 1, 1, 1);
  darkColor: Color | null = null;
  attachment: Attachment | null = null;
  sequenceIndex = 0;
  readonly deform = [] as number[];

  SlotPose() {}

  public set(pose: SlotPose): void {
    if (pose == null) throw new Error('pose cannot be null.');
    this.color.setFromColor(pose.color);
    if (this.darkColor != null && pose.darkColor != null) this.darkColor.setFromColor(pose.darkColor);
    this.attachment = pose.attachment;
    this.sequenceIndex = pose.sequenceIndex;
    this.deform.length = 0;
    this.deform.push(...pose.deform);
  }

  getAttachment(): Attachment | null {
    return this.attachment;
  }

  setAttachment(attachment: Attachment | null): void {
    if (this.attachment === attachment) return;
    if (
      !(attachment instanceof VertexAttachment) ||
      !(this.attachment instanceof VertexAttachment) ||
      attachment.timelineAttachment !== this.attachment.timelineAttachment
    ) {
      this.deform.length = 0;
    }
    this.attachment = attachment;
    this.sequenceIndex = -1;
  }
}
