/**
 * The Audio tab's data model: sound events (`audio/events.json`) and buses (`audio/buses.json`)
 * as plain objects, edits as RFC 6902 ops for the edit loop, and the free checks (doc 08).
 */
import type { Json, JsonObject, PatchOp } from "@mosim/runtime";

export const EVENTS_FILE = "audio/events.json";
export const BUSES_FILE = "audio/buses.json";
/** Event ids, as the schema requires (`ui.tap`, `chest-open`). */
export const EVENT_ID = /^[a-z0-9]+([.-][a-z0-9]+)*$/;

export interface SoundEvent {
  clips: string[];
  bus?: string;
  volume?: number;
  pitch?: [number, number];
  cooldown?: number;
  loop?: boolean;
  fade?: number;
}

export interface Bus {
  volume: number;
  duck?: { by: string | string[]; amount: number; fade?: number };
}

const num = (v: Json | undefined): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** Reads one event leniently (a half-written file still shows). */
export function readEvent(v: JsonObject): SoundEvent {
  const pitch = Array.isArray(v.pitch) ? v.pitch.map((p) => num(p)) : [];
  const out: SoundEvent = {
    clips: Array.isArray(v.clips) ? v.clips.filter((c): c is string => typeof c === "string") : [],
  };
  if (typeof v.bus === "string") out.bus = v.bus;
  const volume = num(v.volume);
  if (volume !== undefined) out.volume = volume;
  if (pitch.length === 2 && pitch[0] !== undefined && pitch[1] !== undefined)
    out.pitch = [pitch[0], pitch[1]];
  const cooldown = num(v.cooldown);
  if (cooldown !== undefined) out.cooldown = cooldown;
  if (typeof v.loop === "boolean") out.loop = v.loop;
  const fade = num(v.fade);
  if (fade !== undefined) out.fade = fade;
  return out;
}

/** Events in file order, without `$schema`. */
export function readEvents(doc: JsonObject | undefined): [string, SoundEvent][] {
  return Object.entries(doc ?? {})
    .filter(
      ([k, v]) => !k.startsWith("$") && v !== null && typeof v === "object" && !Array.isArray(v),
    )
    .map(([k, v]) => [k, readEvent(v as JsonObject)]);
}

export function readBuses(doc: JsonObject | undefined): [string, Bus][] {
  return Object.entries(doc ?? {})
    .filter(
      ([k, v]) => !k.startsWith("$") && v !== null && typeof v === "object" && !Array.isArray(v),
    )
    .map(([k, v]) => {
      const o = v as JsonObject;
      const bus: Bus = { volume: num(o.volume) ?? 1 };
      const d = o.duck;
      if (d && typeof d === "object" && !Array.isArray(d)) {
        const by = Array.isArray(d.by)
          ? d.by.filter((b): b is string => typeof b === "string")
          : typeof d.by === "string"
            ? d.by
            : [];
        const duck: NonNullable<Bus["duck"]> = { by, amount: num(d.amount) ?? 0 };
        const fade = num(d.fade);
        if (fade !== undefined) duck.fade = fade;
        bus.duck = duck;
      }
      return [k, bus];
    });
}

/** The group an event id belongs to: its prefix before the first dot (`ui.tap` → `ui`). */
export function groupOf(id: string): string {
  const dot = id.indexOf(".");
  return dot > 0 ? id.slice(0, dot) : "other";
}

/** Events grouped by prefix, groups in first-seen order. Ids without a prefix go to `other`, last. */
export function groupEvents<T>(events: [string, T][]): [string, [string, T][]][] {
  const groups = new Map<string, [string, T][]>();
  for (const e of events) {
    const g = groupOf(e[0]);
    groups.set(g, [...(groups.get(g) ?? []), e]);
  }
  const out = [...groups.entries()];
  return [...out.filter(([g]) => g !== "other"), ...out.filter(([g]) => g === "other")];
}

/** A JSON pointer segment. */
export function seg(key: string | number): string {
  return String(key).replace(/~/g, "~0").replace(/\//g, "~1");
}

/** Sets (or, with `undefined`, removes) one field of an event. */
export function setField(
  id: string,
  field: keyof SoundEvent,
  value: Json | undefined,
  current: SoundEvent,
): PatchOp[] {
  const path = `/${seg(id)}/${field}`;
  if (value === undefined) return current[field] === undefined ? [] : [{ op: "remove", path }];
  return [{ op: "add", path, value }];
}

export function addClip(id: string, clip: string, current: SoundEvent): PatchOp[] {
  if (current.clips.includes(clip)) return [];
  return [{ op: "add", path: `/${seg(id)}/clips/-`, value: clip }];
}

export function removeClip(id: string, index: number): PatchOp[] {
  return [{ op: "remove", path: `/${seg(id)}/clips/${index}` }];
}

/** A new event for a moment code plays. `clips` stays empty until a file is dropped on it. */
export function defineEvent(id: string): PatchOp[] {
  const bus =
    groupOf(id) === "music"
      ? "music"
      : groupOf(id) === "ui"
        ? "ui"
        : groupOf(id) === "voice"
          ? "voice"
          : "sfx";
  const value: JsonObject = { clips: [], bus, volume: 0.8 };
  if (bus === "music") value.loop = true;
  return [{ op: "add", path: `/${seg(id)}`, value }];
}

export function renameEvent(from: string, to: string): PatchOp[] {
  return [{ op: "move", from: `/${seg(from)}`, path: `/${seg(to)}` }];
}

export function deleteEvent(id: string): PatchOp[] {
  return [{ op: "remove", path: `/${seg(id)}` }];
}

export function setBus(name: string, field: "volume", value: number): PatchOp[];
export function setBus(name: string, field: "duck", value: Bus["duck"] | undefined): PatchOp[];
export function setBus(
  name: string,
  field: "volume" | "duck",
  value: number | Bus["duck"] | undefined,
): PatchOp[] {
  const path = `/${seg(name)}/${field}`;
  if (value === undefined) return [{ op: "remove", path }];
  return [{ op: "add", path, value: value as unknown as Json }];
}

/** Project-relative path of a clip (`ui/tap.mp3` under `public/assets/audio`). */
export function clipPath(audioDir: string, clip: string): string {
  if (clip.startsWith("/")) return clip.slice(1);
  return `${audioDir.replace(/\/+$/, "")}/${clip}`;
}

/** A clip path relative to the audio folder, from a project-relative asset path. */
export function clipOf(audioDir: string, assetPath: string): string {
  const dir = `${audioDir.replace(/\/+$/, "")}/`;
  return assetPath.startsWith(dir) ? assetPath.slice(dir.length) : `/${assetPath}`;
}

/** Linear volume of an event as the game mixes it: event × bus × master. */
export function mixVolume(event: SoundEvent, buses: Map<string, Bus>): number {
  const bus = event.bus ? (buses.get(event.bus)?.volume ?? 1) : 1;
  const master = buses.get("master")?.volume ?? 1;
  return (event.volume ?? 1) * bus * master;
}
