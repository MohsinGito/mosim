import type { Animation, CurveTimeline, SkeletonData, Timeline } from '../../../engine/doc/data';

export interface Row {
  label: string;
  depth: number;
  tls: Timeline[];
  header: boolean;
  bone?: number;
  slot?: number;
}

const BONE_KINDS = new Set(['rotate', 'translate', 'translatex', 'translatey', 'scale', 'scalex', 'scaley', 'shear', 'shearx', 'sheary']);
const SLOT_KINDS = new Set(['rgba', 'rgb', 'alpha']);

/** Dopesheet rows: bones (with channel rows), slots, constraints, draw order, events. */
export function buildRows(data: SkeletonData, anim: Animation | null, selectedBone: number): Row[] {
  if (!anim) return [];
  const rows: Row[] = [];
  const byBone = new Map<number, Timeline[]>();
  const bySlot = new Map<number, Timeline[]>();
  const rest: Row[] = [];
  for (const tl of anim.timelines) {
    if (BONE_KINDS.has(tl.kind)) push(byBone, (tl as CurveTimeline).target, tl);
    else if (SLOT_KINDS.has(tl.kind)) push(bySlot, (tl as CurveTimeline).target, tl);
    else if (tl.kind === 'attachment' || tl.kind === 'deform') push(bySlot, tl.slot, tl);
    else if (tl.kind === 'ik') rest.push({ label: `IK ${data.ik[tl.target]?.name}`, depth: 0, tls: [tl], header: false });
    else if (tl.kind === 'transform') rest.push({ label: `Transform ${data.transform[tl.target]?.name}`, depth: 0, tls: [tl], header: false });
    else if (tl.kind === 'drawOrder') rest.push({ label: 'Draw order', depth: 0, tls: [tl], header: false });
    else if (tl.kind === 'event') rest.push({ label: 'Events', depth: 0, tls: [tl], header: false });
    else if (tl.kind === 'raw') rest.push({ label: tl.path.join(' · '), depth: 0, tls: [tl], header: false });
    else {
      const target = (tl as CurveTimeline).target;
      const name = target < 0 ? 'all' : data.physics[target]?.name;
      rest.push({ label: `Physics ${name} ${tl.kind === 'physicsReset' ? 'reset' : tl.kind}`, depth: 0, tls: [tl], header: false });
    }
  }
  if (selectedBone >= 0 && !byBone.has(selectedBone)) byBone.set(selectedBone, []);
  // The selected bone's rows come first so its keys are always in view.
  for (const b of [...byBone.keys()].sort((x, y) => (x === selectedBone ? -1 : y === selectedBone ? 1 : x - y))) {
    const tls = byBone.get(b)!;
    rows.push({ label: data.bones[b].name, depth: 0, tls, header: true, bone: b });
    for (const tl of tls) rows.push({ label: tl.kind, depth: 1, tls: [tl], header: false, bone: b });
  }
  for (const s of [...bySlot.keys()].sort((x, y) => x - y)) {
    const tls = bySlot.get(s)!;
    rows.push({ label: `▣ ${data.slots[s].name}`, depth: 0, tls, header: true, slot: s });
    for (const tl of tls) rows.push({ label: tl.kind, depth: 1, tls: [tl], header: false, slot: s });
  }
  return rows.concat(rest);
}

function push<K>(m: Map<K, Timeline[]>, k: K, tl: Timeline) {
  (m.get(k) ?? m.set(k, []).get(k)!).push(tl);
}
