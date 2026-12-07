import type { ClipLook } from "@/generated/ClipLook";
import type { ClipSource } from "@/generated/ClipSource";
import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { EditOp } from "@/generated/EditOp";
import type { EditSettings } from "@/generated/EditSettings";
import type { EditTrack } from "@/generated/EditTrack";
import type { Keyframe } from "@/generated/Keyframe";
import { fits } from "../engine/drag";
import { allClips, apply, clipEnd, clipLen, fillClip, type TransitionKind } from "../engine/ops";

/*
 * The simple editor's actions as ops (plan `studio-video`, Phase 4), kept pure so they're tested
 * without a screen: where an added clip goes, speed, copy and paste, freeze, transitions, looks,
 * text styles and animations, shapes, and fitting music to the video.
 */

export type TrackKind = EditTrack["kind"];

/** How long a picture or text lasts when it's added (µs). */
export const STILL = 5_000_000;
export const TEXT_LEN = 3_000_000;
export const FREEZE_LEN = 2_000_000;

/** Ids `c1`, `c2`… not used by any clip yet. */
export function freshIds(doc: EditDoc, n: number, prefix = "c"): string[] {
  const used = new Set(allClips(doc).map((c) => c.id));
  const out: string[] = [];
  for (let k = 1; out.length < n; k++) if (!used.has(`${prefix}${k}`)) out.push(`${prefix}${k}`);
  return out;
}

/** A track id (`v2`, `t2`, `a3`) not used yet. */
export function freshTrackId(doc: EditDoc, kind: TrackKind): string {
  const p = kind === "video" ? "v" : kind === "text" ? "t" : "a";
  const used = new Set(doc.tracks.map((t) => t.id));
  let n = 1;
  while (used.has(`${p}${n}`)) n++;
  return `${p}${n}`;
}

/** "Video", "Video 2", "Text", "Sound 2": a track's name for people. */
export function trackName(doc: EditDoc, i: number): string {
  const t = doc.tracks[i];
  if (!t) return "";
  const same = doc.tracks.filter((x) => x.kind === t.kind);
  const n = same.indexOf(t) + 1;
  const base = t.kind === "video" ? "Video" : t.kind === "text" ? "Text" : "Sound";
  return same.length > 1 && n > 1 ? `${base} ${n}` : base;
}

/**
 * Timeline rows top to bottom: picture tracks with the top layer first (they draw bottom first),
 * then sound tracks.
 */
export function displayOrder(doc: EditDoc): number[] {
  const pics: number[] = [];
  const sound: number[] = [];
  doc.tracks.forEach((t, i) => {
    (t.kind === "audio" ? sound : pics).push(i);
  });
  return [...pics.reverse(), ...sound];
}

/**
 * A new track of `kind`: a video track over the other videos (texts stay on top), a text track
 * over everything, a sound track last.
 */
export function addTrackOp(doc: EditDoc, kind: TrackKind): EditOp {
  const id = freshTrackId(doc, kind);
  let index = doc.tracks.length;
  if (kind === "video") {
    const last = doc.tracks.map((t) => t.kind).lastIndexOf("video");
    index = last >= 0 ? last + 1 : 0;
  } else if (kind === "text") {
    const firstSound = doc.tracks.findIndex((t) => t.kind === "audio");
    if (firstSound >= 0) index = firstSound;
  }
  return {
    op: "addTrack",
    track: { id, kind, muted: false, hidden: false, clips: [] },
    index,
  };
}

/** The clip a time falls inside on a track. */
function under(track: EditTrack, t: number): EditClip | undefined {
  return track.clips.find((c) => c.start <= t && clipEnd(c) > t);
}

/**
 * The ops that add `clip` (its `start` is ignored) at time `at`: on the first track of its kind
 * with room there, else pushed in on the first one (later clips move along to make room; when
 * `at` is inside a clip it goes in after that clip). `overlay` keeps pictures off the bottom
 * video track (stickers), making a track when none has room.
 */
