import { applyClip, clipProps, crossed, type Mixing, PROP, resetsBetween } from "./apply";
import { type ClipData, type ClipEvent, emptyClip } from "./model";
import type { Rig } from "./pose";

/** Default crossfade between moves (the reference's median mix). */
export const DEFAULT_MIX = 0.1;

export interface PlayOptions {
  loop?: boolean;
  /** Crossfade from what this track was playing, seconds (else the mix table, else `defaultMix`). */
  mix?: number;
  speed?: number;
  /** Track 0 is the base; higher tracks layer on top. */
  track?: number;
  /** Joint names or indices this track moves (others are left alone). */
  mask?: (string | number)[] | null;
  /** Adds the move's change from setup on top (breathing, hit flinch). */
  additive?: boolean;
  /** 0..1 strength of the track. */
  weight?: number;
  /** Start time, seconds. */
  start?: number;
  /** Plays the move backwards. */
  reverse?: boolean;
  /**
   * Keeps everything the move it replaces had posed at full until the mix ends, and mixes in on
   * top (no dip when both moves pose a limb differently).
   */
  hold?: boolean;
  /** While the mix is below these shares (0..1), the outgoing move still swaps looks, sets draw order and fires beats. */
  lookThreshold?: number;
  orderThreshold?: number;
  eventThreshold?: number;
  /**
   * Queued moves only: seconds after the move before ends (its next loop end, for loops) that
   * this one starts. 0 (default) starts it a mix early, so the mix ends as the move before does.
   */
  delay?: number;
}

/** How each property of a move mixes out (see `holdModes`). */
const SUBSEQUENT = 0;
const FIRST = 1;
const HOLD_SUBSEQUENT = 2;
const HOLD_FIRST = 3;
const HOLD_MIX = 4;

/** A move on a track: its clock, its mix and the moves it is mixing from. */
interface Entry {
  clip: ClipData;
  loop: boolean;
  speed: number;
  reverse: boolean;
  weight: number;
  hold: boolean;
  mask: Set<number> | null;
  additive: boolean;
  lookThreshold: number;
  orderThreshold: number;
  eventThreshold: number;
  /** Track time, seconds, and its value when last applied (-1 before). */
  time: number;
  last: number;
  nextLast: number;
  /** Seconds before a queued move starts. */
  delay: number;
  /** Where the track ends (empty moves fading a track out). */
  end: number;
  mix: number;
  mixTime: number;
  interruptAlpha: number;
  from: Entry | null;
  to: Entry | null;
  /** Sum of the alphas it was applied with last frame (0: fully mixed out). */
  totalAlpha: number;
  modes: Map<number, number>;
  holdMix: Map<number, Entry>;
  turns: Map<number, [number, number]>;
}

interface Track {
  current: Entry;
  queue: Entry[];
}

export interface PlayerEvent extends ClipEvent {
  track: number;
  clip: string;
}

const props = new WeakMap<ClipData, Set<number>>();
function propsOf(clip: ClipData): Set<number> {
  let p = props.get(clip);
  if (!p) {
    p = clipProps(clip);
    props.set(clip, p);
  }
  return p;
}

const kindOf = (prop: number) => prop % 16;
/** Looks and draw order never hold: they switch, so they always mix out from setup. */
const switches = (prop: number) => kindOf(prop) === PROP.look || kindOf(prop) === PROP.order;

const EMPTY = emptyClip("<empty>", 0);

/**
 * Plays moves on a rig: tracks with crossfades, a queue, joint masks, additive layers, speed,
 * events, per-pair mix times and fading tracks out. Crossfades follow Spine's rules (learnt from
 * its runtime, written for Mosim): a property only the old move poses fades back to setup, one
 * both pose goes straight from the old value to the new, an interrupted mix keeps its chain,
 * rotations keep turning the way they started, and looks, draw order and beats switch at once
 * unless a threshold says otherwise.
 */
export class RigPlayer {
  readonly rig: Rig;
  speed = 1;
  /** Mix when neither the play options nor the mix table give one. */
  defaultMix = DEFAULT_MIX;
  private tracks: (Track | null)[] = [];
  private listeners: ((e: PlayerEvent) => void)[] = [];
  private mixes = new Map<string, number>();
  private changed = false;

  constructor(rig: Rig) {
    this.rig = rig;
  }

  /** Mix time between two moves (`from` "*" means any move). */
  setMix(from: string, to: string, duration: number): void {
    this.mixes.set(`${from}\n${to}`, duration);
  }

  /** The mix from one move to another: the table, then `defaultMix`. */
  mixFor(from: string, to: string): number {
    return this.mixes.get(`${from}\n${to}`) ?? this.mixes.get(`*\n${to}`) ?? this.defaultMix;
  }

