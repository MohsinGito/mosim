import type { PathSpec, SkinSpec, SlotSpec, TransformSpec } from './rigspec-advanced';
import { validateAdvanced } from './rigspec-advanced';

export type XY = [number, number];

export interface RigSpec {
  name: string;
  canvas?: XY;
  /** canvas px that becomes world 0,0 (usually between the feet) */
  origin: XY;
  scale?: number;
  fps?: number;
  bones: { name: string; parent?: string; at: XY; to?: XY; setup?: XY; inherit?: string; color?: string }[];
  slots: SlotSpec[];
  swaps?: { slot: string; part: string }[];
  ik?: { name?: string; bones: string[]; target: string; bend?: '+' | '-'; mix?: number; softness?: number; stretch?: boolean }[];
  physics?: {
    name?: string; bone: string; x?: number; y?: number; rotate?: number; scaleX?: number; shearX?: number;
    inertia?: number; strength?: number; damping?: number; mass?: number; wind?: number; gravity?: number; mix?: number; limit?: number; fps?: number;
  }[];
  transform?: TransformSpec[];
  paths?: PathSpec[];
  skins?: Record<string, SkinSpec>;
  roles?: Record<string, string | string[]>;
  events?: Record<string, { int?: number; float?: number; string?: string; audio?: string }>;
}

/** Every problem in one go, so the agent fixes them together. */
export function validate(spec: RigSpec, parts: Set<string>): string[] {
  const errs: string[] = [];
  if (!spec.name) errs.push('name is missing');
  if (!Array.isArray(spec.origin) || spec.origin.length !== 2) errs.push('origin must be [x, y] canvas px');
  const bones = new Map<string, RigSpec['bones'][number]>();
  bones.set('root', { name: 'root', at: spec.origin });
  for (const b of spec.bones ?? []) {
    if (!b.name) { errs.push('a bone has no name'); continue; }
    if (b.name !== 'root' && bones.has(b.name)) errs.push(`bone ${b.name} listed twice`);
    if (!Array.isArray(b.at)) errs.push(`bone ${b.name}: "at" must be [x, y]`);
    bones.set(b.name, b);
  }
  for (const b of spec.bones ?? []) {
    if (b.name === 'root') continue;
    const parent = b.parent ?? 'root';
    if (!bones.has(parent)) errs.push(`bone ${b.name}: unknown parent ${parent}`);
    const seen = new Set<string>();
    let cur: string | undefined = b.name;
    while (cur && cur !== 'root') {
      if (seen.has(cur)) { errs.push(`bone ${b.name}: parent loop`); break; }
      seen.add(cur);
      cur = bones.get(cur)?.parent ?? 'root';
    }
  }
  const slotNames = new Set<string>();
  const used = new Set<string>();
  for (const s of spec.slots ?? []) {
    const n = s.name ?? s.part;
    if (!n) { errs.push('a slot has no part or name'); continue; }
    if (slotNames.has(n)) errs.push(`slot ${n} listed twice`);
    slotNames.add(n);
    if (s.part && !s.sequence && !parts.has(s.part)) errs.push(`slot ${n}: no parts/${s.part}.png`);
    if (!bones.has(s.bone)) errs.push(`slot ${n}: unknown bone ${s.bone}`);
    if (s.mesh && s.mesh !== true) for (const mb of s.mesh.bones ?? []) if (!bones.has(mb)) errs.push(`slot ${n}: mesh bone ${mb} unknown`);
    if (s.mesh && s.mesh !== true && typeof s.mesh.pin === 'string' && !bones.has(s.mesh.pin)) errs.push(`slot ${n}: pin bone ${s.mesh.pin} unknown`);
    if (s.part) used.add(s.part);
  }
  for (const w of spec.swaps ?? []) {
    if (!slotNames.has(w.slot)) errs.push(`swap ${w.part}: unknown slot ${w.slot}`);
    if (!parts.has(w.part)) errs.push(`swap: no parts/${w.part}.png`);
    used.add(w.part);
  }
  for (const p of parts) if (p.includes('--') && slotNames.has(p.split('--')[0])) used.add(p);
  errs.push(...validateAdvanced(spec, parts, bones, slotNames, used));
  for (const p of parts) if (!used.has(p)) errs.push(`parts/${p}.png isn't used by any slot, swap or skin`);
  for (const c of spec.ik ?? []) {
    const label = c.name ?? `ik ${c.bones?.join('>')}`;
    if (!c.bones?.length || c.bones.length > 2) { errs.push(`${label}: bones must be 1 or 2 names`); continue; }
    for (const b of [...c.bones, c.target]) if (!bones.has(b)) errs.push(`${label}: unknown bone ${b}`);
    if (c.bones.length === 2 && (bones.get(c.bones[1])?.parent ?? 'root') !== c.bones[0]) errs.push(`${label}: ${c.bones[1]} must be a child of ${c.bones[0]}`);
    let cur: string | undefined = c.target;
    while (cur && cur !== 'root') {
      if (c.bones.includes(cur)) { errs.push(`${label}: target ${c.target} can't sit under the chain it moves`); break; }
      cur = bones.get(cur)?.parent ?? 'root';
    }
  }
  for (const p of spec.physics ?? []) if (!bones.has(p.bone)) errs.push(`physics: unknown bone ${p.bone}`);
  for (const [role, v] of Object.entries(spec.roles ?? {})) {
    for (const b of Array.isArray(v) ? v : [v]) if (!bones.has(b)) errs.push(`role ${role}: unknown bone ${b}`);
  }
  return errs;
}