export function placeOps(
  doc: EditDoc,
  kind: TrackKind,
  clip: EditClip,
  at: number,
  opts: { overlay?: boolean; track?: string } = {},
): EditOp[] {
  const len = clipLen(clip);
  const start = Math.max(0, Math.round(at));
  let tracks = doc.tracks.filter((t) => t.kind === kind);
  if (opts.track) {
    const want = tracks.find((t) => t.id === opts.track);
    if (want) tracks = [want, ...tracks.filter((t) => t !== want)];
  }
  if (opts.overlay && kind === "video") tracks = tracks.slice(1);
  for (const t of tracks) {
    if (fits(t, start, len, clip.id)) {
      return [{ op: "insert", track: t.id, clip: { ...clip, start } }];
    }
  }
  if (!tracks.length || opts.overlay) {
    const add = addTrackOp(doc, kind);
    const id = add.op === "addTrack" ? add.track.id : "";
    return [add, { op: "insert", track: id, clip: { ...clip, start } }];
  }
  const main = tracks[0] as EditTrack;
  const inside = under(main, start);
  const s = inside ? clipEnd(inside) : start;
  return [{ op: "insert", track: main.id, clip: { ...clip, start: s }, ripple: true }];
}

/** A clip for a Studio file, a text or a color, with defaults filled. */
export function newClip(id: string, source: ClipSource, length: number): EditClip {
  return fillClip({ id, source, start: 0, in: 0, out: length });
}

/** The track a clip is on (index) and the clip. */
export function find(doc: EditDoc, id: string): { track: number; clip: EditClip } | undefined {
  for (let i = 0; i < doc.tracks.length; i++) {
    const clip = doc.tracks[i]?.clips.find((c) => c.id === id);
    if (clip) return { track: i, clip };
  }
  return undefined;
}

const scaleKeys = (keys: Keyframe[], k: number) =>
  keys.map((x) => ({ ...x, t: Math.round(x.t * k) }));

/**
 * A new speed for a clip: it keeps its start, its keys, fades and transition stretch with it,
 * and the clips after it on its track move to close or open the difference.
 */
export function speedOps(doc: EditDoc, id: string, speed: number): EditOp[] {
  const hit = find(doc, id);
  if (!hit || speed === hit.clip.speed) return [];
  const c = hit.clip;
  const track = doc.tracks[hit.track] as EditTrack;
  const oldLen = clipLen(c);
  const newLen = Math.round((c.out - c.in) / speed);
  const k = c.speed / speed;
  const ops: EditOp[] = [{ op: "set", clip: id, path: "speed", value: speed }];
  for (const [prop, keys] of Object.entries(c.keyframes)) {
    if (!keys?.length) continue;
    for (const key of keys) ops.push({ op: "removeKeyframe", clip: id, prop, t: key.t });
    for (const key of scaleKeys(keys, k)) ops.push({ op: "setKeyframe", clip: id, prop, key });
  }
  const fadeIn = Math.min(Math.round(c.fadeIn * k), newLen);
  const fadeOut = Math.min(Math.round(c.fadeOut * k), newLen - fadeIn);
  if (fadeIn !== c.fadeIn) ops.push({ op: "set", clip: id, path: "fadeIn", value: fadeIn });
  if (fadeOut !== c.fadeOut) ops.push({ op: "set", clip: id, path: "fadeOut", value: fadeOut });
  if (c.transition) {
    const duration = Math.max(1, Math.min(newLen, Math.round(c.transition.duration * k)));
    if (duration !== c.transition.duration) {
      ops.push({
        op: "set",
        clip: id,
        path: "transition",
        value: { ...c.transition, duration },
      });
    }
  }
  const delta = newLen - oldLen;
  if (delta) {
    const end = clipEnd(c);
    for (const x of track.clips) {
      if (x.id !== id && x.start >= end) {
        ops.push({ op: "move", clip: x.id, start: Math.max(0, x.start + delta) });
      }
    }
  }
  return ops;
}

/** A copy of a clip right after it (later clips on its track move along). */
export function duplicateOps(doc: EditDoc, id: string): EditOp[] {
  const hit = find(doc, id);
  if (!hit) return [];
  const track = doc.tracks[hit.track] as EditTrack;
  const [newId] = freshIds(doc, 1) as [string];
  const copy = {
    ...structuredClone(hit.clip),
    id: newId,
    start: clipEnd(hit.clip),
    transition: null,
  };
  return [{ op: "insert", track: track.id, clip: copy, ripple: true }];
}

/** Clips copied with ⌘C: their tracks and where they sat. */
export interface Copied {
  clips: { clip: EditClip; track: string; kind: TrackKind }[];
}

