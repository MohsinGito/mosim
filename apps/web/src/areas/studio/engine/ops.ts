import type { ClipCrop } from "@/generated/ClipCrop";
import type { ClipLook } from "@/generated/ClipLook";
import type { ClipTransform } from "@/generated/ClipTransform";
import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { EditOp } from "@/generated/EditOp";
import type { EditTrack } from "@/generated/EditTrack";
import type { Keyframe } from "@/generated/Keyframe";
import type { TrackMix } from "@/generated/TrackMix";

/*
 * The editor's copy of the edit rules (plan `studio-video`, Phase 3). It mirrors
 * `crates/engine/src/studio/edit.rs` so an op shows at once; the core is the source of truth and
 * its answer replaces this copy. Both run `schemas/studio-ops/*.json`, so they can't drift.
 * Times are whole microseconds.
 */

export const KEYFRAME_PROPS = [
  "transform.x",
  "transform.y",
  "transform.scale",
  "transform.rotate",
  "transform.opacity",
  "look.brightness",
  "look.contrast",
  "look.saturation",
  "look.warmth",
  "volume",
] as const;

/** Transitions the editor can draw (the core's `TRANSITIONS`). */
export const TRANSITIONS = ["dissolve", "black", "slide", "zoom"] as const;
export type TransitionKind = (typeof TRANSITIONS)[number];

export class OpError extends Error {}

/** Clip properties that are whole microseconds. */
const INT_PROPS = new Set(["start", "in", "out", "fadeIn", "fadeOut", "duration"]);

const fail = (msg: string): never => {
  throw new OpError(msg);
};

/** Source time → timeline time at `speed`, rounded like the core. */
export const span = (source: number, speed: number) => Math.round(source / speed);
/** Timeline time → source time at `speed`. */
export const scaled = (timeline: number, speed: number) => Math.round(timeline * speed);

export const clipLen = (c: Pick<EditClip, "in" | "out" | "speed">) => span(c.out - c.in, c.speed);
export const clipEnd = (c: Pick<EditClip, "start" | "in" | "out" | "speed">) =>
  c.start + clipLen(c);

const CROP: ClipCrop = { left: 0, top: 0, right: 0, bottom: 0 };
const TRANSFORM: ClipTransform = {
  x: 0,
  y: 0,
  scale: 1,
  rotate: 0,
  opacity: 1,
  flipX: false,
  flipY: false,
  crop: CROP,
};
const LOOK: ClipLook = { brightness: 0, contrast: 0, saturation: 0, warmth: 0 };

type Partial2<T> = { [K in keyof T]?: T[K] extends object ? Partial<T[K]> : T[K] };

/** A clip with every property the core fills in by default. */
export function fillClip(c: Partial2<EditClip> & Pick<EditClip, "id">): EditClip {
  const t = c.transform ?? {};
  let source = (c.source as EditClip["source"]) ?? { kind: "color", color: "#000000" };
  if (source.kind === "compound") source = { ...source, tracks: source.tracks.map(fillTrack) };
  return {
    id: c.id,
    source,
    start: c.start ?? 0,
    in: c.in ?? 0,
    out: c.out ?? 0,
    speed: c.speed ?? 1,
    transform: { ...TRANSFORM, ...t, crop: { ...CROP, ...(t.crop ?? {}) } },
    look: { ...LOOK, ...(c.look ?? {}) },
    effects: (c.effects as EditClip["effects"]) ?? [],
    keyframes: (c.keyframes as EditClip["keyframes"]) ?? {},
    volume: c.volume ?? 1,
    fadeIn: c.fadeIn ?? 0,
    fadeOut: c.fadeOut ?? 0,
    transition: (c.transition as EditClip["transition"]) ?? null,
    duck: c.duck ?? 0,
    reverse: c.reverse ?? false,
    blend: c.blend ?? false,
    clean: { gate: 0, denoise: 0, ...(c.clean ?? {}) },
  };
}

/** A whole edit with defaults filled (what the core would read from a sparse file). */
/** A mixer channel left as it is. */
export const PLAIN_MIX: TrackMix = {
  volume: 1,
  pan: 0,
  low: 0,
  mid: 0,
  high: 0,
  compress: 0,
  reverb: 0,
};

