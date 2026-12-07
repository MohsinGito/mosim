import type { ArtRequest } from "@/generated/ArtRequest";
import type { Job } from "../shared/JobDialog";

/**
 * The character a picture is animated as: the request's own for a character master
 * (`characters/<id>/master`), else the file's name (`seraphine.png` → `seraphine`).
 */
export function characterIdFor(req: ArtRequest, image: string): string {
  const own = /^characters\/([^/]+)\/master/.exec(req.id)?.[1];
  if (own) return own;
  const stem =
    image
      .split("/")
      .pop()
      ?.replace(/\.[^.]+$/, "") ?? req.id;
  return (
    stem
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "character"
  );
}

/** The newest image of a request, if any. */
export function cover(req: ArtRequest): string | undefined {
  return req.versions[0]?.images[0];
}

export function drawJob(req: ArtRequest): Job {
  return {
    section: "art",
    job: req.version > 1 ? "redraw" : "draw",
    title: `${req.version > 1 ? "Redraw" : "Draw"} ${req.title}`,
    task: `Get art request \`${req.id}\` v${req.version} drawn: check \`${req.path}\` and its references, send it to the art agent (\`mosim art start ${req.id} --wait\`), look at every image, redraw what is off, then use it.`,
    targets: [`art:${req.id}`, ...(req.slot.for ? [req.slot.for] : [])],
    attachments: [req.path, ...req.references],
    item: req.id,
  };
}
