import type { Bone } from '../../../engine/core/Bone';
import { IkConstraint } from '../../../engine/core/IkConstraint';
import { PathConstraint } from '../../../engine/core/PathConstraint';
import { PhysicsConstraint } from '../../../engine/core/PhysicsConstraint';
import type { Skeleton } from '../../../engine/core/Skeleton';
import { Slider } from '../../../engine/core/Slider';
import { TransformConstraint } from '../../../engine/core/TransformConstraint';
import type { Selection } from '../model/app';
import { attachmentType, slotAttachments } from '../model/skins';

export interface TreeNode {
  id: string;
  label: string;
  icon: string;
  sel?: Selection;
  kids: TreeNode[];
  /** Attachment currently shown by its slot. */
  active?: boolean;
  meta?: string;
}

const node = (id: string, label: string, icon: string, kids: TreeNode[] = [], sel?: Selection, meta?: string): TreeNode =>
  ({ id, label, icon, kids, sel, meta });

function slotNode(sk: Skeleton, i: number): TreeNode {
  const slot = sk.slots[i], name = slot.data.name;
  const cur = slot.pose.attachment;
  const kids = slotAttachments(sk, i).map(({ name: a, attachment }) => ({
    ...node(`a:${name}/${a}`, a, attachmentType(attachment), [], { kind: 'attachment', name: a, slot: name }),
    active: attachment === cur,
  }));
  return node(`s:${name}`, name, 'slot', kids, { kind: 'slot', name });
}

function boneNode(sk: Skeleton, b: Bone, slotsByBone: Map<Bone, number[]>): TreeNode {
  const kids = [
    ...(slotsByBone.get(b) ?? []).map((i) => slotNode(sk, i)),
    ...b.children.map((c) => boneNode(sk, c, slotsByBone)),
  ];
  return node(`b:${b.data.name}`, b.data.name, 'bone', kids, { kind: 'bone', name: b.data.name });
}

const CONSTRAINT_GROUPS: [string, (c: unknown) => boolean][] = [
  ['IK', (c) => c instanceof IkConstraint], ['Transform', (c) => c instanceof TransformConstraint],
  ['Path', (c) => c instanceof PathConstraint], ['Physics', (c) => c instanceof PhysicsConstraint],
  ['Slider', (c) => c instanceof Slider],
];

/** Tree: bones (with slots and attachments), draw order, constraints, skins, events, animations. */
export function buildTree(sk: Skeleton, name: string): TreeNode {
  const slotsByBone = new Map<Bone, number[]>();
  sk.slots.forEach((s, i) => { const l = slotsByBone.get(s.bone) ?? []; l.push(i); slotsByBone.set(s.bone, l); });
  const root = sk.getRootBone();
  const d = sk.data;
  const constraints = CONSTRAINT_GROUPS.map(([label, is]) => node(`cg:${label}`, label, 'folder',
    sk.constraints.filter(is).map((c) => node(`c:${c.data.name}`, c.data.name, label.toLowerCase(), [],
      { kind: 'constraint', name: c.data.name })))).filter((g) => g.kids.length);
  return node('skeleton', name, 'skeleton', [
    node('bones', 'Bones', 'folder', root ? [boneNode(sk, root, slotsByBone)] : [], undefined, String(sk.bones.length)),
    node('draworder', 'Draw order', 'folder', [...sk.drawOrder.appliedPose].reverse().map((s) =>
      node(`d:${s.data.name}`, s.data.name, 'slot', [], { kind: 'slot', name: s.data.name })), undefined, String(sk.slots.length)),
    node('constraints', 'Constraints', 'folder', constraints, undefined, String(sk.constraints.length)),
    node('skins', 'Skins', 'folder', d.skins.map((s) => node(`k:${s.name}`, s.name, 'skin', [], { kind: 'skin', name: s.name })),
      undefined, String(d.skins.length)),
    node('events', 'Events', 'folder', d.events.map((e) => node(`e:${e.name}`, e.name, 'event', [], { kind: 'event', name: e.name })),
      undefined, String(d.events.length)),
    node('animations', 'Animations', 'folder', d.animations.map((a) =>
      node(`n:${a.name}`, a.name, 'animation', [], { kind: 'animation', name: a.name }, `${a.duration.toFixed(2)}s`)),
    undefined, String(d.animations.length)),
  ], { kind: 'skeleton', name });
}
