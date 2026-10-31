import type { Attachment } from './attachments/Attachment';
import { ClippingAttachment } from './attachments/ClippingAttachment';
import { MeshAttachment } from './attachments/MeshAttachment';
import { RegionAttachment } from './attachments/RegionAttachment';
import { Bone } from './Bone';
import type { Constraint } from './Constraint';
import { DrawOrder } from './DrawOrder';
import type { Physics } from './Physics';
import { PhysicsConstraint } from './PhysicsConstraint';
import type { Posed } from './Posed';
import type { SkeletonClipping } from './render/index';
import type { SkeletonData } from './SkeletonData';
import type { Skin } from './Skin';
import { Slot } from './Slot';
import { type NumberArrayLike, Utils } from './Utils';
import { Color } from './Color';
import { Vector2 } from './Vector2';

export class Skeleton {
  private static quadTriangles = [0, 1, 2, 2, 3, 0];
  static yDown = false;
  static get yDir(): number {
    return Skeleton.yDown ? -1 : 1;
  }

  readonly data: SkeletonData;
  readonly bones: Array<Bone>;
  readonly slots: Array<Slot>;
  readonly drawOrder: DrawOrder;
  readonly constraints: Array<Constraint<any, any, any>>;
  readonly physics: Array<PhysicsConstraint>;
  readonly _updateCache = [] as any[];
  readonly resetCache: Array<Posed<any, any>> = [];
  skin: Skin | null = null;
  readonly color: Color;
  scaleX = 1;
  private _scaleY = 1;

  public get scaleY() {
    return this._scaleY * Skeleton.yDir;
  }

  public set scaleY(scaleY: number) {
    this._scaleY = scaleY;
  }

  x = 0;
  y = 0;
  time = 0;
  windX = 1;
  windY = 0;
  gravityX = 0;
  gravityY = 1;
  _update = 0;

  constructor(data: SkeletonData) {
    if (!data) throw new Error('data cannot be null.');
    this.data = data;

    this.bones = [] as Bone[];
    for (let i = 0; i < data.bones.length; i++) {
      const boneData = data.bones[i];
      let bone: Bone;
      if (!boneData.parent) bone = new Bone(boneData, null);
      else {
        const parent = this.bones[boneData.parent.index];
        bone = new Bone(boneData, parent);
        parent.children.push(bone);
      }
      this.bones.push(bone);
    }

    this.slots = [] as Slot[];
    for (const slotData of this.data.slots) this.slots.push(new Slot(slotData, this));
    this.drawOrder = new DrawOrder(this.slots);

    this.physics = [] as PhysicsConstraint[];

    this.constraints = [] as Constraint<any, any, any>[];
    for (const constraintData of this.data.constraints) {
      const constraint = constraintData.create(this);
      if (constraint instanceof PhysicsConstraint) this.physics.push(constraint);
      this.constraints.push(constraint);
    }

    this.color = new Color(1, 1, 1, 1);

    this.updateCache();
  }

  updateCache() {
    this._updateCache.length = 0;
    this.resetCache.length = 0;

    this.drawOrder.unconstrained();
    const slots = this.slots;
    for (let i = 0, n = slots.length; i < n; i++) slots[i].unconstrained();

    const bones = this.bones;
    const boneCount = bones.length;
    for (let i = 0, n = boneCount; i < n; i++) {
      const bone = bones[i];
      bone.sorted = bone.data.skinRequired;
      bone.active = !bone.sorted;
      bone.unconstrained();
    }
    if (this.skin) {
      const skinBones = this.skin.bones;
      for (let i = 0, n = this.skin.bones.length; i < n; i++) {
        let bone: Bone | null = this.bones[skinBones[i].index];
        do {
          bone.sorted = false;
          bone.active = true;
          bone = bone.parent;
        } while (bone);
      }
    }

    const constraints = this.constraints;
    let n = this.constraints.length;
    for (let i = 0; i < n; i++) constraints[i].unconstrained();
    for (let i = 0; i < n; i++) {
      const constraint = constraints[i];
      constraint.active =
        constraint.isSourceActive() &&
        (!constraint.data.skinRequired || (this.skin != null && this.skin.constraints.includes(constraint.data)));
      if (constraint.active) constraint.sort(this);
    }

    for (let i = 0; i < boneCount; i++) this.sortBone(bones[i]);

    n = this._updateCache.length;
    for (let i = 0; i < n; i++) {
      const updateable = this._updateCache[i];
      if (updateable instanceof Bone) this._updateCache[i] = updateable.appliedPose;
    }
  }

