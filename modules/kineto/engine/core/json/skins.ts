import type { MeshAttachment } from '../attachments/MeshAttachment';
import { IkConstraintData } from '../IkConstraintData';
import { PathConstraintData } from '../PathConstraintData';
import { PhysicsConstraintData } from '../PhysicsConstraintData';
import { SkeletonData } from '../SkeletonData';
import { Skin } from '../Skin';
import { SliderData } from '../SliderData';
import { TransformConstraintData } from '../TransformConstraintData';
import type { SkeletonJson } from '../SkeletonJson';

export function readJsonSkins(json: SkeletonJson, root: any, skeletonData: SkeletonData) {
  if (root.skins) {
    for (let i = 0; i < root.skins.length; i++) {
      const skinMap = root.skins[i];
      const skin = new Skin(skinMap.name);

      if (skinMap.bones) {
        for (let ii = 0; ii < skinMap.bones.length; ii++) {
          const boneName = skinMap.bones[ii];
          const bone = skeletonData.findBone(boneName);
          if (!bone) throw new Error(`Couldn't find bone ${boneName} for skin ${skinMap.name}.`);
          skin.bones.push(bone);
        }
      }

      if (skinMap.ik) {
        for (let ii = 0; ii < skinMap.ik.length; ii++) {
          const constraintName = skinMap.ik[ii];
          const constraint = skeletonData.findConstraint(constraintName, IkConstraintData);
          if (!constraint) throw new Error(`Couldn't find IK constraint ${constraintName} for skin ${skinMap.name}.`);
          skin.constraints.push(constraint);
        }
      }

      if (skinMap.transform) {
        for (let ii = 0; ii < skinMap.transform.length; ii++) {
          const constraintName = skinMap.transform[ii];
          const constraint = skeletonData.findConstraint(constraintName, TransformConstraintData);
          if (!constraint)
            throw new Error(`Couldn't find transform constraint ${constraintName} for skin ${skinMap.name}.`);
          skin.constraints.push(constraint);
        }
      }

      if (skinMap.path) {
        for (let ii = 0; ii < skinMap.path.length; ii++) {
          const constraintName = skinMap.path[ii];
          const constraint = skeletonData.findConstraint(constraintName, PathConstraintData);
          if (!constraint) throw new Error(`Couldn't find path constraint ${constraintName} for skin ${skinMap.name}.`);
          skin.constraints.push(constraint);
        }
      }

      if (skinMap.physics) {
        for (let ii = 0; ii < skinMap.physics.length; ii++) {
          const constraintName = skinMap.physics[ii];
          const constraint = skeletonData.findConstraint(constraintName, PhysicsConstraintData);
          if (!constraint)
            throw new Error(`Couldn't find physics constraint ${constraintName} for skin ${skinMap.name}.`);
          skin.constraints.push(constraint);
        }
      }

      if (skinMap.slider) {
        for (let ii = 0; ii < skinMap.slider.length; ii++) {
          const constraintName = skinMap.slider[ii];
          const constraint = skeletonData.findConstraint(constraintName, SliderData);
          if (!constraint)
            throw new Error(`Couldn't find slider constraint ${constraintName} for skin ${skinMap.name}.`);
          skin.constraints.push(constraint);
        }
      }

      for (const slotName in skinMap.attachments) {
        const slot = skeletonData.findSlot(slotName);
        if (!slot) throw new Error(`Couldn't find skin slot ${slotName} for skin ${skinMap.name}.`);
        const slotMap = skinMap.attachments[slotName];
        for (const entryName in slotMap) {
          const attachment = json.readAttachment(slotMap[entryName], skin, slot.index, entryName, skeletonData);
          if (attachment) skin.setAttachment(slot.index, entryName, attachment);
        }
      }
      skeletonData.skins.push(skin);
      if (skin.name === 'default') skeletonData.defaultSkin = skin;
    }
  }

  for (let i = 0, n = json.linkedMeshes.length; i < n; i++) {
    const linkedMesh = json.linkedMeshes[i];
    const skin = !linkedMesh.skin ? skeletonData.defaultSkin : skeletonData.findSkin(linkedMesh.skin);
    if (!skin) throw new Error(`Skin not found: ${linkedMesh.skin}`);
    const source = skin.getAttachment(linkedMesh.sourceIndex, linkedMesh.source);
    if (!source) throw new Error(`Source mesh not found: ${linkedMesh.source}`);
    linkedMesh.mesh.timelineAttachment = linkedMesh.inheritTimelines ? source : linkedMesh.mesh;
    linkedMesh.mesh.setSourceMesh(source as MeshAttachment);
    linkedMesh.mesh.updateSequence();

    outer: if (linkedMesh.inheritTimelines && linkedMesh.slotIndex !== linkedMesh.sourceIndex) {
      const slots = source.timelineSlots;
      for (const existing of slots) if (existing === linkedMesh.slotIndex) break outer;
      const newSlots = [...slots];
      newSlots[slots.length] = linkedMesh.slotIndex;
      source.timelineSlots = newSlots;
    }
  }
  json.linkedMeshes.length = 0;
}
