import type { RigSpec, XY } from './rigspec';

export type Prop = 'rotate' | 'x' | 'y' | 'scaleX' | 'scaleY' | 'shearY';
export const PROPS: Prop[] = ['rotate', 'x', 'y', 'scaleX', 'scaleY', 'shearY'];

export interface SlotSpec {
  /** Image in parts/. A sequence slot names the frames' base (`fx` for `fx--1.png..n`). Optional for a polygon clip. */
  part?: string;
  bone: string;
  name?: string;
  blend?: string;
  hidden?: boolean;
  mesh?: true | { bones?: string[]; detail?: number; soft?: number; pin?: string | false };
  /** Flipbook: frames `<part>--1.png..n` played by one region. */
  sequence?: true | { setup?: number };
  /** Clipping mask from `part`'s outline (not drawn) or `polygon`, clipping slots up to `end`. */
  clip?: { end: string; polygon?: XY[]; inverse?: boolean; points?: number };
}

export interface TransformSpec {
  name?: string;
  /** The bone the values come from. */
  source: string;
  bones: string[];
  /** Each listed property drives the same one (4.2 style). */
  copy?: Prop[];
  /** 4.3 property links: from -> to -> { scale, offset, max }. Rotate -> x turns a wheel into a piston. */
  map?: Partial<Record<Prop, Partial<Record<Prop, { scale?: number; offset?: number; max?: number }>>>>;
  /** Added to the source's values (x, y in canvas px). */
  offset?: Partial<Record<Prop, number>>;
  mix?: number | Partial<Record<Prop, number>>;
  local?: boolean;
  additive?: boolean;
  clamp?: boolean;
}

export const POSITION_MODES = ['fixed', 'percent'];
export const SPACING_MODES = ['length', 'fixed', 'percent', 'proportional'];
export const ROTATE_MODES = ['tangent', 'chain', 'chainScale'];

export interface PathSpec {
  name: string;
  /** Bone the path's slot sits on. Default root. */
  bone?: string;
  /** Anchors in canvas px: [x, y] (smooth handles made for you) or [x, y, inX, inY, outX, outY]. */
  points: number[][];
  closed?: boolean;
  constantSpeed?: boolean;
  /** Bind the points to these bones (weighted), so moving them bends the path. */
  weights?: string[];
  /** The chain the path moves, parent first. */
  bones: string[];
  positionMode?: string;
  spacingMode?: string;
  rotateMode?: string;
  position?: number;
  spacing?: number;
  rotation?: number;
  mixRotate?: number;
  mixX?: number;
  mixY?: number;
}

export interface SkinSpec {
  /** Slot attachment (part or swap name) -> part. Parts named `<key>--<skin>` are added for you. */
  parts?: Record<string, string>;
  /** Bones and constraints active only while this skin is on. */
  bones?: string[];
  constraints?: string[];
}

/** Sequence frame parts of a slot, in order: `<part>--1`, `<part>--2`... */
export function sequenceFrames(part: string, parts: Iterable<string>): string[] {
  const re = new RegExp(`^${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}--(\\d+)$`);
  return [...parts].map((p) => [p, re.exec(p)?.[1]] as const).filter(([, n]) => n).sort((a, b) => Number(a[1]) - Number(b[1]))
    .map(([p]) => p);
}

/** Skin name -> attachment key -> part, auto (`<key>--<skin>`) and explicit. */
export function skinParts(spec: RigSpec, parts: Iterable<string>): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const [name, s] of Object.entries(spec.skins ?? {})) {
    const m = new Map<string, string>();
    for (const p of parts) if (p.endsWith(`--${name}`)) m.set(p.slice(0, -name.length - 2), p);
    for (const [key, p] of Object.entries(s.parts ?? {})) m.set(key, p);
    out.set(name, m);
  }
  return out;
}

/** The slot an attachment key belongs to: the slot drawing that part, its `--variant` base, or the slot named so. */
export function slotForKey(spec: RigSpec, key: string): SlotSpec | undefined {
  const base = key.split('--')[0];
  return spec.slots.find((s) => s.part === key) ?? spec.slots.find((s) => s.part === base)
    ?? spec.slots.find((s) => (s.name ?? s.part) === base);
}