  constrained(object: Posed<any, any>) {
    if (object.pose === object.appliedPose) {
      object.constrained();
      this.resetCache.push(object);
    }
  }

  sortBone(bone: Bone) {
    if (bone.sorted || !bone.active) return;
    const parent = bone.parent;
    if (parent) this.sortBone(parent);
    bone.sorted = true;
    this._updateCache.push(bone);
  }

  sortReset(bones: Array<Bone>) {
    for (let i = 0, n = bones.length; i < n; i++) {
      const bone = bones[i];
      if (bone.active) {
        if (bone.sorted) this.sortReset(bone.children);
        bone.sorted = false;
      }
    }
  }

  updateWorldTransform(physics: Physics): void {
    this._update++;

    if (this.drawOrder.appliedPose === this.drawOrder.constrainedPose) this.drawOrder.resetConstrained();
    const resetCache = this.resetCache;
    for (let i = 0, n = this.resetCache.length; i < n; i++) resetCache[i].resetConstrained();

    const updateCache = this._updateCache;
    for (let i = 0, n = this._updateCache.length; i < n; i++) updateCache[i].update(this, physics);
  }

  setupPose() {
    this.setupPoseBones();
    this.setupPoseSlots();
  }

  setupPoseBones() {
    const bones = this.bones;
    for (let i = 0, n = bones.length; i < n; i++) bones[i].setupPose();

    const constraints = this.constraints;
    for (let i = 0, n = constraints.length; i < n; i++) constraints[i].setupPose();
  }

  setupPoseSlots() {
    this.drawOrder.setupPose();
    const slots = this.slots;
    for (let i = 0, n = slots.length; i < n; i++) slots[i].setupPose();
  }

  getRootBone() {
    if (this.bones.length === 0) return null;
    return this.bones[0];
  }

  findBone(boneName: string) {
    if (!boneName) throw new Error('boneName cannot be null.');
    const bones = this.bones;
    for (let i = 0, n = bones.length; i < n; i++) if (bones[i].data.name === boneName) return bones[i];
    return null;
  }

  findSlot(slotName: string) {
    if (!slotName) throw new Error('slotName cannot be null.');
    const slots = this.slots;
    for (let i = 0, n = slots.length; i < n; i++) if (slots[i].data.name === slotName) return slots[i];
    return null;
  }

  setSkin(skinName: string): void;

  setSkin(newSkin: Skin | null): void;

  setSkin(newSkin: Skin | null | string): void {
    if (typeof newSkin === 'string') this.setSkinByName(newSkin);
    else this.setSkinBySkin(newSkin);
  }

  private setSkinByName(skinName: string) {
    const skin = this.data.findSkin(skinName);
    if (!skin) throw new Error(`Skin not found: ${skinName}`);
    this.setSkin(skin);
  }

  private setSkinBySkin(newSkin: Skin | null) {
    if (newSkin === this.skin) return;
    if (newSkin) {
      if (this.skin) newSkin.attachAll(this, this.skin);
      else {
        const slots = this.slots;
        for (let i = 0, n = slots.length; i < n; i++) {
          const slot = slots[i];
          const name = slot.data.attachmentName;
          if (name) {
            const attachment = newSkin.getAttachment(i, name);
            if (attachment) slot.pose.setAttachment(attachment);
          }
        }
      }
    }
    this.skin = newSkin;
    this.updateCache();
  }

  getAttachment(slotName: string, placeholder: string): Attachment | null;

  getAttachment(slotIndex: number, placeholder: string): Attachment | null;

  getAttachment(slotNameOrIndex: string | number, placeholder: string): Attachment | null {
    if (typeof slotNameOrIndex === 'string') return this.getAttachmentByName(slotNameOrIndex, placeholder);
    return this.getAttachmentByIndex(slotNameOrIndex, placeholder);
  }

  private getAttachmentByName(slotName: string, placeholder: string): Attachment | null {
    const slot = this.data.findSlot(slotName);
    if (!slot) throw new Error(`Can't find slot with name ${slotName}`);
    return this.getAttachment(slot.index, placeholder);
  }

  private getAttachmentByIndex(slotIndex: number, placeholder: string): Attachment | null {
    if (!placeholder) throw new Error('placeholder cannot be null.');
    if (this.skin) {
      const attachment = this.skin.getAttachment(slotIndex, placeholder);
      if (attachment) return attachment;
    }
    if (this.data.defaultSkin) return this.data.defaultSkin.getAttachment(slotIndex, placeholder);
    return null;
  }

