/**
 * This game's content: the screens, actors and effects kept as files so a person can open and
 * tweak each one by hand. The files live anywhere in the game's source; the file name is the id.
 *
 * ```ts
 * import { content } from "./content-loader";
 * const shop = content.screen(this, "shop", { coins: 120 }); // shop.screen.json
 * shop.on("buy", () => this.buy());
 * const hero = content.actor(this, "hero", 200, 300);        // hero.actor.json
 * content.feel(this, "crit", hero, { amount: 25 });          // crit.feel.json
 * const player = content.config("player");                   // player.tuning.json's values
 * body.setVelocityX(player.run.speed);                         // read at the time of use
 * ```
 *
 * The game owns this folder: nothing here imports from outside it, and it needs only Phaser.
 */
import { ContentLoader } from "./phaser/loader";

export type { At } from "./phaser/feel";
export { ContentLoader } from "./phaser/loader";
export type { LayoutHandle } from "./phaser/ui";
export type { ActorObject, SceneHandle } from "./phaser/world";

export const content = new ContentLoader(
  import.meta.glob(
    [
      "/**/*.screen.json",
      "/**/*.actor.json",
      "/**/*.feel.json",
      "/**/*.tuning.json",
      "/**/*.scene.json",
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
