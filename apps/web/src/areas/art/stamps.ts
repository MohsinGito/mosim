import { useSyncExternalStore } from "react";
import { fileUrl } from "@/lib/core";

/** When an image was saved over, so its URL changes and the browser shows the new picture. */
const stamps = new Map<string, number>();
const listeners = new Set<() => void>();
let tick = 0;

export function touch(...paths: string[]) {
  for (const p of paths) stamps.set(p, Date.now());
  tick += 1;
  for (const l of listeners) l();
}

/** `fileUrl` for an art image, fresh after it was saved over. */
export function artUrl(project: string, path: string): string {
  const url = fileUrl(project, path);
  const at = stamps.get(path);
  return at ? `${url}${url.includes("?") ? "&" : "?"}v=${at}` : url;
}

/** Re-renders when an image is saved over. */
export function useArtStamps(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => tick,
  );
}
