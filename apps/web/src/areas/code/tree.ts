/** The folders that hold `path` (`src`, `src/scenes` for `src/scenes/Level.ts`). */
export function parentFolders(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}
