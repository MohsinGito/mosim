import { useEffect } from "react";
import { useProjectId } from "@/data/project";
import { useApp } from "@/stores/app";
import { Directions } from "./Directions";
import { RecipePage } from "./RecipePage";
import { lastHome, tabKey, useDirectionsTabs } from "./tabs";

/**
 * Directions (area `directions`): how the game looks, moves, sounds and feels (`#/directions`,
 * `#/directions/<direction>`), a recipe opening as its own tab (`#/directions/<direction>/<recipe>`).
 */
export default function DirectionsArea() {
  const path = useApp((s) => s.route.path);
  const project = useProjectId();
  const [first, second] = path;
  const key = tabKey(path);
  const pathKey = path.join("/");
  // What's opened gets its tab; the home remembers where it was left.
  useEffect(() => {
    const p = pathKey ? pathKey.split("/") : [];
    if (key === undefined) lastHome.path = p;
    else if (project) useDirectionsTabs.getState().add(project, { key, path: p });
  }, [project, key, pathKey]);

  if (first && second) return <RecipePage recipe={`${first}/${second}`} />;
  return <Directions dir={first} />;
}
