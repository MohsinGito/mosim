/**
 * Global feel knobs (`.mosim/content/feel/profile.json`, doc 08): one change scales every sequence at play
 * time, without editing each `*.feel.json`. Both feel players run each layer through `scaleLayer`.
 */
import type { Json, JsonObject } from "./json";
import { num, obj, pair, str } from "./json";

export type NumberStyle = "pop" | "float" | "punch" | "plain";

export interface FeelKnobs {
  /** Overall intensity: amplitudes of shake, punch, squash, flash, particles, rings, camera. */
  juice: number;
  /** Extra scale for shake layers (on top of juice). */
  shake: number;
  /** Scale for hit-stop and slow-mo durations. */
  hitstop: number;
  /** How damage and reward numbers appear. */
  number: NumberStyle;
}

export const DEFAULT_KNOBS: FeelKnobs = { juice: 1, shake: 1, hitstop: 1, number: "pop" };

const STYLES: readonly NumberStyle[] = ["pop", "float", "punch", "plain"];

function clamp(v: number | undefined, lo: number, hi: number, fallback: number): number {
  return v === undefined || !Number.isFinite(v) ? fallback : Math.min(hi, Math.max(lo, v));
}

/** Reads `feel/profile.json` leniently (missing or bad values fall back to 1 / "pop"). */
export function readKnobs(profile: Json | undefined): FeelKnobs {
  const p = obj(profile) ?? {};
  const style = str(p.number);
  return {
    juice: clamp(num(p.juice), 0, 2, 1),
    shake: clamp(num(p.shake), 0, 3, 1),
    hitstop: clamp(num(p.hitstop), 0, 3, 1),
    number: style && (STYLES as readonly string[]).includes(style) ? (style as NumberStyle) : "pop",
  };
}

/** Whether the knobs change anything (players skip the copy when they don't). */
export function isNeutral(k: FeelKnobs): boolean {
  return k.juice === 1 && k.shake === 1 && k.hitstop === 1 && k.number === "pop";
}

/** Start scale and rise factor per number style (authored `from`/`rise` win). */
const NUMBER: Record<NumberStyle, { from: number; rise: number }> = {
  pop: { from: 0.6, rise: 1 },
  float: { from: 1, rise: 1.5 },
  punch: { from: 1.6, rise: 0.6 },
  plain: { from: 1, rise: 0.5 },
};

/** A copy of `layer` with the knobs applied. The input is never changed. */
export function scaleLayer(layer: JsonObject, k: FeelKnobs): JsonObject {
  const out: JsonObject = { ...layer };
  const j = k.juice;
  const scaleNum = (key: string, by: number, fallback: number) => {
    out[key] = (num(layer[key]) ?? fallback) * by;
  };
  switch (str(layer.type)) {
    case "shake":
      scaleNum("amount", j * k.shake, 6);
      break;
    case "squash":
      scaleNum("amount", j, 0.12);
      break;
    case "punch": {
      const [dx, dy] = pair(layer.offset) ?? [0, -16];
      out.offset = [dx * j, dy * j];
      break;
    }
    case "flash":
      out.alpha = Math.min(1, (num(layer.alpha) ?? 0.5) * j);
      break;
    case "particles":
      out.count = Math.round((num(layer.count) ?? 12) * j);
      break;
    case "ring": {
      const [r0, r1] = pair(layer.radius) ?? [10, 120];
      out.radius = [r0, r0 + (r1 - r0) * j];
      break;
    }
    case "camera":
      out.zoom = 1 + ((num(layer.zoom) ?? 1.1) - 1) * j;
      break;
    case "hitstop":
    case "slowmo":
      scaleNum("duration", k.hitstop, 200);
      break;
    case "number": {
      const s = NUMBER[k.number];
      if (num(layer.from) === undefined) out.from = s.from;
      out.rise = (num(layer.rise) ?? 80) * s.rise;
      break;
    }
  }
  return out;
}
