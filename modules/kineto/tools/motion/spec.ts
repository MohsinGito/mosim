export type Channel = 'rotate' | 'x' | 'y' | 'sx' | 'sy' | 'shx' | 'shy';
export const CHANNELS: Channel[] = ['rotate', 'x', 'y', 'sx', 'sy', 'shx', 'shy'];

export type Ease = 'auto' | 'linear' | 'stepped' | 'hold' | 'in' | 'out' | 'inOut' | 'snap' | 'overshoot' | 'backIn' | number[];

/** A value, or [value, ease] to override how this one channel arrives. */
export type PoseValue = number | [number, Ease];

/** Moves in screen directions (x right, y up), turned into the bone's own x/y at compile time. */
export type ScreenChannel = 'wx' | 'wy';

/** bone (or @role) -> channel values, relative to the setup pose (sx/sy are factors). `$swap` holds slot -> part. */
export type Pose = Record<string, Partial<Record<Channel | ScreenChannel, PoseValue>>>;
export type Swaps = Record<string, string | null>;
export const swapsOf = (p: Pose) => (p as unknown as { $swap?: Swaps }).$swap;

export interface KeySpec {
  frame: number;
  /** A pose from this file or the character's poses.json. A list merges, later wins. */
  pose: string | string[];
  /** How the motion arrives at this key. Default 'auto': flows through, eases only at extremes. */
  ease?: Ease;
  /** Swap left/right (front/back) values: the other foot's contact, etc. */
  mirror?: boolean;
  /** 0..1 blend toward the pose from the previous key's values (breakdowns). */
  amount?: number;
  /** Only these bones (or @roles) take part in this key. */
  only?: string[];
}

export type Layer =
  | { type: 'overlap'; chain: string[]; delay?: number; gain?: number; channels?: Channel[] }
  | { type: 'wave'; chain: string[]; channel?: Channel; amp: number; period: number; phase?: number; lag?: number; gain?: number; from?: number; to?: number }
  | { type: 'squash'; bone: string; at: { frame: number; amount: number; width?: number }[] }
  | { type: 'settle'; bone: string; channel?: Channel; frame: number; amp: number; freq?: number; decay?: number }
  | { type: 'shake'; bone: string; from: number; to: number; amp: number; channels?: Channel[]; seed?: number }
  | { type: 'drift'; bones: string[]; from?: number; to?: number; amp?: number; seed?: number }
  | { type: 'swap'; slot: string; keys: { frame: number; part: string | null }[] }
  | { type: 'color'; slot: string; keys: { frame: number; color: string; ease?: Ease }[] }
  | { type: 'event'; frame: number; name: string; int?: number; float?: number; string?: string }
  | { type: 'ik'; name: string; keys: { frame: number; mix: number; bend?: '+' | '-' }[] }
  | { type: 'physics'; name?: string; keys: { frame: number; reset?: boolean; mix?: number; inertia?: number; strength?: number; damping?: number; wind?: number; gravity?: number }[] }
  | { type: 'sequence'; slot: string; attachment?: string; skin?: string; keys: { frame: number; mode?: string; index?: number; delay?: number }[] }
  | { type: 'path'; name: string; keys: ({ frame: number; ease?: 'linear' | 'stepped' } & Partial<Record<'position' | 'spacing' | 'mixRotate' | 'mixX' | 'mixY', number>>)[] }
  | { type: 'transform'; name: string; keys: ({ frame: number; ease?: 'linear' | 'stepped' } & Partial<Record<'mix' | TransformMix, number>>)[] };

type TransformMix = 'mixRotate' | 'mixX' | 'mixY' | 'mixScaleX' | 'mixScaleY' | 'mixShearY';

export interface MotionSpec {
  name: string;
  fps?: number;
  frames: number;
  loop?: boolean;
  poses?: Record<string, Pose>;
  keys: KeySpec[];
  layers?: Layer[];
  notes?: string;
}

export function checkSpec(s: MotionSpec, library: Record<string, Pose> = {}): string[] {
  const err: string[] = [];
  if (!s.name) err.push('name missing');
  if (!(s.frames > 0)) err.push('frames must be > 0');
  if (!s.keys?.length) err.push('keys missing');
  for (const k of s.keys ?? []) {
    for (const n of [k.pose].flat()) if (!s.poses?.[n] && !library[n]) err.push(`key at frame ${k.frame}: unknown pose "${n}"`);
    if (k.frame < 0 || k.frame > s.frames) err.push(`key frame ${k.frame} outside 0..${s.frames}`);
  }
  if (s.loop && s.keys?.length && Math.min(...s.keys.map((k) => k.frame)) !== 0) err.push('loops need a key at frame 0');
  return err;
}