export function copyClips(doc: EditDoc, ids: ReadonlySet<string>): Copied {
  const clips: Copied["clips"] = [];
  for (const t of doc.tracks) {
    for (const c of t.clips) {
      if (ids.has(c.id)) clips.push({ clip: structuredClone(c), track: t.id, kind: t.kind });
    }
  }
  return { clips };
}

/** Pastes copied clips at `at`, keeping their spacing, each on its old track when there's room. */
export function pasteOps(
  doc: EditDoc,
  copied: Copied,
  at: number,
): { ops: EditOp[]; ids: string[] } {
  if (!copied.clips.length) return { ops: [], ids: [] };
  const first = Math.min(...copied.clips.map((c) => c.clip.start));
  const ids = freshIds(doc, copied.clips.length);
  const ops: EditOp[] = [];
  let work = doc;
  copied.clips.forEach((c, n) => {
    const clip = { ...c.clip, id: ids[n] as string, transition: null };
    const more = placeOps(work, c.kind, clip, at + (c.clip.start - first), { track: c.track });
    ops.push(...more);
    work = applyLocal(work, more);
  });
  return { ops, ids };
}

/** Applies inserts and new tracks to a copy (enough for placing several clips in a row). */
function applyLocal(doc: EditDoc, ops: EditOp[]): EditDoc {
  const out = structuredClone(doc);
  for (const op of ops) {
    if (op.op === "addTrack") {
      out.tracks.splice(op.index ?? out.tracks.length, 0, {
        ...op.track,
        muted: op.track.muted ?? false,
        hidden: op.track.hidden ?? false,
        clips: [],
      });
    } else if (op.op === "insert") {
      const t = out.tracks.find((x) => x.id === op.track);
      if (!t) continue;
      if (op.ripple) {
        const len = clipLen(op.clip);
        for (const c of t.clips) if (c.start >= op.clip.start) c.start += len;
      }
      t.clips.push(fillClip(op.clip));
      t.clips.sort((a, b) => a.start - b.start);
    }
  }
  return out;
}

/**
 * Freeze: the picture at `at` held for `length`, put in at that point of the clip (cut there
 * first); later clips on its track move along. `picture` is the saved still's path.
 */
export function freezeOps(
  doc: EditDoc,
  id: string,
  at: number,
  picture: string,
  length = FREEZE_LEN,
): EditOp[] {
  const hit = find(doc, id);
  if (!hit) return [];
  const c = hit.clip;
  const track = doc.tracks[hit.track] as EditTrack;
  const t = Math.max(c.start, Math.min(Math.round(at), clipEnd(c)));
  const ids = freshIds(doc, 2);
  const ops: EditOp[] = [];
  if (t > c.start && t < clipEnd(c))
    ops.push({ op: "split", clip: id, at: t, newId: ids[1] as string });
  const still = fillClip({
    id: ids[0] as string,
    source: { kind: "media", path: picture, duration: null },
    start: t,
    in: 0,
    out: length,
    transform: structuredClone(c.transform),
    look: { ...c.look },
    effects: structuredClone(c.effects),
  });
  ops.push({ op: "insert", track: track.id, clip: still, ripple: true });
  return ops;
}

/** A cut between two touching clips on a picture track (where a transition can go). */
export interface Cut {
  track: number;
  /** The clip that starts at the cut (it holds the transition). */
  clip: string;
  t: number;
  kind: TransitionKind | null;
}

export function cuts(doc: EditDoc): Cut[] {
  const out: Cut[] = [];
  doc.tracks.forEach((t, i) => {
    if (t.kind !== "video") return;
    for (let k = 1; k < t.clips.length; k++) {
      const a = t.clips[k - 1] as EditClip;
      const b = t.clips[k] as EditClip;
      if (clipEnd(a) === b.start) {
        out.push({
          track: i,
          clip: b.id,
          t: b.start,
          kind: (b.transition?.kind as TransitionKind | undefined) ?? null,
        });
      }
    }
  });
  return out;
}

/** The cut nearest `t` (on `track` when given). */
export function nearestCut(doc: EditDoc, t: number, track?: number): Cut | undefined {
  let best: Cut | undefined;
  for (const c of cuts(doc)) {
    if (track !== undefined && c.track !== track) continue;
    if (!best || Math.abs(c.t - t) < Math.abs(best.t - t)) best = c;
  }
  return best;
}

