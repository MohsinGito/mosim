import type { SkeletonData } from '../../engine/doc/data';

export type Roles = Record<string, string | string[]>;

export function rolesOf(data: SkeletonData): Roles {
  const k = (data.extra.skeleton as any)?.kineto;
  return (k?.roles ?? {}) as Roles;
}

/** `name`, `@role` or `@role[i]` -> bone index. */
export function boneRef(data: SkeletonData, roles: Roles, ref: string): number {
  let name = ref;
  if (ref.startsWith('@')) {
    const m = /^@([^[\]]+)(?:\[(\d+)\])?$/.exec(ref);
    const role = m ? roles[m[1]] : undefined;
    if (role === undefined) throw new Error(`Unknown role ${ref}. Roles: ${Object.keys(roles).join(', ') || '(none)'}`);
    const list = Array.isArray(role) ? role : [role];
    const i = m![2] !== undefined ? Number(m![2]) : 0;
    if (Array.isArray(role) && m![2] === undefined && role.length > 1) throw new Error(`${ref} is a chain (${role.join(', ')}); use ${ref}[i]`);
    name = list[i];
  }
  const i = data.bones.findIndex((b) => b.name === name);
  if (i < 0) throw new Error(`Unknown bone ${ref}${name !== ref ? ` (${name})` : ''}`);
  return i;
}

/** A chain: list of refs, or one `@role` naming a list. */
export function chainRef(data: SkeletonData, roles: Roles, refs: string[]): number[] {
  if (refs.length === 1 && refs[0].startsWith('@') && !refs[0].includes('[')) {
    const role = roles[refs[0].slice(1)];
    if (Array.isArray(role)) return role.map((n) => boneRef(data, roles, n));
  }
  return refs.map((r) => boneRef(data, roles, r));
}

const PAIRS: Record<string, string> = { f: 'b', b: 'f', l: 'r', r: 'l', front: 'back', back: 'front', left: 'right', right: 'left', fr: 'bk', bk: 'fr' };

/** Bone name with its side tokens swapped (thigh_f <-> thigh_b), or itself. */
export function mirrorName(name: string): string {
  return name.split(/([_-])/).map((t) => PAIRS[t] ?? t).join('');
}
