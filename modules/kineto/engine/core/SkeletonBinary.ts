import type { AttachmentLoader } from './attachments/AttachmentLoader';
import type { MeshAttachment } from './attachments/MeshAttachment';
import { BoneData } from './BoneData';
import { EventData } from './animation/index';
import { SkeletonData } from './SkeletonData';
import { SliderData } from './SliderData';
import { SlotData } from './SlotData';
import { Utils } from './Utils';
import { Color } from './Color';
import { readBinaryAnimation } from './binary/animations';
import { LinkedMesh, readBinarySkin } from './binary/attachments';
import { BinaryInput } from './binary/BinaryInput';
import { readBinaryConstraints } from './binary/constraints';

export class SkeletonBinary {
  scale = 1;
  attachmentLoader: AttachmentLoader;
  readonly linkedMeshes = [] as LinkedMesh[];

  constructor(attachmentLoader: AttachmentLoader) {
    this.attachmentLoader = attachmentLoader;
  }

  readSkeletonData(binary: Uint8Array | ArrayBuffer): SkeletonData {
    const scale = this.scale;

    const skeletonData = new SkeletonData();
    skeletonData.name = '';

    const input = new BinaryInput(binary);

    const lowHash = input.readInt32();
    const highHash = input.readInt32();
    skeletonData.hash = highHash === 0 && lowHash === 0 ? null : highHash.toString(16) + lowHash.toString(16);
    skeletonData.version = input.readString();
    skeletonData.x = input.readFloat();
    skeletonData.y = input.readFloat();
    skeletonData.width = input.readFloat();
    skeletonData.height = input.readFloat();
    skeletonData.referenceScale = input.readFloat() * scale;

    const nonessential = input.readBoolean();
    if (nonessential) {
      skeletonData.fps = input.readFloat();
      skeletonData.imagesPath = input.readString();
      skeletonData.audioPath = input.readString();
    }

    let n = 0;

    n = input.readInt(true);
    for (let i = 0; i < n; i++) {
      const str = input.readString();
      if (!str) throw new Error('String in string table must not be null.');
      input.strings.push(str);
    }

    const bones = skeletonData.bones;
    n = input.readInt(true);
    for (let i = 0; i < n; i++) {
      const name = input.readString();
      if (!name) throw new Error('Bone name must not be null.');
      const parent = i === 0 ? null : bones[input.readInt(true)];
      const data = new BoneData(i, name, parent);
      const setup = data.setupPose;
      setup.rotation = input.readFloat();
      setup.x = input.readFloat() * scale;
      setup.y = input.readFloat() * scale;
      setup.scaleX = input.readFloat();
      setup.scaleY = input.readFloat();
      setup.shearX = input.readFloat();
      setup.shearY = input.readFloat();
      setup.inherit = input.readByte();
      data.length = input.readFloat() * scale;
      data.skinRequired = input.readBoolean();
      if (nonessential) {
        Color.rgba8888ToColor(data.color, input.readInt32());
        data.icon = input.readString() ?? undefined;
        data.iconSize = input.readFloat();
        data.iconRotation = input.readFloat();
        data.visible = input.readBoolean();
      }
      bones.push(data);
    }

    n = input.readInt(true);
    for (let i = 0; i < n; i++) {
      const slotName = input.readString();
      if (!slotName) throw new Error('Slot name must not be null.');
      const boneData = bones[input.readInt(true)];
      const data = new SlotData(i, slotName, boneData);
      Color.rgba8888ToColor(data.setupPose.color, input.readInt32());

      const darkColor = input.readInt32();
      if (darkColor !== -1) Color.rgb888ToColor((data.setupPose.darkColor = new Color()), darkColor);

      data.attachmentName = input.readStringRef();
      data.blendMode = input.readInt(true);
      if (nonessential) data.visible = input.readBoolean();
      skeletonData.slots.push(data);
    }

    const constraints = skeletonData.constraints;
    const constraintCount = input.readInt(true);
    readBinaryConstraints(input, skeletonData, constraintCount, scale, nonessential);

    const defaultSkin = readBinarySkin(this, input, skeletonData, true, nonessential);
    if (defaultSkin) {
      skeletonData.defaultSkin = defaultSkin;
      skeletonData.skins.push(defaultSkin);
    }

    {
      let i = skeletonData.skins.length;
      Utils.setArraySize(skeletonData.skins, (n = i + input.readInt(true)));
      for (; i < n; i++) {
        const skin = readBinarySkin(this, input, skeletonData, false, nonessential);
        if (!skin) throw new Error('readSkin() should not have returned null.');
        skeletonData.skins[i] = skin;
      }
    }

    n = this.linkedMeshes.length;
    for (let i = 0; i < n; i++) {
      const linkedMesh = this.linkedMeshes[i];
      const skin = skeletonData.skins[linkedMesh.skinIndex];
      if (!linkedMesh.source) throw new Error('Linked mesh parent must not be null');
      const source = skin.getAttachment(linkedMesh.sourceIndex, linkedMesh.source);
      if (!source) throw new Error(`Source mesh not found: ${linkedMesh.source}`);
      linkedMesh.mesh.timelineAttachment = linkedMesh.inheritTimelines ? source : linkedMesh.mesh;
      linkedMesh.mesh.setSourceMesh(source as MeshAttachment);
      linkedMesh.mesh.updateSequence();
    }
    this.linkedMeshes.length = 0;

    n = input.readInt(true);
    for (let i = 0; i < n; i++) {
      const eventName = input.readString();
      if (!eventName) throw new Error('Event data name must not be null');
      const data = new EventData(eventName);
      const setup = data.setupPose;
      setup.intValue = input.readInt(false);
      setup.floatValue = input.readFloat();
      setup.stringValue = input.readString();
      data._audioPath = input.readString();
      if (data.audioPath) {
        setup.volume = input.readFloat();
        setup.balance = input.readFloat();
      }
      skeletonData.events.push(data);
    }

    const animations = skeletonData.animations;
    n = input.readInt(true);
    for (let i = 0; i < n; i++) {
      const animationName = input.readString();
      if (!animationName) throw new Error('Animation name must not be null.');
      animations.push(readBinaryAnimation(this, input, animationName, skeletonData, nonessential));
    }

    for (let i = 0; i < constraintCount; i++) {
      const constraint = constraints[i];
      if (constraint instanceof SliderData) constraint.animation = animations[input.readInt(true)];
    }

    return skeletonData;
  }
}