/** The op that sets (or, with `null`, removes) a transition, fitted to the clip. */
export function transitionOp(
  doc: EditDoc,
  clip: string,
  kind: TransitionKind | null,
  duration = 500_000,
): EditOp[] {
  const hit = find(doc, clip);
  if (!hit) return [];
  const value = kind
    ? { kind, duration: Math.max(1, Math.min(duration, clipLen(hit.clip))) }
    : null;
  return [{ op: "set", clip, path: "transition", value }];
}

// ---- Looks ------------------------------------------------------------------------------------

export interface LookPreset {
  id: string;
  name: string;
  look: ClipLook;
}

export const LOOKS: LookPreset[] = [
  { id: "none", name: "None", look: { brightness: 0, contrast: 0, saturation: 0, warmth: 0 } },
  {
    id: "punchy",
    name: "Punchy",
    look: { brightness: 0.02, contrast: 0.25, saturation: 0.35, warmth: 0 },
  },
  {
    id: "night",
    name: "Night",
    look: { brightness: -0.12, contrast: 0.15, saturation: -0.2, warmth: -0.7 },
  },
  {
    id: "warm",
    name: "Warm",
    look: { brightness: 0.03, contrast: 0.05, saturation: 0.1, warmth: 0.7 },
  },
  {
    id: "cool",
    name: "Cool",
    look: { brightness: 0, contrast: 0.08, saturation: 0, warmth: -0.5 },
  },
  {
    id: "faded",
    name: "Faded",
    look: { brightness: 0.08, contrast: -0.3, saturation: -0.3, warmth: 0.15 },
  },
  {
    id: "vivid",
    name: "Vivid",
    look: { brightness: 0.04, contrast: 0.12, saturation: 0.7, warmth: 0.05 },
  },
  {
    id: "mono",
    name: "Black & white",
    look: { brightness: 0, contrast: 0.2, saturation: -1, warmth: 0 },
  },
];

const LOOK_KEYS = ["brightness", "contrast", "saturation", "warmth"] as const;

/** A look preset at a strength (0..1), as the clip's look values. */
export function lookAt(p: LookPreset, strength: number): ClipLook {
  const out = { ...p.look };
  for (const k of LOOK_KEYS) out[k] = Math.round(p.look[k] * strength * 1000) / 1000;
  return out;
}

/** Which preset (and how strong) a clip's look is, if it is one. */
export function lookPreset(look: ClipLook): { preset: LookPreset; strength: number } | undefined {
  if (LOOK_KEYS.every((k) => look[k] === 0)) return { preset: LOOKS[0] as LookPreset, strength: 1 };
  for (const p of LOOKS.slice(1)) {
    const lead = LOOK_KEYS.reduce((a, k) => (Math.abs(p.look[k]) > Math.abs(p.look[a]) ? k : a));
    const s = look[lead] / p.look[lead];
    if (!(s > 0 && s <= 1.0001)) continue;
    if (LOOK_KEYS.every((k) => Math.abs(look[k] - p.look[k] * s) < 0.002)) {
      return { preset: p, strength: Math.min(1, s) };
    }
  }
  return undefined;
}

/** A CSS filter that roughly previews a look on a picture tile. */
export function lookFilter(l: ClipLook): string {
  const hue = l.warmth
    ? ` sepia(${Math.max(0, l.warmth) * 0.4}) hue-rotate(${-l.warmth * 12}deg)`
    : "";
  return `brightness(${1 + l.brightness}) contrast(${1 + l.contrast}) saturate(${1 + l.saturation})${hue}`;
}

/** Ops that set a clip's look to `look` (only what changes). */
export function lookOps(clip: EditClip, look: ClipLook): EditOp[] {
  return LOOK_KEYS.filter((k) => clip.look[k] !== look[k]).map((k) => ({
    op: "set",
    clip: clip.id,
    path: `look.${k}`,
    value: look[k],
  }));
}

// ---- Text -------------------------------------------------------------------------------------

export interface TextStyle {
  id: string;
  name: string;
  /** Share of the edit's height. */
  size: number;
  bold: boolean;
  color: string;
  /** Where it sits: share of the edit's height from the center (down is +). */
  y: number;
  text: string;
}

