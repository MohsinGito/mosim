/**
 * `@mosim/runtime/dom`: Mosim layouts as DOM elements over the game's canvas (Three games, or
 * any game that draws its UI in the page).
 *
 * ```ts
 * import { createUi } from "@mosim/runtime/dom";
 * import content from "virtual:mosim";
 * const ui = createUi(content, document.getElementById("ui")!);
 * ui.open("hud", { gems: 10 }).on("shop", () => ui.open("shop", shopState));
 * ```
 */
import type { Content } from "../core/content";
import type { RuntimeOptions } from "../core/runtime";
import { MosimRuntime } from "../core/runtime";
import { ContentStore } from "../core/store";
import { DomUi } from "./ui";

export { coverOf, DomLayout, DomUi, layerIn } from "./ui";

/** Creates a DOM UI layer in `root` (an element covering the game canvas). */
export function createUi(
  content: Content | ContentStore,
  root: HTMLElement,
  options: RuntimeOptions = {},
): DomUi {
  return new DomUi(
    content instanceof ContentStore ? content : new MosimRuntime(content, options),
    root,
  );
}
