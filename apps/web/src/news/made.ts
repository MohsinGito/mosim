/**
 * The things written into `files` (project-relative, a session's `touched`): one row per file or
 * folder, however many things it holds.
 */
export function madeIn<T extends { at?: string | undefined; under?: string | undefined }>(
  things: readonly T[],
  files: readonly string[],
): { thing: T; more: number }[] {
  const rows = new Map<string, { thing: T; more: number }>();
  for (const thing of things) {
    const at = thing.at;
    if (!at || !files.some((f) => (at.endsWith("/") ? f.startsWith(at) : f === at))) continue;
    const row = rows.get(at);
    if (!row) rows.set(at, { thing, more: 0 });
    // A Scenario and its chapters are one thing, named by the Scenario.
    else if (row.thing.under && !thing.under) row.thing = thing;
    else if (!thing.under) row.more += 1;
  }
  return [...rows.values()];
}