export const TEXT_STYLES: TextStyle[] = [
  { id: "title", name: "Title", size: 0.12, bold: true, color: "#ffffff", y: 0, text: "Big title" },
  {
    id: "subtitle",
    name: "Subtitle",
    size: 0.06,
    bold: false,
    color: "#ffffff",
    y: 0.12,
    text: "A line under it",
  },
  {
    id: "caption",
    name: "Caption",
    size: 0.045,
    bold: false,
    color: "#ffffff",
    y: 0.38,
    text: "Something said",
  },
  {
    id: "lower",
    name: "Name tag",
    size: 0.05,
    bold: true,
    color: "#ffd166",
    y: 0.3,
    text: "Player one",
  },
  { id: "punch", name: "Punch", size: 0.16, bold: true, color: "#ff5c7a", y: -0.05, text: "WOW!" },
];

/** A text clip in a style, sized for the edit. */
export function textClip(
  id: string,
  style: TextStyle,
  settings: EditSettings,
  font: string,
): EditClip {
  return fillClip({
    id,
    source: {
      kind: "text",
      text: style.text,
      font,
      size: Math.max(1, Math.round(style.size * settings.height)),
      color: style.color,
      align: "center",
      bold: style.bold,
    },
    start: 0,
    in: 0,
    out: TEXT_LEN,
    transform: { y: Math.round(style.y * settings.height) },
  });
}

/** The ops that change a text clip's look to a style (keeps its words). */
export function textStyleOps(clip: EditClip, style: TextStyle, settings: EditSettings): EditOp[] {
  if (clip.source.kind !== "text") return [];
  const id = clip.id;
  return [
    {
      op: "set",
      clip: id,
      path: "source.size",
      value: Math.max(1, Math.round(style.size * settings.height)),
    },
    { op: "set", clip: id, path: "source.bold", value: style.bold },
    { op: "set", clip: id, path: "source.color", value: style.color },
    { op: "set", clip: id, path: "transform.y", value: Math.round(style.y * settings.height) },
  ];
}

export type AnimKind = "none" | "fade" | "rise" | "pop" | "slide";
export const ANIMS: { id: AnimKind; name: string }[] = [
  { id: "none", name: "None" },
  { id: "fade", name: "Fade" },
  { id: "rise", name: "Rise" },
  { id: "pop", name: "Pop" },
  { id: "slide", name: "Slide" },
];
/** How long an enter animation takes (µs). */
export const ANIM_LEN = 400_000;

/** The keys an enter animation uses, from the clip's own values. */
function animKeys(clip: EditClip, kind: AnimKind, height: number): Record<string, Keyframe[]> {
  const tr = clip.transform;
  const pair = (from: number, to: number, ease: Keyframe["ease"] = "out"): Keyframe[] => [
    { t: 0, value: from, ease },
    { t: ANIM_LEN, value: to, ease: "linear" },
  ];
  switch (kind) {
    case "fade":
      return { "transform.opacity": pair(0, tr.opacity, "linear") };
    case "rise":
      return {
        "transform.opacity": pair(0, tr.opacity, "linear"),
        "transform.y": pair(tr.y + Math.round(height * 0.06), tr.y),
      };
    case "pop":
      return {
        "transform.opacity": pair(0, tr.opacity, "linear"),
        "transform.scale": pair(tr.scale * 0.6, tr.scale),
      };
    case "slide":
      return {
        "transform.opacity": pair(0, tr.opacity, "linear"),
        "transform.x": pair(tr.x - Math.round(height * 0.3), tr.x),
      };
    default:
      return {};
  }
}

const ANIM_PROPS = ["transform.opacity", "transform.y", "transform.scale", "transform.x"];

/** Which enter animation a clip has (by its keys). */
export function animOf(clip: EditClip): AnimKind {
  const k = clip.keyframes;
  const two = (p: string) => {
    const keys = k[p];
    return keys?.length === 2 && keys[0]?.t === 0 && keys[1]?.t === ANIM_LEN;
  };
  if (!two("transform.opacity")) return "none";
  if (two("transform.y")) return "rise";
  if (two("transform.scale")) return "pop";
  if (two("transform.x")) return "slide";
  return "fade";
}

