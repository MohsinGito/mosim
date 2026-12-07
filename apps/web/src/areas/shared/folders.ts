/**
 * Folders for Play's bottom tabs (Content, Audio, Images): items sit in the folders their files
 * (or, for sounds, their dotted names) are in, and the panel opens one folder at a time.
 */

/** A folder inside the open one: its name and how many items are in it (at any depth). */
export interface FolderEntry {
  name: string;
  count: number;
}

/** The directory parts of a file path (`a/b/c.json` → `["a", "b"]`). */
export function dirParts(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts;
}

/** The longest leading run of parts every list shares. */
export function commonParts(lists: readonly (readonly string[])[]): string[] {
  const [first, ...rest] = lists;
  if (!first) return [];
  let n = first.length;
  for (const l of rest) {
    let i = 0;
    while (i < n && i < l.length && l[i] === first[i]) i++;
    n = i;
  }
  return first.slice(0, n);
}

/**
 * Each item's folder below the folder they all share: the shared part (`.mosim/content/actors`) is
 * the top, so only the folders the game made inside it show.
 */
export function relativeDirs<T>(items: readonly T[], pathOf: (t: T) => string): Map<T, string[]> {
  const dirs = items.map((i) => dirParts(pathOf(i)));
  const top = commonParts(dirs).length;
  return new Map(items.map((i, n) => [i, (dirs[n] ?? []).slice(top)]));
}

/** A sound's folders from its dotted name: `ui.menu.open` → `["ui", "menu"]`. */
export function soundDirs(id: string): string[] {
  const parts = id.split(".");
  parts.pop();
  return parts;
}

/**
 * What one folder shows: the folders right inside it (sorted, with item counts) and the items
 * directly in it.
 */
export function openFolder<T>(
  items: readonly T[],
  dirOf: (t: T) => readonly string[],
  at: readonly string[],
): { folders: FolderEntry[]; items: T[] } {
  const counts = new Map<string, number>();
  const here: T[] = [];
  for (const i of items) {
    const d = dirOf(i);
    if (d.length < at.length || at.some((p, n) => d[n] !== p)) continue;
    const next = d[at.length];
    if (next === undefined) here.push(i);
    else counts.set(next, (counts.get(next) ?? 0) + 1);
  }
  const folders = [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { folders, items: here };
}

/** Whether the folder `at` still exists among the items (else the panel goes back to the top). */
export function folderExists<T>(
  items: readonly T[],
  dirOf: (t: T) => readonly string[],
  at: readonly string[],
): boolean {
  return at.length === 0 || items.some((i) => at.every((p, n) => dirOf(i)[n] === p));
}
