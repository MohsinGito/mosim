import type { EditDoc } from "@/generated/EditDoc";
import { fileUrl } from "@/lib/core";
import type { Lut } from "../compositor";
import { allClips } from "../ops";
import { parseCube } from "./use";

/* Color tables (`.cube` files) the edit's effects read, fetched and read once per file. */

const loaded = new Map<string, Promise<Lut | null>>();

/** Every color table file the edit's effects name. */
export function lutFiles(doc: EditDoc): string[] {
  const out = new Set<string>();
  for (const c of allClips(doc)) for (const e of c.effects) if (e.file) out.add(e.file);
  return [...out];
}

/** A color table by its project path (`null` if it can't be read). */
export function loadLut(project: string, path: string): Promise<Lut | null> {
  const k = `${project}|${path}`;
  let p = loaded.get(k);
  if (!p) {
    p = fetch(fileUrl(project, path))
      .then((r) => (r.ok ? r.text() : null))
      .then((text) => (text ? parseCube(text, path) : null))
      .catch(() => null);
    loaded.set(k, p);
  }
  return p;
}

/** The edit's color tables that could be read. */
export async function lutsOf(project: string, doc: EditDoc): Promise<Lut[]> {
  const all = await Promise.all(lutFiles(doc).map((f) => loadLut(project, f)));
  return all.filter((l): l is Lut => !!l);
}