/** Ops that give a clip an enter animation (replacing the one it had). */
export function animOps(clip: EditClip, kind: AnimKind, height: number): EditOp[] {
  const ops: EditOp[] = [];
  const had = animOf(clip);
  if (had !== "none") {
    for (const p of ANIM_PROPS) {
      for (const key of clip.keyframes[p] ?? []) {
        ops.push({ op: "removeKeyframe", clip: clip.id, prop: p, t: key.t });
      }
    }
  }
  const len = clipLen(clip);
  if (kind === "none" || len <= ANIM_LEN) return ops;
  for (const [prop, keys] of Object.entries(animKeys(clip, kind, height))) {
    for (const key of keys) ops.push({ op: "setKeyframe", clip: clip.id, prop, key });
  }
  return ops;
}

/**
 * Sets a frame property on a clip; an enter animation follows (its keys are rebuilt from the new
 * value), so moving an animated text still works.
 */
export function setFrameOps(
  clip: EditClip,
  path: string,
  value: unknown,
  height: number,
): EditOp[] {
  const kind = animOf(clip);
  const set: EditOp = { op: "set", clip: clip.id, path, value };
  if (kind === "none" || !ANIM_PROPS.includes(path)) return [set];
  const next = structuredClone(clip);
  const key = path.split(".")[1] as "x" | "y" | "scale" | "opacity";
  next.transform[key] = value as number;
  return [
    set,
    ...animOps(clip, "none", height),
    ...animOps(next, kind, height).filter((o) => o.op === "setKeyframe"),
  ];
}

// ---- Shapes and music -------------------------------------------------------------------------

export const SHAPES = [
  { id: "16:9", w: 16, h: 9, hint: "Wide: YouTube, Steam, stores" },
  { id: "9:16", w: 9, h: 16, hint: "Tall: TikTok, Reels, Shorts" },
  { id: "1:1", w: 1, h: 1, hint: "Square" },
  { id: "4:5", w: 4, h: 5, hint: "Feed posts" },
] as const;
export type ShapeId = (typeof SHAPES)[number]["id"];

export const QUALITIES = [720, 1080, 1440, 2160] as const;

const even = (n: number) => Math.max(16, Math.round(n / 2) * 2);

/** The edit's shape, when it's one of the four. */
export function shapeOfSettings(s: EditSettings): ShapeId | undefined {
  const r = s.width / s.height;
  return SHAPES.find((x) => Math.abs(r - x.w / x.h) / (x.w / x.h) < 0.02)?.id;
}

/** Settings for a shape at a quality (its short side, `1080` = 1080p). */
export function shapeSettings(s: EditSettings, shape: ShapeId, short: number): EditSettings {
  const sh = SHAPES.find((x) => x.id === shape) ?? SHAPES[0];
  const wide = sh.w >= sh.h;
  const width = wide ? even((short * sh.w) / sh.h) : even(short);
  const height = wide ? even(short) : even((short * sh.h) / sh.w);
  return { ...s, width, height };
}

/** Where the picture ends: the last video or text clip. */
export function pictureEnd(doc: EditDoc): number {
  let end = 0;
  for (const t of doc.tracks) {
    if (t.kind === "audio") continue;
    for (const c of t.clips) end = Math.max(end, clipEnd(c));
  }
  return end;
}

/** Music cut to end with the video, fading out over its last two seconds. */
export function fitMusicOps(doc: EditDoc, id: string): EditOp[] {
  const hit = find(doc, id);
  const end = pictureEnd(doc);
  if (!hit || end <= hit.clip.start) return [];
  const c = hit.clip;
  const ops: EditOp[] = [];
  let len = clipLen(c);
  if (clipEnd(c) > end) {
    ops.push({ op: "trim", clip: id, edge: "tail", to: end });
    len = end - c.start;
  }
  const fadeOut = Math.min(2_000_000, Math.floor(len / 2));
  if (c.fadeIn + fadeOut > len) ops.push({ op: "set", clip: id, path: "fadeIn", value: 0 });
  if (fadeOut !== c.fadeOut) ops.push({ op: "set", clip: id, path: "fadeOut", value: fadeOut });
  if (c.transition && c.transition.duration > len) {
    ops.push({ op: "set", clip: id, path: "transition", value: null });
  }
  return ops;
}

/** How long an adjustment layer lasts when it's added. */
export const ADJUST_LEN = 5_000_000;

