import type { ArtRequest } from "@/generated/ArtRequest";
import type { SessionRecord } from "@/generated/SessionRecord";

/** Where an art helper is: drawing now, waiting on the user, done, or ended without finishing. */
export type HelperState = "drawing" | "waiting" | "done" | "stopped" | "failed";

export function helperState(r: SessionRecord): HelperState {
  switch (r.status) {
    case "running":
    case "checking":
      return "drawing";
    case "waiting":
      return "waiting";
    case "done":
      return "done";
    case "failed":
      return "failed";
    default:
      return "stopped";
  }
}

/**
 * The agents a session started (`mosim art start` sets `spawnedBy`), and the ones those
 * started, oldest first. Removed ones are left out.
 */
export function helpersOf(sessions: SessionRecord[], id: string): SessionRecord[] {
  const out: SessionRecord[] = [];
  const parents = [id];
  for (let i = 0; i < parents.length; i++)
    for (const s of sessions)
      if (s.spawnedBy === parents[i] && !s.removed && !parents.includes(s.id)) {
        out.push(s);
        parents.push(s.id);
      }
  return out.sort((a, b) => a.started - b.started);
}

/** The art version a helper draws: its task says where to save (`results/v<n>/`). */
export function helperVersion(r: SessionRecord): number | null {
  const m = /results\/v(\d+)\//.exec(r.task ?? "");
  return m ? Number(m[1]) : null;
}

/** One picture an art helper made. */
export interface HelperPicture {
  helper: string;
  /** The art request that made it (opens it in the image viewer). */
  request: string;
  path: string;
}

/**
 * The pictures each art helper made, in the order the helpers started: the images of the version
 * its task names (the newest when it names none), as they land in the folder.
 */
export function helperPictures(helpers: SessionRecord[], arts: ArtRequest[]): HelperPicture[] {
  const out: HelperPicture[] = [];
  for (const h of helpers) {
    const req = h.item ? arts.find((a) => a.id === h.item) : undefined;
    if (!req) continue;
    const want = helperVersion(h);
    const version = want === null ? req.versions[0] : req.versions.find((v) => v.version === want);
    for (const path of version?.images ?? []) out.push({ helper: h.id, request: req.id, path });
  }
  return out;
}