/** A track with defaults filled. */
export function fillTrack(t: EditTrack): EditTrack {
  return {
    id: t.id,
    kind: t.kind,
    muted: t.muted ?? false,
    hidden: t.hidden ?? false,
    mix: { ...PLAIN_MIX, ...(t.mix ?? {}) },
    clips: (t.clips ?? []).map(fillClip),
  };
}

export function fillDoc(d: EditDoc): EditDoc {
  return {
    version: d.version,
    name: d.name,
    settings: d.settings,
    tracks: d.tracks.map(fillTrack),
    markers: d.markers ?? [],
  };
}

const clone = <T>(v: T): T => structuredClone(v);

function locate(doc: EditDoc, id: string): [number, number] {
  for (let ti = 0; ti < doc.tracks.length; ti++) {
    const ci = doc.tracks[ti]?.clips.findIndex((c) => c.id === id) ?? -1;
    if (ci >= 0) return [ti, ci];
  }
  return fail(`clip ${id} not found`);
}

function trackIndex(doc: EditDoc, id: string): number {
  const i = doc.tracks.findIndex((t) => t.id === id);
  return i >= 0 ? i : fail(`track ${id} not found`);
}

function clipAt(doc: EditDoc, id: string): EditClip {
  const [t, c] = locate(doc, id);
  return doc.tracks[t]?.clips[c] as EditClip;
}

const sortClips = (t: EditTrack) => t.clips.sort((a, b) => a.start - b.start);

const keysOf = (c: EditClip) => c.keyframes as Record<string, Keyframe[]>;

function dropEmptyKeys(c: EditClip) {
  for (const [k, v] of Object.entries(keysOf(c))) if (!v.length) delete keysOf(c)[k];
}