/**
 * An adjustment layer at `at` (plan `studio-video`, Phase 6 item 7): on the top video track
 * when it has room there (not the main one), else on a new video track over the others. Its
 * look and effects change everything under it.
 */
export function adjustOps(doc: EditDoc, id: string, at: number): EditOp[] {
  const clip = newClip(id, { kind: "adjust" }, ADJUST_LEN);
  const start = Math.max(0, Math.round(at));
  const videos = doc.tracks.filter((t) => t.kind === "video");
  const top = videos[videos.length - 1];
  if (top && videos.length > 1 && fits(top, start, ADJUST_LEN, id)) {
    return [{ op: "insert", track: top.id, clip: { ...clip, start } }];
  }
  const add = addTrackOp(doc, "video");
  const track = add.op === "addTrack" ? add.track.id : "";
  return [add, { op: "insert", track, clip: { ...clip, start } }];
}

/** Whether these clips can become one compound clip (two or more, none a compound). */
export function canGroup(doc: EditDoc, ids: readonly string[]): boolean {
  const hits = ids.map((id) => find(doc, id));
  return hits.length >= 2 && hits.every((h) => !!h && h.clip.source.kind !== "compound");
}

/**
 * Groups clips into one compound clip `id` (plan `studio-video`, Phase 6 item 7): they keep
 * their tracks and times inside it, and it goes where they were, on the lowest video track among
 * them (a new video track when that one has no room).
 */
export function groupOps(doc: EditDoc, ids: readonly string[], id: string): EditOp[] {
  if (!canGroup(doc, ids)) return [];
  const picked = new Set(ids);
  const hits = ids.map((x) => find(doc, x) as { track: number; clip: EditClip });
  const start = Math.min(...hits.map((h) => h.clip.start));
  const end = Math.max(...hits.map((h) => clipEnd(h.clip)));
  const tracks: EditTrack[] = doc.tracks
    .filter((t) => t.clips.some((c) => picked.has(c.id)))
    .map((t) => ({
      id: t.id,
      kind: t.kind,
      muted: false,
      hidden: false,
      clips: t.clips.filter((c) => picked.has(c.id)).map((c) => ({ ...c, start: c.start - start })),
    }));
  const clip = fillClip({
    id,
    source: { kind: "compound", tracks, duration: end - start },
    start,
    in: 0,
    out: end - start,
  });
  const ops: EditOp[] = [{ op: "delete", clips: [...ids] }];
  const after = structuredClone(doc);
  for (const t of after.tracks) t.clips = t.clips.filter((c) => !picked.has(c.id));
  const lowest = Math.min(
    ...hits.map((h) => (doc.tracks[h.track]?.kind === "video" ? h.track : Infinity)),
  );
  const target = Number.isFinite(lowest)
    ? after.tracks[lowest]
    : after.tracks.find((t) => t.kind === "video");
  if (target && fits(target, start, end - start, id)) {
    ops.push({ op: "insert", track: target.id, clip });
  } else {
    const add = addTrackOp(after, "video");
    ops.push(add, { op: "insert", track: add.op === "addTrack" ? add.track.id : "", clip });
  }
  return ops;
}

/**
 * Puts a compound clip's clips back on the timeline (cut to the part it showed), each track's on
 * a track of its kind with room (the compound's own first), else on a new one. The compound's
 * own frame, look and effects go with it.
 */