  /** Plays a move by name; returns false when the rig has no such move. */
  play(name: string, options: PlayOptions = {}): boolean {
    const clip = this.rig.data.clip(name);
    if (!clip) return false;
    this.playClip(clip, options);
    return true;
  }

  /** Plays a clip that isn't part of the rig (editor previews). */
  playClip(clip: ClipData, options: PlayOptions = {}): void {
    const index = options.track ?? 0;
    let track = this.tracks[index] ?? null;
    let interrupt = true;
    let current = track?.current ?? null;
    if (track && current) {
      track.queue = [];
      if (current.nextLast === -1) {
        // Never shown: replaced outright, its own mix carries on.
        current = current.from;
        if (current) current.to = null;
        interrupt = false;
      }
    }
    const entry = this.entry(clip, options, current);
    if (!track || !current) {
      track = { current: entry, queue: [] };
      this.tracks[index] = track;
      if (current) this.setCurrent(track, entry, current, interrupt);
      this.changed = true;
      return;
    }
    this.setCurrent(track, entry, current, interrupt);
  }

  /** Plays `name` after the track's current (or last queued) move, mixing so the mix ends with it. */
  queue(name: string, options: PlayOptions = {}): void {
    const clip = this.rig.data.clip(name);
    if (!clip) return;
    this.queueClip(clip, options);
  }

  queueClip(clip: ClipData, options: PlayOptions = {}): void {
    const index = options.track ?? 0;
    const track = this.tracks[index];
    if (!track) {
      this.playClip(clip, options);
      return;
    }
    const last = track.queue[track.queue.length - 1] ?? track.current;
    const entry = this.entry(clip, options, last);
    let delay = options.delay ?? 0;
    if (delay <= 0) {
      const length = last.clip.length;
      if (length !== 0) {
        delay += last.loop
          ? length * (1 + Math.floor(last.time / length))
          : Math.max(length, last.time);
        delay -= entry.mix;
      } else delay = last.time;
    }
    entry.delay = delay;
    track.queue.push(entry);
  }

  /** Fades a track out over `mix` seconds (its moves give way to the tracks below, or setup). */
  fadeOut(track = 0, mix = this.defaultMix): void {
    this.playClip(EMPTY, { track, mix, loop: false });
    const t = this.tracks[track];
    if (t) {
      t.current.mix = mix;
      t.current.end = mix;
    }
  }

  stop(track = 0): void {
    this.tracks[track] = null;
    this.changed = true;
  }

  current(track = 0): { name: string; time: number; length: number; loop: boolean } | null {
    const t = this.tracks[track];
    if (!t) return null;
    const e = t.current;
    return { name: e.clip.name, time: e.time, length: e.clip.length, loop: e.loop };
  }

  /** Seeks the current move of a track (editor scrub): no mix, no beats on the way. */
  seek(time: number, track = 0): void {
    const t = this.tracks[track];
    if (!t) return;
    const e = t.current;
    e.time = time;
    e.last = time;
    e.nextLast = time;
    if (e.from) {
      e.from.to = null;
      e.from = null;
      this.changed = true;
    }
  }