/** Applies one op to `doc` in place (not validated; `applyAll` checks the result). */
export function apply(doc: EditDoc, op: EditOp): void {
  switch (op.op) {
    case "insert": {
      const t = doc.tracks[trackIndex(doc, op.track)] as EditTrack;
      const clip = fillClip(clone(op.clip));
      if (op.ripple) {
        const len = clipLen(clip);
        for (const c of t.clips) if (c.start >= clip.start) c.start += len;
      }
      t.clips.push(clip);
      sortClips(t);
      return;
    }
    case "move": {
      const [ti, ci] = locate(doc, op.clip);
      const to = op.track ? trackIndex(doc, op.track) : ti;
      const [c] = doc.tracks[ti]?.clips.splice(ci, 1) ?? [];
      if (!c) return;
      c.start = op.start;
      const dest = doc.tracks[to] as EditTrack;
      dest.clips.push(c);
      sortClips(dest);
      return;
    }
    case "trim": {
      const c = clipAt(doc, op.clip);
      if (op.edge === "head") {
        if (op.to >= clipEnd(c)) fail("the head can't pass the tail");
        const delta = op.to - c.start;
        c.in += scaled(delta, c.speed);
        c.start = op.to;
        for (const keys of Object.values(keysOf(c))) for (const k of keys) k.t -= delta;
      } else {
        if (op.to <= c.start) fail("the tail can't pass the head");
        c.out = c.in + scaled(op.to - c.start, c.speed);
      }
      if (c.transition) c.transition.duration = Math.min(c.transition.duration, clipLen(c));
      sortClips(doc.tracks[locate(doc, op.clip)[0]] as EditTrack);
      return;
    }
    case "split": {
      const [ti, ci] = locate(doc, op.clip);
      const track = doc.tracks[ti] as EditTrack;
      const c = track.clips[ci] as EditClip;
      if (op.at <= c.start || op.at >= clipEnd(c)) fail("split inside the clip");
      const cut = op.at - c.start;
      const b = clone(c);
      const mid = c.in + scaled(cut, c.speed);
      c.out = mid;
      c.fadeOut = 0;
      c.fadeIn = Math.min(c.fadeIn, clipLen(c));
      for (const [k, keys] of Object.entries(keysOf(c))) {
        keysOf(c)[k] = keys.filter((x) => x.t <= cut);
      }
      dropEmptyKeys(c);
      b.id = op.newId;
      b.transition = null;
      if (c.transition) c.transition.duration = Math.min(c.transition.duration, cut);
      b.start = op.at;
      b.in = mid;
      b.fadeIn = 0;
      b.fadeOut = Math.min(b.fadeOut, clipLen(b));
      for (const [k, keys] of Object.entries(keysOf(b))) {
        keysOf(b)[k] = keys.filter((x) => x.t >= cut).map((x) => ({ ...x, t: x.t - cut }));
      }
      dropEmptyKeys(b);
      track.clips.splice(ci + 1, 0, b);
      return;
    }
    case "delete": {
      const gone: [number, number, number][] = [];
      for (const id of op.clips) {
        const [ti, ci] = locate(doc, id);
        const [c] = doc.tracks[ti]?.clips.splice(ci, 1) ?? [];
        if (c) gone.push([ti, c.start, clipLen(c)]);
      }
      if (op.ripple) {
        gone.sort((a, b) => b[1] - a[1]);
        for (const [ti, start, len] of gone) {
          for (const c of doc.tracks[ti]?.clips ?? []) if (c.start >= start + len) c.start -= len;
        }
      }
      return;
    }
    case "set": {
      const parts = op.path.split(".");
      if (parts[0] === "id" || op.path === "source.kind" || parts.some((p) => !p)) {
        fail(`can't set ${op.path}`);
      }
      const c = clipAt(doc, op.clip);
      let at = c as unknown as Record<string, unknown>;
      for (const p of parts.slice(0, -1)) {
        const next = at[p];
        if (!next || typeof next !== "object" || Array.isArray(next)) fail(`no ${op.path}`);
        at = next as Record<string, unknown>;
      }
      const last = parts[parts.length - 1] as string;
      if (!(last in at)) fail(`no ${op.path} on a clip`);
      const old = at[last];
      const v = op.value;
      // The core checks types by reading the clip back; the same rough check here.
      const same =
        old === null || v === null
          ? true
          : typeof old === typeof v && Array.isArray(old) === Array.isArray(v);
      if (!same) fail(`${op.path}: wrong type`);
      if (INT_PROPS.has(last) && typeof v === "number" && !Number.isInteger(v)) {
        fail(`${op.path}: whole microseconds`);
      }
      at[last] = clone(v);
      if (op.path === "start") sortClips(doc.tracks[locate(doc, op.clip)[0]] as EditTrack);
      return;
    }
    case "addEffect": {
      const c = clipAt(doc, op.clip);
      if (c.effects.some((e) => e.id === op.effect.id)) fail(`effect ${op.effect.id} is there`);
      c.effects.push(clone(op.effect));
      return;
    }
    case "removeEffect": {
      const c = clipAt(doc, op.clip);
      const n = c.effects.length;
      c.effects = c.effects.filter((e) => e.id !== op.effect);
      if (c.effects.length === n) fail(`effect ${op.effect} not found`);
      return;
    }
    case "setKeyframe": {
      const c = clipAt(doc, op.clip);
      const keys = (keysOf(c)[op.prop] ?? []).filter((k) => k.t !== op.key.t);
      keys.push({ ...op.key });
      keys.sort((a, b) => a.t - b.t);
      keysOf(c)[op.prop] = keys;
      return;
    }
    case "removeKeyframe": {
      const c = clipAt(doc, op.clip);
      const keys = keysOf(c)[op.prop] ?? fail(`keys for ${op.prop} not found`);
      const left = keys.filter((k) => k.t !== op.t);
      if (left.length) keysOf(c)[op.prop] = left;
      else delete keysOf(c)[op.prop];
      return;
    }
    case "addTrack": {
      const at = op.index === undefined ? doc.tracks.length : Math.min(op.index, doc.tracks.length);
      doc.tracks.splice(at, 0, fillTrack(clone(op.track)));
      return;
    }
    case "removeTrack":
      doc.tracks.splice(trackIndex(doc, op.track), 1);
      return;
    case "setTrack": {
      const t = doc.tracks[trackIndex(doc, op.track)] as EditTrack;
      if (op.muted !== undefined) t.muted = op.muted;
      if (op.hidden !== undefined) t.hidden = op.hidden;
      if (op.mix !== undefined) t.mix = { ...op.mix };
      return;
    }
    case "settings":
      doc.settings = { ...op.settings };
      return;
    case "addMarker":
      doc.markers.push({ ...op.marker, label: op.marker.label ?? "" });
      doc.markers.sort((a, b) => a.t - b.t);
      return;
    case "removeMarker": {
      const n = doc.markers.length;
      doc.markers = doc.markers.filter((m) => m.id !== op.id);
      if (doc.markers.length === n) fail(`marker ${op.id} not found`);
      return;
    }
    case "rename":
      doc.name = op.name.trim();
      return;
  }
}

