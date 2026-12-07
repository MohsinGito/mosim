import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { app, type Rectangle, screen } from "electron";

/** One window to reopen at launch: its project folder (`null`: none) and where it was. */
export interface SavedWindow {
  project: string | null;
  bounds?: Rectangle;
}

function file(): string {
  return path.join(app.getPath("userData"), "windows.json");
}

/** The windows open when Mosim last quit, or `undefined` before the first save. */
export function loadWindows(): SavedWindow[] | undefined {
  try {
    const data = JSON.parse(readFileSync(file(), "utf8")) as { windows?: unknown };
    if (!Array.isArray(data.windows)) return undefined;
    return data.windows.flatMap((w): SavedWindow[] => {
      if (typeof w !== "object" || w === null) return [];
      const { project, bounds } = w as { project?: unknown; bounds?: unknown };
      const saved: SavedWindow = { project: typeof project === "string" ? project : null };
      if (isRect(bounds) && onScreen(bounds)) saved.bounds = bounds;
      return [saved];
    });
  } catch {
    return undefined;
  }
}

export function saveWindows(windows: SavedWindow[]) {
  try {
    writeFileSync(file(), JSON.stringify({ windows }, null, 2));
  } catch (error) {
    console.warn("[windows] could not save", error);
  }
}

function isRect(value: unknown): value is Rectangle {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return ["x", "y", "width", "height"].every((k) => typeof r[k] === "number");
}

/** A display (now) still shows part of the window: monitors come and go between launches. */
function onScreen(b: Rectangle): boolean {
  return screen.getAllDisplays().some(({ workArea: a }) => {
    return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + 48 > a.y;
  });
}
