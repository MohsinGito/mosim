/**
 * Feel `target` names (doc 03): `at` (whatever code passed), `camera`, `screen`, or a node name
 * inside `at`. A name that isn't there makes the layer play on `at` instead, which hides the
 * break, so the runtime reports it.
 */
import { fileOf } from "./content";
import type { JsonObject } from "./json";
import { str } from "./json";
import type { ContentStore } from "./store";

export const SPECIAL_TARGETS = new Set(["at", "camera", "screen"]);

/** Reports a feel layer whose target node isn't inside what the moment played on. */
export function missingTarget(runtime: ContentStore, feel: JsonObject, name: string): void {
  const id = str(feel.id) ?? str(feel.moment) ?? "?";
  runtime.warn(
    `feel "${id}" targets "${name}", but what moment("${str(feel.moment) ?? id}") played on has no node by that name`,
    {
      code: "feel.target",
      ref: `moment:${str(feel.moment) ?? id}`,
      node: name,
      file: fileOf(runtime.content, "feel", id),
    },
  );
}
