import { routeTabs } from "../shared/routeTabs";

/*
 * Animation's open tabs, per project: each character, reference rig or demo opened from the home
 * keeps a tab beside it (like Studio's), remembering the view it was last on (Scene, Animate…).
 * A tab's key is `<character id>`, `_ref/<source>/<rig>` or `_demos/<demo>`.
 */
export const useAnimTabs = routeTabs("mosim.animation.tabs");

/** The tab a route path belongs to; undefined on the home (lists, Demos gallery, requests). */
export function tabKey(path: readonly string[], ref: string, demos: string): string | undefined {
  const [id, a, b] = path;
  if (!id) return undefined;
  if (id === ref) return a && b ? `${ref}/${a}/${b}` : undefined;
  if (id === demos) return a ? `${demos}/${a}` : undefined;
  return id;
}
