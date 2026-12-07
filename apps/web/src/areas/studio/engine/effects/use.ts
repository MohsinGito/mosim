import type { EditClip } from "@/generated/EditClip";
import type { Lut } from "../compositor";
import type { FxUse } from "../layout";
import { keyed } from "../time";
import { effectDef, MAX_EFFECTS, paramValues } from "./index";

/**
 * A clip's effects to draw at clip-local time `local` (µs): those that are on and that this build
 * has, with keyframed settings (`effects.<id>.<setting>`) applied; and the color table file one
 * of them reads, if any.
 */
export function fxFor(clip: EditClip, local: number): { effects: FxUse[]; lutFile?: string } {
  const effects: FxUse[] = [];
  let lutFile: string | undefined;
  for (const e of clip.effects) {
    if (!e.on || effects.length >= MAX_EFFECTS) continue;
    const def = effectDef(e.kind);
    if (!def) continue;
    if (def.lut) {
      if (!e.file) continue;
      lutFile ??= e.file;
    }
    const base = paramValues(def, e.params);
    const values = def.params.map((p, i) =>
      keyed(clip.keyframes[`effects.${e.id}.${p.id}`], local, base[i] as number),
    );
    effects.push({ def, values });
  }
  return lutFile ? { effects, lutFile } : { effects };
}

/**
 * Reads a `.cube` color table (3D, up to 65³). Values outside the file's domain are scaled into
 * 0..1. `null` for a file that isn't one.
 */
export function parseCube(text: string, key: string): Lut | null {
  let size = 0;
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const head = parts[0]?.toUpperCase();
    if (head === "LUT_3D_SIZE") size = Number(parts[1]);
    else if (head === "DOMAIN_MIN") min = parts.slice(1, 4).map(Number);
    else if (head === "DOMAIN_MAX") max = parts.slice(1, 4).map(Number);
    else if (head === "TITLE" || head === "LUT_1D_SIZE" || head === "LUT_1D_INPUT_RANGE") {
      if (head === "LUT_1D_SIZE") return null;
    } else if (/^[-+.\d]/.test(line) && parts.length >= 3) {
      values.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
    }
  }
  if (!Number.isInteger(size) || size < 2 || size > 65 || values.length !== size ** 3 * 3) {
    return null;
  }
  const data = new Uint8Array(size ** 3 * 4);
  for (let i = 0; i < size ** 3; i++) {
    for (let ch = 0; ch < 3; ch++) {
      const lo = min[ch] ?? 0;
      const hi = max[ch] ?? 1;
      const v = ((values[i * 3 + ch] as number) - lo) / (hi - lo || 1);
      data[i * 4 + ch] = Math.round(Math.max(0, Math.min(1, v)) * 255);
    }
    data[i * 4 + 3] = 255;
  }
  return { key, size, data };
}
