/**
 * `@mosim/runtime/phaser`: Mosim content in Phaser games (doc 04).
 *
 * ```ts
 * import { mosim } from "@mosim/runtime/phaser";
 * import content from "virtual:mosim";
 * new Phaser.Game({ ...config, plugins: { global: [mosim.plugin(content)] } });
 * // in a scene
 * const shop = this.mosim.ui.open("shop", { title: "Shop" });
 * shop.on("buy", () => purchase());
 * this.mosim.moment("chest.open", { at: chest });
 * ```
 */
import type Phaser from "phaser";
import type { Content } from "../core/content";
import type { RuntimeOptions } from "../core/runtime";
import { GLOBAL_KEY, MosimGame } from "./plugin";

export type { TextureRef } from "./assets";
export { loadSheets } from "./assets";
export type {} from "./augment";
export type { BehaviorInfo, SettingDef, SettingDefs } from "./behavior";
export { Behavior, behaviorsOf } from "./behavior";
export type { At, MomentCtx } from "./feel";
export { FeelPlayer } from "./feel";
export { MosimGame, MosimScene, StageScene } from "./plugin";
export { RIG_BEAT, RIG_SIGNAL, RigSprite, rigOf } from "./rig";
export { LayoutHandle, UiLayer } from "./ui";
export { buildActor, buildNode, findNode, loadScene, SceneHandle } from "./world";

export const mosim = {
  /** The global plugin entry for `plugins: { global: [...] }` in the game config. */
  plugin(content: Content, options: RuntimeOptions = {}): Phaser.Types.Core.PluginObjectItem {
    return { key: GLOBAL_KEY, plugin: MosimGame, start: true, data: { content, options } };
  },
};
