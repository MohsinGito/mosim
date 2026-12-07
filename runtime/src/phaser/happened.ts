/**
 * What happened in a Phaser game (doc 29, dev only): sounds played, camera effects, particle
 * bursts and scenes started, noted from Phaser's own classes so plain game code needs nothing.
 * A take keeps the list; its replay compares.
 */
import Phaser from "phaser";
import { happened } from "../core/take";

let installed = false;

/** Calls `note(this, …args)` before each call of `proto[name]`. */
function before<T extends object>(
  proto: T | undefined,
  name: string,
  note: (self: T, args: unknown[]) => void,
): void {
  const target = proto as Record<string, unknown> | undefined;
  const original = target?.[name];
  if (!target || typeof original !== "function") return;
  target[name] = function (this: T, ...args: unknown[]) {
    try {
      note(this, args);
    } catch {
      // never break the game for a note
    }
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  };
}

export function installHappened(): void {
  if (installed) return;
  installed = true;
  const P = Phaser as unknown as {
    Sound?: { BaseSound?: { prototype: object } };
    Cameras?: { Scene2D?: { Effects?: Record<string, { prototype: object } | undefined> } };
    GameObjects?: { Particles?: { ParticleEmitter?: { prototype: object } } };
    Scenes?: { Systems?: { prototype: object } };
  };
  before(P.Sound?.BaseSound?.prototype, "play", (s) =>
    happened.note(`sound:${(s as { key?: string }).key ?? "?"}`),
  );
  const effects = P.Cameras?.Scene2D?.Effects ?? {};
  for (const [cls, id] of [
    ["Shake", "shake"],
    ["Flash", "flash"],
    ["Fade", "fade"],
    ["Pan", "pan"],
    ["Zoom", "zoom"],
  ] as const) {
    before(effects[cls]?.prototype, "start", () => happened.note(`effect:${id}`));
  }
  before(P.GameObjects?.Particles?.ParticleEmitter?.prototype, "explode", (e) => {
    const key = (e as { texture?: { key?: string } }).texture?.key;
    happened.note(key ? `effect:particles:${key}` : "effect:particles");
  });
  before(P.Scenes?.Systems?.prototype, "start", (sys) => {
    const key = (sys as { settings?: { key?: string } }).settings?.key;
    if (key && !key.startsWith("__mosim")) happened.note(`scene:${key}`);
  });
}
