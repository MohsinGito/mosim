/**
 * This game's content: the screens, actors and effects kept as files so a person can open and
 * tweak each one by hand. The files live anywhere in the game's source; the file name is the id.
 *
 * ```ts
 * import { content } from "./content-loader";
 * content.attach({ renderer, scene, camera });                // once
 * const shop = content.screen("shop", { coins: 120 });        // shop.screen.json
 * shop.on("buy", () => buy());
 * const hero = content.actor("hero");                         // hero.actor.json
 * scene.add(hero);
 * content.feel("crit", hero, { amount: 25 });                 // crit.feel.json
 * const player = content.config("player");                    // player.tuning.json's values
 * ```
 *
 * The game owns this folder: nothing here imports from outside it, and it needs only Three.js.
 */
import { ContentLoader } from "./three/loader";

export type { DomLayout } from "./dom/ui";
export type { At } from "./three/feel";
export type { View } from "./three/loader";
export { ContentLoader } from "./three/loader";

export const content = new ContentLoader(
  import.meta.glob(
    [
      "/**/*.screen.json",
      "/**/*.actor.json",
      "/**/*.feel.json",
      "/**/*.tuning.json",
      "/**/theme.json",
      "/**/kit/{colors,texts,fonts,sizes}.json",
      "/**/kit/slices/**/*.slice.json",
      "!**/node_modules/**",
      "!**/dist/**",
      "!**/public/**",
      "!**/.mosim/**",
    ],
    { eager: true, import: "default" },
  ),
);
