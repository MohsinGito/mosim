import { routeTabs } from "../shared/routeTabs";

/*
 * Directions' open tabs, per project: a recipe opens as a tab beside the home (like Animation's
 * and Studio's). A tab's key is `recipe:<direction>/<recipe>`.
 */
export const useDirectionsTabs = routeTabs("mosim.directions.tabs");

/** The tab a route path belongs to; undefined on the home. */
export function tabKey(path: readonly string[]): string | undefined {
  const [first, second] = path;
  return first && second ? `recipe:${first}/${second}` : undefined;
}

/** Where the home was last left (a direction), to come back to it. */
export const lastHome: { path: string[] } = { path: [] };
