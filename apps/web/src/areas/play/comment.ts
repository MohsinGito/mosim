import {
  type Box,
  likelyLines,
  likelyUnder,
  type Node,
  type Pt,
  placeWords,
  type Surface,
  whereOn,
} from "@/comments/model";
import type { Session } from "./link";
import { refOfFile } from "./refs";

/** Most items a comment on the game mentions besides what is open. */
const MAX_REFS = 4;

/** What a game frame shows, from its URL: the item open (`scene:level-2`), its state and device. */
export function frameTarget(src: string): {
  ref?: string;
  state?: string;
  device?: string;
} {
  let q: URLSearchParams;
  try {
    q = new URL(src, "http://localhost").searchParams;
  } catch {
    return {};
  }
  const mode = q.get("mosim");
  const id = q.get("id");
  const scene = q.get("scene");
  const scenario = q.get("scenario");
  const ref =
    mode === "scene" && scene
      ? `scene:${scene}`
      : mode === "actor" && id
        ? `actor:${id}`
        : mode === "layout" && id
          ? `ui:${id}`
          : scenario
            ? `scenario:${scenario}`
            : undefined;
  const state = q.get("state") ?? undefined;
  const device = q.get("device") ?? undefined;
  return {
    ...(ref ? { ref } : {}),
    ...(state ? { state } : {}),
    ...(device ? { device } : {}),
  };
}

/**
 * Comments on the game (doc 32, 33): Play's game, its Scene view of a scene, actor, screen or
 * Scenario. A comment says exactly what is open (each item's file follows from its ref), and the
 * few things the box is most likely on with the file or code line that made each; pictures show
 * the rest.
 */
export function frameSurface({
  src,
  title,
  size,
  scale,
  session,
  pause,
}: {
  src: string;
  title: string;
  /** The game's size in CSS pixels. */
  size: Pt;
  scale: number;
  session: Session | undefined;
  /** Pauses the game (its link's own pause). */
  pause?: () => void;
}): Surface {
  const target = frameTarget(src);
  return {
    label: target.ref ? `${title} of ${target.ref}` : title,
    key: [
      target.ref ?? `game:${session?.id ?? ""}:${session?.status?.scene ?? ""}`,
      target.state ? `@${target.state}` : "",
      target.device ? `~${target.device}` : "",
    ].join(""),
    freeze: () => {
      if (!session?.connected) return undefined;
      if (!session.status?.paused) pause?.();
      return {
        engine: session.engine,
        view: { width: size[0], height: size[1], unit: "CSS px, from the top-left, y down" },
        status: session.status,
        watches: session.watches,
        perf: session.perf,
        logs: session.logs,
        lint: session.lint,
        objects: session.tree.map((n) => ({ ...n, rect: session.rects[n.id] ?? null })),
      };
    },
    resolve: (_box, local) => {
      const k = scale || 1;
      const box: Box = {
        x: Math.round(local.x / k),
        y: Math.round(local.y / k),
        w: Math.round(local.w / k),
        h: Math.round(local.h / k),
      };
      const tree = (session?.tree ?? []) as Node[];
      const rects = session?.rects ?? {};
      const found = likelyUnder(tree, rects, box, size);
      const scene = session?.status?.scene;
      const shown = target.ref?.startsWith("scene:") ? undefined : scene;
      // The view's size is in the box's line.
      const view = [
        target.state ? `state \`${target.state}\`` : null,
        target.device ? `on ${target.device}` : null,
        shown ? `scene on screen \`scene:${shown}\`` : null,
      ]
        .filter(Boolean)
        .join(", ");
      const objects = !session?.connected
        ? ["What's under it: not measured (the game isn't linked to Mosim right now)."]
        : found.length
          ? ["Most likely on (and what made each):", ...likelyLines(found)]
          : Object.keys(rects).length
            ? ["No object the game reports is under it."]
            : ["What's under it: not measured (the game reports no object bounds here)."];
      const refs = [
        ...new Set(
          [
            target.ref,
            shown ? `scene:${shown}` : undefined,
            ...found
              .slice(0, 2)
              .map(({ node }) => ("file" in node.source ? refOfFile(node.source.file) : undefined)),
          ].filter((r): r is string => Boolean(r)),
        ),
      ].slice(0, MAX_REFS);
      const first = found[0]?.node;
      return {
        what: first ? first.name : placeWords(box, size),
        detail: [...(view ? [`View: ${view}.`] : []), `Where: ${whereOn(box, size)}.`, ...objects],
        refs,
      };
    },
  };
}
