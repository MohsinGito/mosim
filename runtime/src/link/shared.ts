/**
 * What the dev link does the same way in every engine (doc 29, doc 30): it finds the Scenario
 * files in `.mosim/scenarios/` and the game's own content files, passes on a content file saved
 * on disk, and hands every change to the game's own content loader.
 */

import info from "virtual:mosim-link";
import { contentFromFiles, isOwned } from "../core/content";
import type { Json } from "../core/json";
import type { ContentStore } from "../core/store";
import { FILE_EVENT } from "../core/store";
import type { ActionModule } from "./actions";
import type { ScenarioModule } from "./scenarios";

// Scenarios live in Mosim's folder, never in the game's code (doc 29).
export const scenarioFiles = import.meta.glob<ScenarioModule>(
  "/.mosim/scenarios/**/*.scenario.{ts,tsx,js,mjs}",
);

// Actions too: buttons the user clicks in Play › Actions.
export const actionFiles = import.meta.glob<ActionModule>(
  "/.mosim/actions/**/*.action.{ts,tsx,js,mjs}",
);

// The game's content files, by path from its root (the same files its own loader reads).
export const content = contentFromFiles(
  import.meta.glob<Json>(
    [
      "/**/*.screen.json",
      "/**/*.actor.json",
      "/**/*.feel.json",
      "/**/*.tuning.json",
      "/**/theme.json",
      "!**/node_modules/**",
      "!**/dist/**",
      "!**/public/**",
      "!**/.mosim/**",
    ],
    { eager: true, import: "default" },
  ),
  // A file shown alone draws its images before the game has loaded any.
  { assets: info.assets },
);

// A content file saved on disk (the Vite plugin sends it instead of reloading the page).
import.meta.hot?.on("mosim:reload", (data) => {
  window.dispatchEvent(new CustomEvent("mosim:reload", { detail: data }));
});

const query = new URLSearchParams(location.search);

/** `?mosim=`: what Scene view asked this page to show (`layout`, `actor`, `scene`), if anything. */
export const mode = query.get("mosim");
/** `?scene=`: the scene file Scene view asked for. */
export const sceneId = query.get("scene") ?? "";

/** Whether the page shows one of the game's own screens or actors alone, on Mosim's stage. */
export const alone =
  (mode === "layout" || mode === "actor") &&
  content.paths[`${mode}:${query.get("id") ?? ""}`] !== undefined;

/** What the game's own loader built follows every change to its files (edit, undo, save). */
export function forwardFiles(store: ContentStore): void {
  store.onChange((files) => {
    for (const file of files) {
      if (!isOwned(file)) continue;
      const json = structuredClone(store.fileJson(file) ?? null);
      window.dispatchEvent(new CustomEvent(FILE_EVENT, { detail: { file, json } }));
    }
  });
}

/** Runs `start` once the page has loaded (a WebGL canvas made while it still parses can fail). */
export function whenLoaded(start: () => void): void {
  if (document.readyState === "complete") start();
  else addEventListener("load", start, { once: true });
}

/** A full-page element over the game, for Mosim's own stage. */
export function stageElement(): HTMLDivElement {
  const parent = document.createElement("div");
  parent.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:#1b1d24";
  document.body.appendChild(parent);
  return parent;
}