export function ungroupOps(doc: EditDoc, id: string): EditOp[] {
  const hit = find(doc, id);
  const c = hit?.clip;
  if (!hit || c?.source.kind !== "compound") return [];
  const shift = c.start - c.in;
  const ops: EditOp[] = [{ op: "delete", clips: [id] }];
  let cur = structuredClone(doc);
  cur.tracks[hit.track]?.clips.splice(
    cur.tracks[hit.track]?.clips.findIndex((x) => x.id === id) ?? -1,
    1,
  );
  for (const inner of c.source.tracks) {
    // Each clip cut to the compound's in and out, then moved onto the outer timeline.
    const kept: EditClip[] = [];
    for (const x of inner.clips) {
      if (clipEnd(x) <= c.in || x.start >= c.out) continue;
      const tmp: EditDoc = { ...doc, tracks: [{ ...inner, clips: [structuredClone(x)] }] };
      if (x.start < c.in) apply(tmp, { op: "trim", clip: x.id, edge: "head", to: c.in });
      const y = tmp.tracks[0]?.clips[0] as EditClip;
      if (clipEnd(y) > c.out) apply(tmp, { op: "trim", clip: x.id, edge: "tail", to: c.out });
      const z = tmp.tracks[0]?.clips[0] as EditClip;
      kept.push({ ...z, start: z.start + shift });
    }
    if (!kept.length) continue;
    const home = cur.tracks[hit.track];
    const candidates = [
      ...(home && home.kind === inner.kind ? [home] : []),
      ...cur.tracks.filter((t) => t.kind === inner.kind && t !== home),
    ];
    const room = candidates.find((t) => kept.every((k) => fits(t, k.start, clipLen(k), k.id)));
    const more: EditOp[] = [];
    let track = room?.id;
    if (!track) {
      const add = addTrackOp(cur, inner.kind);
      more.push(add);
      track = add.op === "addTrack" ? add.track.id : "";
    }
    for (const k of kept) more.push({ op: "insert", track, clip: k });
    ops.push(...more);
    cur = applyLocal(cur, more);
  }
  return ops;
}

/** Picture-in-picture: a corner (or the middle) at a third of the frame, or the whole frame. */
export const PIPS = [
  { id: "full", name: "Full", x: 0, y: 0, scale: 1 },
  { id: "tl", name: "Top left", x: -1, y: -1, scale: 1 / 3 },
  { id: "tr", name: "Top right", x: 1, y: -1, scale: 1 / 3 },
  { id: "bl", name: "Bottom left", x: -1, y: 1, scale: 1 / 3 },
  { id: "br", name: "Bottom right", x: 1, y: 1, scale: 1 / 3 },
  { id: "half", name: "Middle", x: 0, y: 0, scale: 1 / 2 },
] as const;

/** Margin from the frame's edge for a corner picture, as a share of the frame's short side. */
const PIP_MARGIN = 0.04;

/**
 * Where a picture-in-picture preset puts a clip (`w`/`h` = its size as fitted at scale 1, in
 * edit pixels): position and scale, with the crop and turn left as they are.
 */
export function pipFrame(
  pip: (typeof PIPS)[number],
  settings: EditSettings,
  w: number,
  h: number,
): { x: number; y: number; scale: number } {
  const m = Math.min(settings.width, settings.height) * PIP_MARGIN;
  const dw = w * pip.scale;
  const dh = h * pip.scale;
  const x = pip.x === 0 ? 0 : pip.x * (settings.width / 2 - dw / 2 - m);
  const y = pip.y === 0 ? 0 : pip.y * (settings.height / 2 - dh / 2 - m);
  return { x: Math.round(x), y: Math.round(y), scale: pip.scale };
}

/** The ops for a picture-in-picture preset (frame keys for position and size go). */
export function pipOps(clip: EditClip, frame: { x: number; y: number; scale: number }): EditOp[] {
  const ops: EditOp[] = [];
  for (const prop of ["transform.x", "transform.y", "transform.scale"]) {
    for (const k of clip.keyframes[prop] ?? []) {
      ops.push({ op: "removeKeyframe", clip: clip.id, prop, t: k.t });
    }
  }
  ops.push(
    { op: "set", clip: clip.id, path: "transform.x", value: frame.x },
    { op: "set", clip: clip.id, path: "transform.y", value: frame.y },
    { op: "set", clip: clip.id, path: "transform.scale", value: frame.scale },
  );
  return ops;
}

/**
 * Where a voiceover take goes (plan `studio-video`, Phase 6 item 8): at the time it was spoken,
 * on the first sound track with room, else on a new sound track (takes stack up, nothing moves).
 */
export function voiceOps(doc: EditDoc, clip: EditClip, at: number): EditOp[] {
  const start = Math.max(0, Math.round(at));
  const len = clipLen(clip);
  const room = doc.tracks.find((t) => t.kind === "audio" && fits(t, start, len, clip.id));
  if (room) return [{ op: "insert", track: room.id, clip: { ...clip, start } }];
  const add = addTrackOp(doc, "audio");
  return [
    add,
    { op: "insert", track: add.op === "addTrack" ? add.track.id : "", clip: { ...clip, start } },
  ];
}