  setAttachment(slotName: string, placeholder: string | null) {
    if (!slotName) throw new Error('slotName cannot be null.');
    const slot = this.findSlot(slotName);
    if (!slot) throw new Error(`Slot not found: ${slotName}`);
    let attachment: Attachment | null = null;
    if (placeholder) {
      attachment = this.getAttachment(slot.data.index, placeholder);
      if (!attachment) throw new Error(`Attachment not found: ${placeholder}, for slot: ${slotName}`);
    }
    slot.pose.setAttachment(attachment);
  }

  findConstraint<T extends Constraint<any, any, any>>(
    constraintName: string,
    type: abstract new (...args: any[]) => T,
  ): T | null {
    if (constraintName == null) throw new Error('constraintName cannot be null.');
    if (type == null) throw new Error('type cannot be null.');
    const constraints = this.constraints;
    for (let i = 0, n = constraints.length; i < n; i++) {
      const constraint = constraints[i];
      if (constraint instanceof type && constraint.data.name === constraintName) return constraint as T;
    }
    return null;
  }

  getBoundsRect(clipper?: SkeletonClipping) {
    const offset = new Vector2();
    const size = new Vector2();
    this.getBounds(offset, size, undefined, clipper);
    return { x: offset.x, y: offset.y, width: size.x, height: size.y };
  }

  getBounds(
    offset: Vector2,
    size: Vector2,
    temp: Array<number> = new Array<number>(2),
    clipper: SkeletonClipping | null = null,
  ) {
    if (!offset) throw new Error('offset cannot be null.');
    if (!size) throw new Error('size cannot be null.');
    const drawOrder = this.drawOrder.appliedPose;
    const slots = drawOrder;
    let minX = Number.POSITIVE_INFINITY,
      minY = Number.POSITIVE_INFINITY,
      maxX = Number.NEGATIVE_INFINITY,
      maxY = Number.NEGATIVE_INFINITY;
    for (let i = 0, n = drawOrder.length; i < n; i++) {
      const slot = slots[i];
      if (!slot.bone.active) continue;
      let verticesLength = 0;
      let vertices: NumberArrayLike | null = null;
      let triangles: NumberArrayLike | null = null;
      const attachment = slot.appliedPose.attachment;
      if (attachment) {
        if (attachment instanceof RegionAttachment) {
          verticesLength = 8;
          vertices = Utils.setArraySize(temp, verticesLength, 0);
          attachment.computeWorldVertices(slot, attachment.getOffsets(slot.appliedPose), vertices, 0, 2);
          triangles = Skeleton.quadTriangles;
        } else if (attachment instanceof MeshAttachment) {
          verticesLength = attachment.worldVerticesLength;
          vertices = Utils.setArraySize(temp, verticesLength, 0);
          attachment.computeWorldVertices(this, slot, 0, verticesLength, vertices, 0, 2);
          triangles = attachment.triangles;
        } else if (attachment instanceof ClippingAttachment && clipper) {
          clipper.clipEnd(slot);
          clipper.clipStart(this, slot, attachment);
          continue;
        }
        if (vertices && triangles) {
          if (clipper?.isClipping() && clipper.clipTriangles(vertices, triangles, triangles.length)) {
            vertices = clipper.clippedVertices;
            verticesLength = clipper.clippedVertices.length;
          }
          for (let ii = 0, nn = vertices.length; ii < nn; ii += 2) {
            const x = vertices[ii],
              y = vertices[ii + 1];
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
          }
        }
      }
      if (clipper) clipper.clipEnd(slot);
    }
    if (clipper) clipper.clipEnd();
    offset.set(minX, minY);
    size.set(maxX - minX, maxY - minY);
  }

  public setScale(scaleX: number, scaleY: number) {
    this.scaleX = scaleX;
    this.scaleY = scaleY;
  }

  public setPosition(x: number, y: number) {
    this.x = x;
    this.y = y;
  }

  update(delta: number) {
    this.time += delta;
  }

  physicsTranslate(x: number, y: number) {
    const constraints = this.physics;
    for (let i = 0, n = constraints.length; i < n; i++) constraints[i].translate(x, y);
  }

  physicsRotate(x: number, y: number, degrees: number) {
    const constraints = this.physics;
    for (let i = 0, n = constraints.length; i < n; i++) constraints[i].rotate(x, y, degrees);
  }
}
