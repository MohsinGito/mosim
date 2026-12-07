import { blur } from "./blur";
import { chromaKey } from "./chroma-key";
import { colorSplit } from "./color-split";
import { crt } from "./crt";
import { curves } from "./curves";
import { deviceFrame } from "./device-frame";
import { glitch } from "./glitch";
import { glow } from "./glow";
import { grain } from "./grain";
import { hitFlash } from "./hit-flash";
import { hsl } from "./hsl";
import { lut } from "./lut";
import { mask } from "./mask";
import { pixelate } from "./pixelate";
import { shake } from "./shake";
import { sharpen } from "./sharpen";
import { speedLines } from "./speed-lines";
import type { EffectDef, EffectGroup } from "./types";
import { vhs } from "./vhs";
import { vignette } from "./vignette";
import { wheels } from "./wheels";
import { zoomPunch } from "./zoom-punch";

export type { EffectDef, EffectGroup, EffectParam } from "./types";
export { MAX_EFFECTS, MAX_PARAMS } from "./types";

/** Every picture effect, in shelf order. A new effect is one file and one line here. */
export function all(): readonly EffectDef[] {
  return [
    shake,
    zoomPunch,
    hitFlash,
    colorSplit,
    speedLines,
    blur,
    glow,
    sharpen,
    pixelate,
    vhs,
    crt,
    grain,
    glitch,
    vignette,
    wheels,
    curves,
    hsl,
    lut,
    chromaKey,
    mask,
    deviceFrame,
  ];
}

const byId = new Map(all().map((e) => [e.id, e]));

/** An effect by id (`undefined` for one this build doesn't have). */
export function effectDef(id: string): EffectDef | undefined {
  return byId.get(id);
}

export const GROUPS: { id: EffectGroup; name: string }[] = [
  { id: "game", name: "Game feel" },
  { id: "blur", name: "Blur and glow" },
  { id: "retro", name: "Retro" },
  { id: "color", name: "Color" },
  { id: "key", name: "Keying and masks" },
];

/** An effect's settings with the defaults filled in, in its order. */
export function paramValues(def: EffectDef, params: Partial<Record<string, number>>): number[] {
  return def.params.map((p) => {
    const v = params[p.id];
    return typeof v === "number" && Number.isFinite(v) ? v : p.default;
  });
}

/** The settings an effect starts with. */
export function defaults(def: EffectDef): Record<string, number> {
  return Object.fromEntries(def.params.map((p) => [p.id, p.default]));
}