/** Applies ops to a copy and checks the result; throws `OpError` and changes nothing on a bad op. */
export function applyAll(doc: EditDoc, ops: readonly EditOp[]): EditDoc {
  const out = clone(doc);
  for (const op of ops) apply(out, op);
  validate(out);
  return out;
}

const within = (v: number, lo: number, hi: number) => Number.isFinite(v) && v >= lo && v <= hi;

function checkId(id: string, what: string) {
  if (!id || id.length > 64) fail(`a ${what} needs an id`);
}

/** The core's checks: sizes, ids, clip times, no overlaps, sources fit their tracks. */
/** Whether a clip's property can have keyframes (as the core decides). */
export function keyable(c: EditClip, prop: string): boolean {
  if ((KEYFRAME_PROPS as readonly string[]).includes(prop) || prop === "speed") return true;
  const m = /^effects\.([^.]+)\.(.+)$/.exec(prop);
  return !!m && c.effects.some((e) => e.id === m[1]);
}

export function validate(doc: EditDoc): void {
  const s = doc.settings;
  if (!within(s.width, 16, 7680) || !within(s.height, 16, 7680)) fail("size 16 to 7680");
  if (!within(s.fps, 1, 240)) fail("fps 1 to 240");
  if (!within(s.sampleRate, 8000, 192000)) fail("sound rate 8000 to 192000");
  checkTracks(doc.tracks, new Set(), false);
  const markers = new Set<string>();
  for (const m of doc.markers) {
    checkId(m.id, "marker");
    if (m.t < 0 || markers.has(m.id)) fail(`marker ${m.id}`);
    markers.add(m.id);
  }
}

