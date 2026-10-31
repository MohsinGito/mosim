import type { BoneData as RtBone } from '../../../engine/core/BoneData';
import type { BonePose } from '../../../engine/core/BonePose';
import type { SkeletonData as DocData } from '../../../engine/doc/data';
import type { LocalPose } from '../view/manip';

/** Sets a bone's setup pose on the runtime data (live) and the doc (saved). */
export function setBoneSetup(doc: DocData | null, bone: RtBone, p: Partial<LocalPose>) {
  const s: BonePose = bone.setupPose;
  Object.assign(s, p);
  const d = doc?.bones[bone.index];
  if (!d) return;
  d.x = s.x; d.y = s.y; d.rotation = s.rotation; d.scaleX = s.scaleX; d.scaleY = s.scaleY;
  d.shearX = s.shearX; d.shearY = s.shearY;
}

/** Doc constraint by name, from whichever list holds it. */
export function docConstraint(doc: DocData | null, name: string) {
  if (!doc) return null;
  return doc.ik.find((c) => c.name === name) ?? doc.transform.find((c) => c.name === name)
    ?? doc.physics.find((c) => c.name === name) ?? doc.otherConstraints.find((c) => c.name === name) ?? null;
}
