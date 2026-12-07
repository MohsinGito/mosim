/**
 * The numbers a game is tuned by, in its own `<id>.tuning.json` files (doc 18, doc 30): the
 * content loader's `config(id)`. Built on `Config`, so a value Mosim changes (a slider, a preset,
 * a save) reaches the same live object the game holds.
 */

import { Config } from "./config";
import { classify } from "./content";
import type { ContentStore } from "./store";

/** A `Config` over the store's tuning files, re-read in place whenever one of them changes. */
export function tuningFor(store: ContentStore): Config {
  const config = new Config(
    () => store.content.configs,
    (m, d) => store.warn(m, d),
  );
  store.onChange((files) => {
    const ids = files.flatMap((f) => {
      const slot = classify(f);
      return slot?.kind === "config" && "id" in slot ? [slot.id] : [];
    });
    if (ids.length > 0) config.reload(ids);
  });
  return config;
}