export function validateAdvanced(
  spec: RigSpec, parts: Set<string>, bones: Map<string, unknown>, slots: Set<string>, used: Set<string>,
): string[] {
  const errs: string[] = [];
  const bone = (label: string, b: string | undefined) => { if (b !== undefined && !bones.has(b)) errs.push(`${label}: unknown bone ${b}`); };
  const parentOf = (b: string) => (spec.bones.find((x) => x.name === b)?.parent ?? 'root');
  const constraintNames = new Set<string>();
  const named = (label: string, n: string) => {
    if (constraintNames.has(n)) errs.push(`${label}: constraint name ${n} used twice`);
    constraintNames.add(n);
  };
  for (const c of spec.ik ?? []) named('ik', c.name ?? `ik_${c.bones?.[c.bones.length - 1]}`);
  for (const c of spec.physics ?? []) named('physics', c.name ?? `phys_${c.bone}`);

  for (const s of spec.slots ?? []) {
    const n = s.name ?? s.part ?? '?';
    if (s.sequence) {
      const frames = s.part ? sequenceFrames(s.part, parts) : [];
      if (!frames.length) errs.push(`slot ${n}: sequence needs parts/${s.part}--1.png, --2...`);
      if (s.mesh) errs.push(`slot ${n}: a sequence slot is a flat image (no mesh)`);
      const setup = s.sequence === true ? 0 : s.sequence.setup ?? 0;
      if (setup < 0 || (frames.length && setup >= frames.length)) errs.push(`slot ${n}: sequence setup ${setup} outside 0..${frames.length - 1}`);
      frames.forEach((f) => used.add(f));
    }
    if (s.clip) {
      if (!s.clip.end || !slots.has(s.clip.end)) errs.push(`slot ${n}: clip end ${s.clip.end} isn't a slot`);
      else if (spec.slots.findIndex((x) => (x.name ?? x.part) === s.clip!.end) <= spec.slots.indexOf(s)) errs.push(`slot ${n}: clip end ${s.clip.end} must come after it`);
      if (s.clip.polygon && s.clip.polygon.length < 3) errs.push(`slot ${n}: clip polygon needs 3+ points`);
      if (!s.clip.polygon && !s.part) errs.push(`slot ${n}: clip needs a part (mask shape) or a polygon`);
      if (s.mesh || s.sequence) errs.push(`slot ${n}: a clip slot has no mesh or sequence`);
    } else if (!s.part && ![...skinParts(spec, parts).values()].some((m) => [...m.keys()].some((k) => slotForKey(spec, k) === s))) {
      errs.push(`slot ${n}: part is missing (or give it to a skin)`);
    }
  }

  spec.transform?.forEach((c, i) => {
    const label = c.name ?? `transform ${i}`;
    named(label, c.name ?? `transform_${c.bones?.[0]}`);
    bone(label, c.source);
    if (!c.bones?.length) errs.push(`${label}: bones missing`);
    for (const b of c.bones ?? []) { bone(label, b); if (b === c.source) errs.push(`${label}: ${b} can't drive itself`); }
    const links = [...(c.copy ?? []), ...Object.keys(c.map ?? {}), ...Object.values(c.map ?? {}).flatMap((t) => Object.keys(t ?? {}))];
    if (!links.length) errs.push(`${label}: needs "copy" or "map"`);
    for (const p of [...links, ...Object.keys(c.offset ?? {}), ...(typeof c.mix === 'object' ? Object.keys(c.mix) : [])]) {
      if (!PROPS.includes(p as Prop)) errs.push(`${label}: unknown property ${p} (${PROPS.join(', ')})`);
    }
  });

  for (const p of spec.paths ?? []) {
    const label = `path ${p.name ?? '?'}`;
    if (!p.name) errs.push('a path has no name');
    else { named(label, p.name); if (slots.has(p.name)) errs.push(`${label}: name clashes with a slot`); }
    bone(label, p.bone);
    for (const b of p.weights ?? []) bone(label, b);
    if (!p.bones?.length) errs.push(`${label}: bones missing`);
    for (const b of p.bones ?? []) bone(label, b);
    p.bones?.slice(1).forEach((b, i) => { if (bones.has(b) && parentOf(b) !== p.bones[i]) errs.push(`${label}: ${b} must be a child of ${p.bones[i]}`); });
    const anchors = p.points ?? [];
    if (anchors.length < 2) errs.push(`${label}: needs 2+ points`);
    if (anchors.some((a) => a.length !== 2 && a.length !== 6)) errs.push(`${label}: each point is [x, y] or [x, y, inX, inY, outX, outY]`);
    const mode = (k: string, v: string | undefined, ok: string[]) => { if (v !== undefined && !ok.includes(v)) errs.push(`${label}: ${k} ${v} (${ok.join(', ')})`); };
    mode('positionMode', p.positionMode, POSITION_MODES);
    mode('spacingMode', p.spacingMode, SPACING_MODES);
    mode('rotateMode', p.rotateMode, ROTATE_MODES);
    if (p.weights?.some((w) => p.bones?.includes(w))) errs.push(`${label}: weights can't be bones the path moves`);
  }

  const allConstraints = constraintNames;
  for (const [skin, parts2] of skinParts(spec, parts)) {
    const s = spec.skins![skin];
    const label = `skin ${skin}`;
    if (skin === 'default') errs.push(`${label}: "default" holds the shared parts already`);
    for (const [key, part] of parts2) {
      if (!parts.has(part)) errs.push(`${label}: no parts/${part}.png`);
      if (!slotForKey(spec, key)) errs.push(`${label}: ${part} has no slot for ${key}`);
      used.add(part);
    }
    for (const b of s.bones ?? []) bone(label, b);
    for (const c of s.constraints ?? []) if (!allConstraints.has(c)) errs.push(`${label}: unknown constraint ${c}`);
  }
  return errs;
}
