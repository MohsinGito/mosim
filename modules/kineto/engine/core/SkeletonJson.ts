import type { Attachment, VertexAttachment } from './attachments/Attachment';
import type { AttachmentLoader } from './attachments/AttachmentLoader';
import { BoneData, Inherit } from './BoneData';
import { EventData } from './animation/index';
import { SkeletonData } from './SkeletonData';
import { Skin } from './Skin';
import { SliderData } from './SliderData';
import { BlendMode, SlotData } from './SlotData';
import { Utils } from './Utils';
import { Color } from './Color';
import { LinkedMesh, readJsonAttachment, readJsonSequence, readJsonVertices } from './json/attachments';
import { readJsonAnimation } from './json/animations';
import { readJsonConstraints } from './json/constraints';
import { readJsonSkins } from './json/skins';
import { getValue } from './json/timelines';

export class SkeletonJson {
  attachmentLoader: AttachmentLoader;
  scale = 1;
  readonly linkedMeshes = [] as LinkedMesh[];

  constructor(attachmentLoader: AttachmentLoader) {
    this.attachmentLoader = attachmentLoader;
  }

  readSkeletonData(json: string | any): SkeletonData {
    const scale = this.scale;
    const skeletonData = new SkeletonData();
    const root = typeof json === 'string' ? JSON.parse(json) : json;

    const skeletonMap = root.skeleton;
    if (skeletonMap) {
      skeletonData.hash = skeletonMap.hash;
      skeletonData.version = skeletonMap.format;
      skeletonData.x = skeletonMap.x;
      skeletonData.y = skeletonMap.y;
      skeletonData.width = skeletonMap.width;
      skeletonData.height = skeletonMap.height;
      skeletonData.referenceScale = getValue(skeletonMap, 'referenceScale', 100) * scale;
      skeletonData.fps = skeletonMap.fps;
      skeletonData.imagesPath = skeletonMap.images ?? null;
      skeletonData.audioPath = skeletonMap.audio ?? null;
    }

    if (root.bones) {
      for (let i = 0; i < root.bones.length; i++) {
        const boneMap = root.bones[i];

        let parent: BoneData | null = null;
        const parentName: string = getValue(boneMap, 'parent', null);
        if (parentName) parent = skeletonData.findBone(parentName);
        const data = new BoneData(skeletonData.bones.length, boneMap.name, parent);
        data.length = getValue(boneMap, 'length', 0) * scale;
        const setup = data.setupPose;
        setup.x = getValue(boneMap, 'x', 0) * scale;
        setup.y = getValue(boneMap, 'y', 0) * scale;
        setup.rotation = getValue(boneMap, 'rotation', 0);
        setup.scaleX = getValue(boneMap, 'scaleX', 1);
        setup.scaleY = getValue(boneMap, 'scaleY', 1);
        setup.shearX = getValue(boneMap, 'shearX', 0);
        setup.shearY = getValue(boneMap, 'shearY', 0);
        setup.inherit = Utils.enumValue(Inherit, getValue(boneMap, 'inherit', 'Normal'));
        data.skinRequired = getValue(boneMap, 'skin', false);

        const color = getValue(boneMap, 'color', null);
        if (color) data.color.setFromString(color);
        data.icon = getValue(boneMap, 'icon', undefined);
        data.iconSize = getValue(boneMap, 'iconSize', 1);
        data.iconRotation = getValue(boneMap, 'iconRotation', 0);

        skeletonData.bones.push(data);
      }
    }

    if (root.slots) {
      for (let i = 0; i < root.slots.length; i++) {
        const slotMap = root.slots[i];
        const slotName = slotMap.name;

        const boneData = skeletonData.findBone(slotMap.bone);
        if (!boneData) throw new Error(`Couldn't find bone ${slotMap.bone} for slot ${slotName}`);
        const data = new SlotData(skeletonData.slots.length, slotName, boneData);

        const color: string = getValue(slotMap, 'color', null);
        if (color) data.setupPose.color.setFromString(color);

        const dark: string = getValue(slotMap, 'dark', null);
        if (dark) data.setupPose.darkColor = Color.fromString(dark);

        data.attachmentName = getValue(slotMap, 'attachment', null);
        data.blendMode = Utils.enumValue(BlendMode, getValue(slotMap, 'blend', 'normal'));
        data.visible = getValue(slotMap, 'visible', true);
        skeletonData.slots.push(data);
      }
    }

    readJsonConstraints(root, skeletonData, scale);
    readJsonSkins(this, root, skeletonData);

    if (root.events) {
      for (const eventName in root.events) {
        const eventMap = root.events[eventName];
        const data = new EventData(eventName);
        const setup = data.setupPose;
        setup.intValue = getValue(eventMap, 'int', 0);
        setup.floatValue = getValue(eventMap, 'float', 0);
        setup.stringValue = getValue(eventMap, 'string', '');
        data._audioPath = getValue(eventMap, 'audio', null);
        if (data.audioPath) {
          setup.volume = getValue(eventMap, 'volume', setup.volume);
          setup.balance = getValue(eventMap, 'balance', setup.balance);
        }
        skeletonData.events.push(data);
      }
    }

    if (root.animations) {
      for (const animationName in root.animations) {
        const animationMap = root.animations[animationName];
        this.readAnimation(animationMap, animationName, skeletonData);
      }
    }

    if (root.constraints) {
      for (const animationName in root.constraints) {
        const animationMap = root.constraints[animationName];
        if (animationMap.type === 'slider') {
          const data = skeletonData.findConstraint(animationMap.name, SliderData);
          const animationName = animationMap.animation;
          const animation = skeletonData.findAnimation(animationName);
          if (!animation) throw new Error(`Slider animation not found: ${animationName}`);

          data!.animation = animation;
        }
      }
    }

    return skeletonData;
  }

  readAttachment(
    map: any,
    skin: Skin,
    slotIndex: number,
    placeholder: string,
    skeletonData: SkeletonData,
  ): Attachment | null {
    return readJsonAttachment(this, map, skin, slotIndex, placeholder, skeletonData);
  }

  readSequence(map: object) {
    return readJsonSequence(map);
  }

  readVertices(map: any, attachment: VertexAttachment, verticesLength: number) {
    readJsonVertices(this, map, attachment, verticesLength);
  }

  readAnimation(map: any, name: string, skeletonData: SkeletonData) {
    readJsonAnimation(this, map, name, skeletonData);
  }
}
