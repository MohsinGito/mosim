import type { Attachment } from './attachments/Attachment';
import { MeshAttachment } from './attachments/MeshAttachment';
import type { BoneData } from './BoneData';
import type { ConstraintData } from './ConstraintData';
import type { Skeleton } from './Skeleton';
import { type StringMap } from './Utils';
import { Color } from './Color';

export class SkinEntry {
  slotIndex: number = 0;
  placeholder: string;
  attachment: Attachment;

  constructor(slotIndex: number = 0, placeholder: string, attachment: Attachment) {
    this.slotIndex = slotIndex;
    this.placeholder = placeholder;
    this.attachment = attachment;
  }
}

export class Skin {
  name: string;
  attachments = [] as StringMap<Attachment>[];
  bones = [] as BoneData[];
  constraints = [] as ConstraintData<any, any>[];
  color = new Color(0.99607843, 0.61960787, 0.30980393, 1);

  constructor(name: string) {
    if (!name) throw new Error('name cannot be null.');
    this.name = name;
  }

  setAttachment(slotIndex: number, placeholder: string, attachment: Attachment) {
    if (!attachment) throw new Error('attachment cannot be null.');
    const attachments = this.attachments;
    if (slotIndex >= attachments.length) attachments.length = slotIndex + 1;
    if (!attachments[slotIndex]) attachments[slotIndex] = {};
    attachments[slotIndex][placeholder] = attachment;
  }

  addSkin(skin: Skin) {
    for (let i = 0; i < skin.bones.length; i++) {
      const bone = skin.bones[i];
      let contained = false;
      for (let ii = 0; ii < this.bones.length; ii++) {
        if (this.bones[ii] === bone) {
          contained = true;
          break;
        }
      }
      if (!contained) this.bones.push(bone);
    }

    for (let i = 0; i < skin.constraints.length; i++) {
      const constraint = skin.constraints[i];
      let contained = false;
      for (let ii = 0; ii < this.constraints.length; ii++) {
        if (this.constraints[ii] === constraint) {
          contained = true;
          break;
        }
      }
      if (!contained) this.constraints.push(constraint);
    }

    const attachments = skin.getAttachments();
    for (let i = 0; i < attachments.length; i++) {
      const attachment = attachments[i];
      this.setAttachment(attachment.slotIndex, attachment.placeholder, attachment.attachment);
    }
  }

  copySkin(skin: Skin) {
    for (let i = 0; i < skin.bones.length; i++) {
      const bone = skin.bones[i];
      let contained = false;
      for (let ii = 0; ii < this.bones.length; ii++) {
        if (this.bones[ii] === bone) {
          contained = true;
          break;
        }
      }
      if (!contained) this.bones.push(bone);
    }

    for (let i = 0; i < skin.constraints.length; i++) {
      const constraint = skin.constraints[i];
      let contained = false;
      for (let ii = 0; ii < this.constraints.length; ii++) {
        if (this.constraints[ii] === constraint) {
          contained = true;
          break;
        }
      }
      if (!contained) this.constraints.push(constraint);
    }

    const attachments = skin.getAttachments();
    for (let i = 0; i < attachments.length; i++) {
      const attachment = attachments[i];
      if (!attachment.attachment) continue;
      if (attachment.attachment instanceof MeshAttachment) {
        attachment.attachment = attachment.attachment.newLinkedMesh();
        this.setAttachment(attachment.slotIndex, attachment.placeholder, attachment.attachment);
      } else {
        attachment.attachment = attachment.attachment.copy();
        this.setAttachment(attachment.slotIndex, attachment.placeholder, attachment.attachment);
      }
    }
  }

  getAttachment(slotIndex: number, placeholder: string): Attachment | null {
    const dictionary = this.attachments[slotIndex];
    return dictionary ? dictionary[placeholder] : null;
  }

  removeAttachment(slotIndex: number, placeholder: string) {
    const dictionary = this.attachments[slotIndex];
    if (dictionary) delete dictionary[placeholder];
  }

  getAttachments(): Array<SkinEntry> {
    const entries: SkinEntry[] = [];
    for (let i = 0; i < this.attachments.length; i++) {
      const slotAttachments = this.attachments[i];
      if (slotAttachments) {
        for (const name in slotAttachments) {
          const attachment = slotAttachments[name];
          if (attachment) entries.push(new SkinEntry(i, name, attachment));
        }
      }
    }
    return entries;
  }

  getAttachmentsForSlot(slotIndex: number, attachments: Array<SkinEntry>) {
    const slotAttachments = this.attachments[slotIndex];
    if (slotAttachments) {
      for (const name in slotAttachments) {
        const attachment = slotAttachments[name];
        if (attachment) attachments.push(new SkinEntry(slotIndex, name, attachment));
      }
    }
  }

  clear() {
    this.attachments.length = 0;
    this.bones.length = 0;
    this.constraints.length = 0;
  }

  attachAll(skeleton: Skeleton, oldSkin: Skin) {
    let slotIndex = 0;
    for (let i = 0; i < skeleton.slots.length; i++) {
      const slot = skeleton.slots[i];
      const slotAttachment = slot.pose.getAttachment();
      if (slotAttachment && slotIndex < oldSkin.attachments.length) {
        const dictionary = oldSkin.attachments[slotIndex];
        for (const placeholder in dictionary) {
          const skinAttachment: Attachment = dictionary[placeholder];
          if (slotAttachment === skinAttachment) {
            const attachment = this.getAttachment(slotIndex, placeholder);
            if (attachment) slot.pose.setAttachment(attachment);
            break;
          }
        }
      }
      slotIndex++;
    }
  }
}
