/**
 * The Scenario toolkit's Phaser side (doc 29): what counts as still moving (a tween with an end, a
 * camera effect) and where a game object sits on the canvas, so `tap` can take the object itself.
 */
import type Phaser from "phaser";
import { type KitDeps, makeKit, type ScenarioKit } from "./kit";

type Effects = Pick<
  Phaser.Cameras.Scene2D.Camera,
  "fadeEffect" | "flashEffect" | "shakeEffect" | "panEffect" | "zoomEffect" | "rotateToEffect"
>;

/** A camera effect is running (a fade, a flash, a shake, a pan or zoom on its way). */
function cameraBusy(camera: Partial<Effects>): boolean {
  return [
    camera.fadeEffect,
    camera.flashEffect,
    camera.shakeEffect,
    camera.panEffect,
    camera.zoomEffect,
    camera.rotateToEffect,
  ].some((e) => e?.isRunning === true);
}

/** Something with an end is still moving in one of the game's running scenes. */
export function phaserBusy(game: Phaser.Game): boolean {
  for (const scene of game.scene.getScenes(true)) {
    if (scene.tweens?.getTweens().some((t) => t.isPlaying() && !t.isInfinite)) return true;
    if (scene.cameras?.cameras.some(cameraBusy)) return true;
  }
  return false;
}

interface Placed {
  getBounds: () => { centerX: number; centerY: number };
  scene?: Phaser.Scene;
  scrollFactorX?: number;
  scrollFactorY?: number;
}

/** A game object's middle in canvas pixels, through its scene's main camera. */
export function phaserPoint(target: unknown): { x: number; y: number } | undefined {
  const o = target as Placed | null;
  if (!o || typeof o.getBounds !== "function") return undefined;
  const { centerX, centerY } = o.getBounds();
  const cam = o.scene?.cameras?.main;
  if (!cam) return { x: centerX, y: centerY };
  // An object that ignores the camera's scroll (a HUD) is placed as if it weren't scrolled.
  const viewX = cam.worldView.x - cam.scrollX * (1 - (o.scrollFactorX ?? 1));
  const viewY = cam.worldView.y - cam.scrollY * (1 - (o.scrollFactorY ?? 1));
  return { x: cam.x + (centerX - viewX) * cam.zoom, y: cam.y + (centerY - viewY) * cam.zoom };
}

/** A toolkit for one Scenario run in a Phaser game. */
export function phaserKit(game: Phaser.Game, deps: Partial<KitDeps> = {}): ScenarioKit {
  return makeKit({
    canvas: () => game.canvas,
    busy: () => phaserBusy(game),
    point: phaserPoint,
    ...deps,
  });
}
