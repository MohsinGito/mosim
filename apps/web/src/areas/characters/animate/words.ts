import type { Beat, Feel, MoveKind, PoseFile, PoseRole, Spacing } from "@mosim/runtime/rig";

/** Plain words for pose roles (doc 19 "The words"; users never see "anticipation"). */
export const ROLE_WORDS: Record<PoseRole, { label: string; about: string }> = {
  ready: { label: "Start", about: "Where the move begins." },
  anticipation: { label: "Wind-up", about: "Gather before the action." },
  contact: { label: "Hit", about: "The moment it lands." },
  extreme: { label: "Peak", about: "The furthest the move goes." },
  overshoot: { label: "Overshoot", about: "Goes a little past, then comes back." },
  breakdown: { label: "In-between", about: "Shapes the path between two poses." },
  settle: { label: "Settle", about: "Comes to rest." },
  pass: { label: "Pass", about: "The legs cross mid-step." },
  down: { label: "Down", about: "The lowest point of a step." },
  up: { label: "Up", about: "The highest point of a step." },
  hold: { label: "Hold", about: "Stays still for a beat." },
};

/** The pose's role, or "breakdown" when it is missing or one we don't know (agents write files too). */
export function roleOf(p: PoseFile): PoseRole {
  return p.role && p.role in ROLE_WORDS ? p.role : "breakdown";
}

export function poseName(p: PoseFile | undefined): string {
  if (!p) return "Pose";
  return p.label ?? ROLE_WORDS[roleOf(p)].label;
}

export type PlainSpacing = Exclude<Spacing, unknown[]>;

export const SPACING_WORDS: { value: PlainSpacing; label: string; about: string }[] = [
  { value: "snap", label: "Snappy", about: "Fast out, eases into the pose" },
  { value: "smooth", label: "Smooth", about: "Eases out and in" },
  { value: "hold", label: "Hold", about: "Stays, then jumps to the next pose" },
  { value: "linear", label: "Even", about: "The same speed all the way" },
];

export const KIND_WORDS: { value: MoveKind; label: string; hint: string }[] = [
  { value: "loop", label: "Loop", hint: "Typical: idle 2.7 s, run 0.7 s" },
  { value: "action", label: "Action", hint: "Typical attack: 0.6–1.3 s" },
  { value: "reaction", label: "Reaction", hint: "Typical: hit 0.5, block 0.5, die 1.0 s" },
];

export const FEEL_WORDS: {
  key: keyof Feel;
  label: string;
  hint: string;
  neutral: number;
}[] = [
  { key: "speed", label: "Speed", hint: "Faster or slower overall", neutral: 0.5 },
  { key: "snap", label: "Snap", hint: "Quicker into hits, longer holds after", neutral: 0.5 },
  {
    key: "weight",
    label: "Weight",
    hint: "Deeper wind-up, longer settle, heavier hair and cloth",
    neutral: 0.5,
  },
  { key: "size", label: "Exaggerate", hint: "How far poses go from the stance", neutral: 0.5 },
  {
    key: "overlap",
    label: "Follow-through",
    hint: "Parts down an arm or tail arrive a little later",
    neutral: 0,
  },
];

const SIDES: Record<string, string> = {
  r: "Right",
  l: "Left",
  fr: "Front right",
  fl: "Front left",
  br: "Back right",
  bl: "Back left",
  f: "Front",
  b: "Back",
};

const BASES: Record<string, string> = {
  hip: "Hips",
  seg: "Segment",
  upperarm: "Upper arm",
  forearm: "Forearm",
};

/** "hand.r" → "Right hand", "weapon.r.tip" → "Right weapon tip", "tail.2" → "Tail 2". */
export function partName(name: string): string {
  const parts = name.split(".");
  const base = parts[0] ?? name;
  let side = "";
  const rest: string[] = [];
  for (const p of parts.slice(1)) {
    if (!side && SIDES[p]) side = SIDES[p];
    else rest.push(p);
  }
  const word = (BASES[base] ?? base.replace(/[_-]+/g, " ")).toLowerCase();
  const text = [side, word, ...rest].filter(Boolean).join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export type GroupId = "arms" | "legs" | "body" | "sway";

export const GROUPS: { id: GroupId; label: string }[] = [
  { id: "arms", label: "Arms" },
  { id: "legs", label: "Legs" },
  { id: "body", label: "Body" },
  { id: "sway", label: "Hair & cloth" },
];

/** Which timeline group a joint or handle belongs to. */
export function groupOf(name: string, swaying: (n: string) => boolean): GroupId {
  if (swaying(name)) return "sway";
  if (/^(hand|elbow|shoulder|arm|upperarm|forearm|weapon|wing|claw)/.test(name)) return "arms";
  if (/^(foot|knee|thigh|leg|shin|toe|paw)/.test(name)) return "legs";
  return "body";
}

export type EffectKind = "signal" | "moment" | "sound" | "fx" | "flash" | "camera";

export const EFFECT_WORDS: Record<EffectKind, { label: string; about: string }> = {
  signal: { label: "Hit signal", about: "Tells the game the attack lands here." },
  moment: { label: "Moment", about: "Plays a Feel moment from the project." },
  sound: { label: "Sound", about: "Plays a sound." },
  fx: { label: "Spark", about: "An effect on a body part." },
  flash: { label: "Flash", about: "The character flashes a colour." },
  camera: { label: "Screen shake", about: "Shakes the camera." },
};

export function effectKind(b: Beat): EffectKind {
  if (b.moment !== undefined) return "moment";
  if (b.signal !== undefined) return "signal";
  if (b.sound !== undefined) return "sound";
  if (b.fx !== undefined) return "fx";
  if (b.flash !== undefined) return "flash";
  return "camera";
}

export function seconds(frames: number, fps: number, digits = 2): string {
  return `${(frames / fps).toFixed(digits)} s`;
}

/** A move or outfit name as a title ("sword-slash" → "Sword slash"). */
export function title(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1).replace(/[-_]+/g, " ");
}