/** Tracks and their clips; `clips` = every clip id seen; `inside` = a compound's tracks. */
function checkTracks(list: readonly EditTrack[], clips: Set<string>, inside: boolean) {
  const tracks = new Set<string>();
  for (const t of list) {
    checkId(t.id, "track");
    if (tracks.has(t.id)) fail(`two tracks are called ${t.id}`);
    tracks.add(t.id);
    const m = t.mix ?? PLAIN_MIX;
    if (
      !within(m.volume, 0, 2) ||
      !within(m.pan, -1, 1) ||
      ![m.low, m.mid, m.high].every((g) => within(g, -12, 12)) ||
      !within(m.compress, 0, 1) ||
      !within(m.reverb, 0, 1)
    ) {
      fail(`track ${t.id}: a mixer setting is out of range`);
    }
    let end = Number.NEGATIVE_INFINITY;
    for (const c of t.clips) {
      checkId(c.id, "clip");
      if (clips.has(c.id)) fail(`two clips are called ${c.id}`);
      clips.add(c.id);
      const k = c.source.kind;
      const fits =
        (k === "media" && (t.kind === "video" || t.kind === "audio")) ||
        (k === "text" && t.kind === "text") ||
        ((k === "color" || k === "adjust" || k === "compound") && t.kind === "video");
      if (!fits) fail(`clip ${c.id} can't go on a ${t.kind} track`);
      if (
        c.source.kind === "media" &&
        (!c.source.path ||
          c.source.path.startsWith("/") ||
          c.source.path.split("/").some((p) => p === ".." || !p))
      ) {
        fail(`clip ${c.id} has a bad file path`);
      }
      if (
        c.source.kind === "text" &&
        (!["left", "center", "right"].includes(c.source.align) || !within(c.source.size, 1, 2000))
      ) {
        fail(`clip ${c.id}: text size or align`);
      }
      if (c.source.kind === "compound") {
        if (inside) fail(`clip ${c.id}: a compound can't hold a compound`);
        if (c.source.duration <= 0) fail(`clip ${c.id}: the compound has no length`);
        if (c.speed !== 1 || c.reverse || c.keyframes.speed) {
          fail(`clip ${c.id}: a compound plays at its own speed`);
        }
        checkTracks(c.source.tracks, clips, true);
      }
      if (!within(c.speed, 0.1, 16)) fail(`clip ${c.id}: speed 0.1 to 16`);
      if (c.start < 0) fail(`clip ${c.id} starts before 0`);
      if (c.out <= c.in || clipLen(c) <= 0) fail(`clip ${c.id} has no length`);
      const d = timed(c);
      if (d !== null && (c.in < 0 || c.out > d)) fail(`clip ${c.id} goes past its file`);
      if (c.start < end) fail(`clip ${c.id} overlaps the clip before it`);
      end = clipEnd(c);
      const tr = c.transform;
      const cr = tr.crop;
      const cropOk =
        [cr.left, cr.top, cr.right, cr.bottom].every((v) => within(v, 0, 0.99)) &&
        cr.left + cr.right < 1 &&
        cr.top + cr.bottom < 1;
      if (
        !within(tr.x, -1e6, 1e6) ||
        !within(tr.y, -1e6, 1e6) ||
        !within(tr.rotate, -1e6, 1e6) ||
        !within(tr.scale, 0.001, 100) ||
        !within(tr.opacity, 0, 1) ||
        !cropOk
      ) {
        fail(`clip ${c.id}: frame settings out of range`);
      }
      const l = c.look;
      if (![l.brightness, l.contrast, l.saturation, l.warmth].every((v) => within(v, -1, 1))) {
        fail(`clip ${c.id}: look -1 to 1`);
      }
      if (!within(c.volume, 0, 4)) fail(`clip ${c.id}: volume 0 to 4`);
      if (c.fadeIn < 0 || c.fadeOut < 0 || c.fadeIn + c.fadeOut > clipLen(c)) {
        fail(`clip ${c.id}: fades longer than the clip`);
      }
      const tr2 = c.transition;
      if (
        tr2 &&
        (!(TRANSITIONS as readonly string[]).includes(tr2.kind) ||
          tr2.duration <= 0 ||
          tr2.duration > clipLen(c))
      ) {
        fail(`clip ${c.id}: the transition must fit in the clip`);
      }
      if (!within(c.duck, 0, 1)) fail(`clip ${c.id}: ducking 0 to 1`);
      if (!within(c.clean.gate, 0, 1) || !within(c.clean.denoise, 0, 1)) {
        fail(`clip ${c.id}: clean-up must be 0 to 1`);
      }
      if (c.reverse && timed(c) === null) {
        fail(`clip ${c.id}: only videos play backwards`);
      }
      const effects = new Set<string>();
      for (const e of c.effects) {
        checkId(e.id, "effect");
        if (!e.kind || effects.has(e.id)) fail(`clip ${c.id}: effect ${e.id} twice or unnamed`);
        effects.add(e.id);
        if (Object.values(e.params).some((v) => !Number.isFinite(v))) fail("bad effect value");
      }
      for (const [prop, keys] of Object.entries(keysOf(c))) {
        if (!keyable(c, prop)) fail(`${prop} has no keys`);
        if (prop === "speed" && keys.some((k) => !(k.value >= 0 && k.value <= 16))) {
          fail(`clip ${c.id}: ramp speeds are 0 to 16`);
        }
        for (let i = 1; i < keys.length; i++) {
          if ((keys[i - 1] as Keyframe).t >= (keys[i] as Keyframe).t) fail(`${prop} keys order`);
        }
        if (keys.some((k) => !Number.isFinite(k.value))) fail(`${prop} bad key`);
      }
    }
  }
}

/** The length of what a clip shows, when it has one (a video, a sound, a compound). */
export function timed(c: EditClip): number | null {
  if (c.source.kind === "media") return c.source.duration;
  if (c.source.kind === "compound") return c.source.duration;
  return null;
}

/** Every clip, with the clips inside compounds after their compound. */
export function allClips(doc: Pick<EditDoc, "tracks">): EditClip[] {
  const out: EditClip[] = [];
  for (const t of doc.tracks) {
    for (const c of t.clips) {
      out.push(c);
      if (c.source.kind === "compound") for (const i of c.source.tracks) out.push(...i.clips);
    }
  }
  return out;
}

/** Where the last clip ends. */
export function docDuration(doc: EditDoc): number {
  let end = 0;
  for (const t of doc.tracks) for (const c of t.clips) end = Math.max(end, clipEnd(c));
  return end;
}
