import type { DesignState } from "@/generated/DesignState";
import type { IntakeJob } from "@/generated/IntakeJob";
import type { NeededTool } from "@/generated/NeededTool";
import type { Source } from "@/generated/Source";

const WORKING: IntakeJob["status"][] = ["running", "checking"];

export function isWorking(job: IntakeJob): boolean {
  return WORKING.includes(job.status);
}

/** The board session is at work (not done, waiting on the user, or stopped). */
export function boardDrawing(design: DesignState | undefined): boolean {
  const status = design?.boardJob?.status;
  return status === "running" || status === "checking";
}

/** What was brought decides the next step (doc 24): a game is studied; only an idea can be
 * matched with games like it or go straight to Design; the user's own docs are our game. */
export type BringNext = "study" | "idea" | "docs";

/** A folder was brought: it may be a game to copy in as ours rather than study. */
export function canCopy(sources: Pick<Source, "kind">[]): boolean {
  return sources.some((s) => s.kind === "folder");
}

/** How a source's read went, in a few words, and whether it needs attention. */
export function sourceStatus(source: Source): {
  label: string;
  tone: "ok" | "bad" | "warn" | "busy";
} {
  if (!source.scanned) return { label: "reading", tone: "busy" };
  const failed = source.steps.find((s) => s.status === "failed");
  if (failed) return { label: failed.detail ?? `${failed.name} failed`, tone: "bad" };
  const waiting = source.steps.find((s) => s.status !== "ok" && s.needs.length > 0);
  if (waiting) return { label: `waiting for ${waiting.needs.join(" and ")}`, tone: "warn" };
  // Nothing is decoded up front: the agent opens it and decodes what it needs (`mosim ref decode`).
  if (source.steps.length === 0 && source.kind !== "idea") {
    return { label: source.path ? "for the agent" : "in .mosim", tone: "ok" };
  }
  if (source.digests.length === 0 && source.kind !== "image") {
    return { label: "decoded, nothing to read", tone: "warn" };
  }
  return { label: "decoded", tone: "ok" };
}

const KIND: Record<Source["kind"], string> = {
  idea: "Idea",
  doc: "Doc",
  image: "Image",
  video: "Video",
  link: "Link",
  app: "App",
  folder: "Folder",
  other: "File",
};

/** `Google Play · com.x.y`, `Doc · 12 sections`. */
export function sourceKind(source: Source): string {
  if (source.kind === "link") {
    const kind = { store: "Store page", video: "Video", wiki: "Wiki", web: "Web page" }[
      source.link ?? "web"
    ];
    return `${kind} · ${source.origin.replace(/^https?:\/\/(www\.)?/, "").slice(0, 48)}`;
  }
  const parts = [KIND[source.kind]];
  if (source.engine) parts.push(source.engine);
  // A folder's summary (`183907 files`) until it is decoded.
  const summary = source.kind === "folder" ? source.findings[0]?.lines[0] : undefined;
  if (summary && source.digests.length === 0) parts.push(summary);
  if (source.digests.length > 0 && source.kind !== "idea") {
    parts.push(`${source.digests.length} section${source.digests.length === 1 ? "" : "s"}`);
  }
  return parts.join(" · ");
}

/** `about 60 MB`, `about 1.2 GB`. */
export function mb(size: number): string {
  return size >= 1000 ? `about ${(size / 1000).toFixed(1)} GB` : `about ${size} MB`;
}

/** What "Install all" downloads: the tools Mosim can install that aren't installing yet. */
export function installableSize(tools: NeededTool[]): number {
  return tools.filter((t) => t.auto && !t.installing).reduce((n, t) => n + t.sizeMb, 0);
}
