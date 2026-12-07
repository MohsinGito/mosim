/** Content refs from the files the game reports (pure, so tests and comments can use them). */

/** Whether a content file name is one of the game's own (`/src/ui/shop.screen.json`). */
export function isOwnedFile(file: string): boolean {
  return file.startsWith("/");
}

/** The content ref for a node's file, for opening it in Scene view. */
export function refOfFile(file: string): string | undefined {
  if (isOwnedFile(file)) {
    const own = /([^/]+)\.(screen|actor)\.json$/.exec(file);
    return own ? `${own[2] === "screen" ? "ui" : "actor"}:${own[1]}` : undefined;
  }
  const m = /^(scenes|actors|ui)\/(.+?)\.(scene|actor|layout)\.json$/.exec(file);
  if (!m) return undefined;
  return m[1] === "scenes" ? `scene:${m[2]}` : m[1] === "actors" ? `actor:${m[2]}` : `ui:${m[2]}`;
}

/**
 * The ref a node drags into Ask Mosim as: a whole scene, actor or screen file as that item
 * (`actor:hero`), else the node itself (`node:<file>#<pointer>`, or `node:<code line>` when code
 * made it), which Mosim describes to the agent by where it is set.
 */
export function refOfNode(source: { file: string; pointer: string } | { code: string }): string {
  if ("code" in source) return `node:${source.code.replace(/^(.*:\d+):\d+$/, "$1")}`;
  const whole = source.pointer === "" || source.pointer === "/";
  return (whole && refOfFile(source.file)) || `node:${source.file}#${source.pointer}`;
}

/**
 * Where a new content file goes when the game has none of that id yet: beside the game's other
 * files of the kind (doc 30), else in `src/<folder>/`; in a game on the runtime, its place in
 * the content folder.
 */
export function newContentFile(
  kind: "ui" | "actor" | "component" | "moment",
  id: string,
  options: { runtime: boolean; paths: readonly string[] },
): string {
  if (options.runtime) {
    if (kind === "ui") return `ui/${id}.layout.json`;
    if (kind === "component") return `kit/components/${id}.actor.json`;
    return kind === "actor" ? `actors/${id}.actor.json` : `feel/${id}.feel.json`;
  }
  const suffix = kind === "ui" ? "screen" : kind === "moment" ? "feel" : "actor";
  const folder = kind === "ui" ? "ui" : kind === "moment" ? "feel" : "actors";
  const sibling = options.paths.find((p) => p.endsWith(`.${suffix}.json`));
  const dir = sibling ? sibling.slice(0, sibling.lastIndexOf("/")) : `src/${folder}`;
  return `/${dir}/${id}.${suffix}.json`;
}
