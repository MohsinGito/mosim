import type { Content } from "./content";
import type { JsonObject } from "./json";

const pending = new WeakMap<Content, Map<string, Promise<void>>>();

/** The rigs in `ids` (default: every rig) a build shipped as files and that aren't loaded yet. */
export function rigsToLoad(content: Content, ids?: readonly string[]): string[] {
  return (ids ?? Object.keys(content.rigUrls)).filter(
    (id) => content.rigUrls[id] !== undefined && content.rigs[id] === undefined,
  );
}

/**
 * Loads the rigs in `ids` (default: every rig) that a build shipped as their own files, so
 * characters can play them. Dev bundles rigs inline, so there it resolves at once.
 * `onLoaded` runs once per rig as it arrives; a failed rig rejects and can be asked for again.
 */
export function loadRigs(
  content: Content,
  ids?: readonly string[],
  onLoaded?: (id: string) => void,
): Promise<void> {
  let inFlight = pending.get(content);
  if (!inFlight) pending.set(content, (inFlight = new Map()));
  const map = inFlight;
  const one = (id: string): Promise<void> => {
    let p = map.get(id);
    if (!p) {
      p = fetch(content.rigUrls[id] as string)
        .then((res) => {
          if (!res.ok) throw new Error(`[mosim] rig "${id}": HTTP ${res.status}`);
          return res.json() as Promise<JsonObject>;
        })
        .then((rig) => {
          content.rigs[id] ??= rig;
        })
        .finally(() => map.delete(id));
      map.set(id, p);
    }
    return p.then(() => onLoaded?.(id));
  };
  return Promise.all(rigsToLoad(content, ids).map(one)).then(() => undefined);
}
