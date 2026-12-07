import type { JsonObject } from "@mosim/runtime";

/** A clip event: a frame (2D) or time in seconds (3D) that fires a moment. */
export interface ClipEvent {
  frame?: number;
  time?: number;
  moment: string;
}

export interface Clip {
  name: string;
  /** The clip's name in the source file when renamed here (3D). */
  from?: string;
  /** First and last sheet frame (2D). */
  frames?: [number, number];
  loop?: boolean;
  speed?: number;
  events?: ClipEvent[];
}

export function clipsOf(data: JsonObject | undefined): Clip[] {
  const raw = data?.clips;
  return Array.isArray(raw)
    ? (raw as unknown as Clip[]).filter((c) => typeof c?.name === "string")
    : [];
}

/** The sheet frame a 2D clip shows `t` seconds in (holds the last frame when it doesn't loop). */
export function frameAt(clip: Clip, fps: number, t: number): number {
  const [a, b] = clip.frames ?? [0, 0];
  const count = Math.max(1, b - a + 1);
  const step = Math.floor(Math.max(0, t) * fps * (clip.speed ?? 1));
  return a + (clip.loop === false ? Math.min(step, count - 1) : step % count);
}

/** Seconds one pass of a 2D clip lasts. */
export function clipLength(clip: Clip, fps: number): number {
  const [a, b] = clip.frames ?? [0, 0];
  return (b - a + 1) / Math.max(0.001, fps * (clip.speed ?? 1));
}

/** A copy of `data` with clip `index` changed (`null` removes it). */
export function withClip(data: JsonObject, index: number, next: Clip | null): JsonObject {
  const clips = clipsOf(data).slice();
  if (next === null) clips.splice(index, 1);
  else if (index >= clips.length) clips.push(next);
  else clips[index] = next;
  return { ...data, clips: clips as unknown as JsonObject[] };
}

/** What a rig, sheet or model is for: the group the Animation tab lists it under (`use`). */
export type Group = "character" | "prop" | "ui" | "fx";

export const GROUPS: readonly { id: Group; label: string; about: string; template: string }[] = [
  {
    id: "character",
    label: "Characters",
    about: "Heroes, enemies, monsters, pets",
    template: "humanoid",
  },
  { id: "prop", label: "Props", about: "Chests, doors, plants, pickups", template: "prop" },
  { id: "ui", label: "UI", about: "Mascots, logos, reward pieces", template: "prop" },
  { id: "fx", label: "FX", about: "Rigged effects, banners, bursts", template: "prop" },
];

/** The group a character file says it is in (`character` when it doesn't say, or says the old `creature`). */
export function groupOf(data: JsonObject | null | undefined): Group {
  const use = data?.use;
  return GROUPS.some((g) => g.id === use) ? (use as Group) : "character";
}
