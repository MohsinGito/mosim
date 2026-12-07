/**
 * `@mosim/runtime/three`: Mosim content in Three.js games (doc 04).
 *
 * ```ts
 * import { mosim } from "@mosim/runtime/three";
 * import content from "virtual:mosim";
 * const m = mosim.create(content, { renderer, scene, camera, uiRoot });
 * m.scene.load("arena");
 * const hud = m.ui.open("hud", { gems: 10 });
 * m.moment("hit", { at: enemy.position });
 * m.run((dt) => game.update(dt)); // or call m.update(dt) from your own loop
 * ```
 */
import type { Content } from "../core/content";
import type { MosimRuntime } from "../core/runtime";
import type { ThreeOptions } from "./game";
import { MosimThree } from "./game";

export type { At, FeelView, MomentCtx } from "./feel";
export { FeelPlayer } from "./feel";
export type { RendererLike, ThreeOptions } from "./game";
export { MosimThree } from "./game";
export type { TweenSpec } from "./loop";
export { Loop } from "./loop";
export { rigHolder, rigOf } from "./rig";
export { SoundPlayer } from "./sound";
export { ensureLight, frame, Stage } from "./stage";
export type { MosimUserData, NodeOrigin, WorldCtx } from "./world";
export {
  applyTransform,
  buildActor,
  buildNode,
  findByOrigin,
  findNode,
  loadScene,
  SceneHandle,
} from "./world";

export const mosim = {
  /** Wraps a Three.js game: scene files, actors, DOM UI, moments, sound and the live link. */
  create(content: Content | MosimRuntime, options: ThreeOptions): MosimThree {
    return new MosimThree(content, options);
  },
};