  onEvent(fn: (e: PlayerEvent) => void): () => void {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
    };
  }

  /** Advances time (seconds): queued moves start, finished mixes end. */
  advance(dt: number): void {
    const delta = dt * this.speed;
    this.tracks.forEach((track, index) => {
      if (!track) return;
      const current = track.current;
      current.last = current.nextLast;
      const step = delta * current.speed;
      const next = track.queue[0];
      if (next) {
        // Its delay passed: it starts, keeping the time left over.
        const over = current.last - next.delay;
        if (over >= 0) {
          track.queue.shift();
          next.delay = 0;
          next.time += current.speed === 0 ? 0 : (over / current.speed + delta) * next.speed;
          current.time += step;
          this.setCurrent(track, next, current, true);
          for (let e: Entry | null = next; e?.from; e = e.from) e.mixTime += delta;
          return;
        }
      } else if (current.last >= current.end && !current.from) {
        this.tracks[index] = null;
        this.changed = true;
        return;
      }
      if (current.from && this.advanceFrom(current, delta)) {
        const from = current.from;
        current.from = null;
        if (from) from.to = null;
        this.changed = true;
      }
      current.time += step;
    });
  }

  /** Mixes in progress: their clocks run; a mix done (nothing left showing) leaves the chain. */
  private advanceFrom(to: Entry, delta: number): boolean {
    const from = to.from;
    if (!from) return true;
    const finished = this.advanceFrom(from, delta);
    from.last = from.nextLast;
    if (to.mixTime > 0 && to.mixTime >= to.mix) {
      if (from.totalAlpha === 0 || to.mix === 0) {
        to.from = from.from;
        if (from.from) from.from.to = to;
        to.interruptAlpha = from.interruptAlpha;
        this.changed = true;
      }
      return finished;
    }
    from.time += delta * from.speed;
    to.mixTime += delta;
    return false;
  }

  /** Poses the rig from every track (call `rig.update` after). */
  apply(): void {
    const rig = this.rig;
    if (this.changed) this.holdModes();
    rig.pose();
    this.tracks.forEach((track, index) => {
      const current = track?.current;
      if (!current || current.delay > 0) return;
      const base = index === 0;
      let mix = current.weight;
      if (current.from) mix *= this.applyFrom(current, base, index);
      else if (current.time >= current.end && track.queue.length === 0) mix = 0;
      const time = timeOf(current);
      if ((base && mix === 1) || current.additive) {
        applyClip(rig, current.clip, time, {
          pieces: true,
          mask: current.mask,
          additive: current.additive,
          weight: mix,
          ...(current.additive ? {} : { mixing: plain(mix, !base) }),
        });
      } else {
        const modes = current.modes;
        applyClip(rig, current.clip, time, {
          pieces: true,
          mask: current.mask,
          mixing: {
            alpha: () => mix,
            fromSetup: (p) => (modes.get(p) ?? FIRST) !== SUBSEQUENT,
            keepEarly: !base,
            out: false,
            turns: current.turns,
            looks: true,
            order: true,
          },
        });
      }
      this.fire(current, index);
      current.nextLast = current.time;
    });
  }

  /** Applies the moves a track is mixing from (oldest first); returns the mix share of `to`. */
  private applyFrom(to: Entry, base: boolean, index: number): number {
    const from = to.from;
    if (!from) return 1;
    if (from.from) this.applyFrom(from, base, index);
    let mix: number;
    let setupBlend = false;
    if (to.mix === 0) {
      // A single-frame mix undoes what the old move posed.
      mix = 1;
      if (base) setupBlend = true;
    } else mix = Math.min(1, to.mixTime / to.mix);
    const alphaHold = from.weight * to.interruptAlpha;
    const alphaMix = alphaHold * (1 - mix);
    const time = timeOf(from);
    const looks = mix < from.lookThreshold;
    const order = mix < from.orderThreshold;
    if (from.additive) {
      applyClip(this.rig, from.clip, time, {
        mask: from.mask,
        additive: true,
        weight: alphaMix,
      });
    } else {
      from.totalAlpha = 0;
      const alphas = new Map<number, number>();
      for (const p of propsOf(from.clip)) {
        const mode = from.modes.get(p) ?? FIRST;
        let a: number;
        if (mode === SUBSEQUENT || mode === FIRST) a = alphaMix;
        else if (mode === HOLD_MIX) {
          const h = from.holdMix.get(p);
          a = alphaHold * Math.max(0, 1 - (h && h.mix > 0 ? h.mixTime / h.mix : 1));
        } else a = alphaHold;
        alphas.set(p, a);
        if (kindOf(p) !== PROP.order || mode !== SUBSEQUENT || order) from.totalAlpha += a;
      }
      const modes = from.modes;
      const mixing: Mixing = {
        alpha: (p) => alphas.get(p) ?? alphaMix,
        fromSetup: (p) => {
          const mode = modes.get(p) ?? FIRST;
          return setupBlend || (mode !== SUBSEQUENT && mode !== HOLD_SUBSEQUENT);
        },
        keepEarly: !base && !setupBlend,
        out: true,
        turns: from.turns,
        looks,
        order,
      };
      applyClip(this.rig, from.clip, time, { pieces: true, mask: from.mask, mixing });
    }
    if (to.mix > 0 && mix < from.eventThreshold) this.fire(from, index);
    from.nextLast = from.time;
    return mix;
  }

  /** Beats and dangle resets between the last applied time and now (beats at 0 fire on the first frame). */
  private fire(entry: Entry, track: number): void {
    const clip = entry.clip;
    const before = entry.last;
    const now = entry.time;
    if (now === before) return;
    const length = clip.length;
    for (const e of clip.events) {
      const at = entry.reverse ? length - e.t : e.t;
      if (!crossed(at, length, before, now, entry.loop)) continue;
      for (const l of this.listeners) l({ ...e, track, clip: clip.name });
    }
    if (before >= 0 && !entry.reverse) resetsBetween(this.rig, clip, before, now, entry.loop);
  }

  /** advance + apply + rig.update. */
  update(dt: number): void {
    this.advance(dt);
    this.apply();
    this.rig.update(dt);
  }

  private entry(clip: ClipData, options: PlayOptions, last: Entry | null): Entry {
    const mask = options.mask
      ? new Set(
          options.mask
            .map((m) =>
              typeof m === "number" ? m : this.rig.data.joints.findIndex((j) => j.name === m),
            )
            .filter((i) => i >= 0),
        )
      : null;
    return {
      clip,
      loop: options.loop ?? true,
      speed: options.speed ?? 1,
      reverse: options.reverse ?? false,
      weight: options.weight ?? 1,
      hold: options.hold ?? false,
      mask: mask ? withChildren(this.rig, mask) : null,
      additive: options.additive ?? false,
      lookThreshold: options.lookThreshold ?? 0,
      orderThreshold: options.orderThreshold ?? 0,
      eventThreshold: options.eventThreshold ?? 0,
      time: options.start ?? 0,
      last: -1,
      nextLast: -1,
      delay: 0,
      end: Number.MAX_VALUE,
      mix: last ? (options.mix ?? this.mixFor(last.clip.name, clip.name)) : 0,
      mixTime: 0,
      interruptAlpha: 1,
      from: null,
      to: null,
      totalAlpha: 0,
      modes: new Map(),
      holdMix: new Map(),
      turns: new Map(),
    };
  }

  private setCurrent(track: Track, entry: Entry, from: Entry | null, _interrupt: boolean): void {
    track.current = entry;
    if (from) {
      entry.from = from;
      from.to = entry;
      entry.mixTime = 0;
      // An interrupted mix only got so far: what it had mixed in is what fades out.
      if (from.from && from.mix > 0) entry.interruptAlpha *= Math.min(1, from.mixTime / from.mix);
      from.turns.clear();
    }
    this.changed = true;
  }

  /**
   * How each move in a mix chain mixes each property, oldest first, across tracks: the first move
   * to pose a property mixes it from setup; when the move after it poses it too, it holds at full
   * (no dip toward setup) — or, if a later move doesn't, fades as that later mix goes.
   */
  private holdModes(): void {
    this.changed = false;
    const seen = new Set<number>();
    for (const track of this.tracks) {
      if (!track) continue;
      let entry: Entry | null = track.current;
      while (entry.from) entry = entry.from;
      for (; entry; entry = entry.to) {
        if (!entry.from || !entry.additive) this.holdOf(entry, seen);
      }
    }
  }

  private holdOf(entry: Entry, seen: Set<number>): void {
    const to = entry.to;
    entry.modes.clear();
    entry.holdMix.clear();
    const list = propsOf(entry.clip);
    if (to?.hold) {
      for (const p of list) {
        entry.modes.set(p, seen.has(p) ? HOLD_SUBSEQUENT : HOLD_FIRST);
        seen.add(p);
      }
      return;
    }
    outer: for (const p of list) {
      if (seen.has(p)) {
        entry.modes.set(p, SUBSEQUENT);
        continue;
      }
      seen.add(p);
      if (!to || switches(p) || !propsOf(to.clip).has(p)) {
        entry.modes.set(p, FIRST);
        continue;
      }
      for (let next = to.to; next; next = next.to) {
        if (propsOf(next.clip).has(p)) continue;
        if (entry.mix > 0) {
          entry.modes.set(p, HOLD_MIX);
          entry.holdMix.set(p, next);
          continue outer;
        }
        break;
      }
      entry.modes.set(p, HOLD_FIRST);
    }
  }
}

/** A move's own time from its track time (loops wrap, others stop at the end; reversed runs back). */
function timeOf(e: Entry): number {
  const length = e.clip.length;
  let t: number;
  if (e.loop && length > 0) {
    // One `%` only: `(t % len + len) % len` rounds, and a key at 0.5 s would show a frame early.
    t = e.time % length;
    if (t < 0) t += length;
  } else t = Math.min(e.time, length);
  return e.reverse ? length - t : t;
}

/** One alpha for every property, mixing from what is posed (track 0) or kept before keys (higher tracks). */
function plain(alpha: number, keepEarly: boolean): Mixing {
  return {
    alpha: () => alpha,
    fromSetup: () => false,
    keepEarly,
    out: false,
    turns: new Map(),
    looks: true,
    order: true,
  };
}

/** A mask includes every joint under the named ones. */
function withChildren(rig: Rig, roots: Set<number>): Set<number> {
  const out = new Set(roots);
  rig.data.joints.forEach((j, i) => {
    if (j.parent >= 0 && out.has(j.parent)) out.add(i);
  });
  return out;
}
