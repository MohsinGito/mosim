/**
 * Play's view of the live link (doc 04/05): the sessions games report on `project/<id>/link`,
 * the edit state on `project/<id>/edits`, and helpers to build the game URL and talk to a game.
 */
import type {
  CodeProps,
  Json,
  JsonObject,
  LintIssue,
  MosimMessage,
  PatchOp,
  Rect,
  Take,
  TreeNode,
} from "@mosim/runtime";
import { getPointer } from "@mosim/runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import { rpc } from "@/data/core";
import {
  topics,
  useContent,
  useOpenProjectId,
  useProcs,
  useProject,
  useProjectId,
} from "@/data/project";
import { useRpc } from "@/data/queries";
import { useTopic } from "@/data/topics";
import type { Device } from "@/generated/Device";
import type { EditsState } from "@/generated/EditsState";
import type { LinkLog } from "@/generated/LinkLog";
import type { LinkState } from "@/generated/LinkState";
import { coreUrls } from "@/lib/core";
import { useApp } from "@/stores/app";

export { isOwnedFile, newContentFile, refOfFile } from "./refs";

import { newContentFile } from "./refs";

/** A session as Play reads it (the generated type keeps JSON values loose). */
export interface Session {
  id: string;
  connected: boolean;
  engine: string | null;
  mode: string | null;
  tree: TreeNode[];
  rects: Record<string, Rect>;
  lint: LintIssue[];
  logs: LinkLog[];
  perf: { fps: number; ms: number; draws?: number; mem?: number } | null;
  status: { scene?: string; layouts: string[]; paused: boolean; scenario?: string } | null;
  selected: string | null;
  tool: string | null;
  space: string | null;
  /** Situations the game can jump to (doc 18). */
  scenarios: { id: string; name: string }[];
  /** Live numbers the game reports (doc 18). */
  watches: Record<string, { value: number | string | boolean | null; unit?: string }>;
  /** The selected code-made object's properties (doc 25). */
  props: { id: string; info: CodeProps } | null;
  /** How the game took the last change (doc 25 Part E). */
  applied: Applied | null;
  /** The last take the game sent (doc 18, side by side); `at` is when Mosim got it. */
  take: (Take & { at: number }) | null;
  /** The last screenshot or clip saved to Studio from this game, or why it wasn't. */
  capture: {
    name: string;
    kind: "shot" | "clip";
    path?: string;
    error?: string;
    at: number;
  } | null;
}

/** A game's report after it applied a batch of changes (doc 25 Part E). */
export interface Applied {
  level: "now" | "rebuild" | "restart" | "reload";
  files: string[];
  count: number;
  /** When Mosim got it (Unix ms). */
  at: number;
}

export function useLink(): Session[] {
  const id = useOpenProjectId();
  const state = useTopic<LinkState>(id ? topics.part(id, "link") : null);
  return useMemo(() => (state?.sessions ?? []) as unknown as Session[], [state]);
}

export function useSession(name: string): Session | undefined {
  return useLink().find((s) => s.id === name);
}

export function useEdits(): EditsState | undefined {
  const id = useOpenProjectId();
  return useTopic<EditsState>(id ? topics.part(id, "edits") : null);
}

/** Sends a message to one game (or every game when `session` is undefined). */
export function sendLink(project: string, session: string | undefined, message: MosimMessage) {
  return rpc("link.send", {
    project,
    ...(session ? { session } : {}),
    message: message as unknown as Json as never,
  }).catch(() => undefined);
}

/** The WebSocket URL a game connects back on (loopback only; the runtime refuses others). */
export function linkUrl(project: string, session: string): string {
  const base = coreUrls.http.replace(/^http/, "ws").replace(/\/+$/, "");
  const q = new URLSearchParams({ project, session });
  if (coreUrls.token) q.set("token", coreUrls.token);
  return `${base}/link?${q.toString()}`;
}

/**
 * The game's dev server URL from `project.json` `run`, if any, on the port Mosim gave its run
 * (another one when the project's was taken).
 */
export function useDevUrl(): string | null {
  const project = useProject();
  const procs = useProcs();
  if (!project) return null;
  const runs = project.config.run;
  const name = runs.client ? "client" : Object.keys(runs)[0];
  const run = name ? runs[name] : undefined;
  if (!run) return null;
  const port = procs?.find((p) => p.name === name)?.port ?? run.port;
  return run.url ?? (port ? `http://localhost:${port}` : null);
}

export interface GameParams {
  mode: "game" | "scene" | "actor" | "layout";
  session: string;
  scene?: string;
  id?: string;
  state?: string;
  device?: string;
  safe?: [number, number, number, number];
  /** A screen's size on the stage (layout mode in Scene view). */
  frame?: [number, number];
  /** A Scenario to jump to (game mode). */
  scenario?: string;
  /** What the Scenario starts with ("Start with"). */
  inputs?: Record<string, unknown>;
  /** Scene view of a Scenario: silent, paused with the editor on once it has run. */
  edit?: boolean;
}

export function gameUrl(base: string, project: string, p: GameParams): string {
  const q = new URLSearchParams({ mosim: p.mode });
  if (p.scene) q.set("scene", p.scene);
  if (p.id) q.set("id", p.id);
  if (p.state) q.set("state", p.state);
  if (p.device) q.set("device", p.device);
  if (p.safe?.some((v) => v > 0)) q.set("safe", p.safe.join(","));
  if (p.frame) q.set("frame", p.frame.join(","));
  if (p.scenario) q.set("scenario", p.scenario);
  if (p.scenario && p.inputs) q.set("inputs", JSON.stringify(p.inputs));
  if (p.edit) q.set("edit", "1");
  q.set("mosimLink", linkUrl(project, p.session));
  return `${base}${base.includes("?") ? "&" : "?"}${q.toString()}`;
}

/**
 * Mosim's own stage (`stage.html`) showing a scene, actor or screen from its files: the same
 * query the game's page would get, without the game's dev server.
 */
export function stageUrl(project: string, p: GameParams): string {
  const page = gameUrl(`${location.origin}/stage.html`, project, p);
  const q = new URLSearchParams({ project, core: coreUrls.http });
  if (coreUrls.token) q.set("token", coreUrls.token);
  return `${page}&${q.toString()}`;
}

/**
 * Play's params (`device`, `land`, `safe`, `zoom`) whichever tab is open: the route's while Play
 * is open, else the ones Play was left with. The shared game is built from them.
 */
export function usePlayParams(): Record<string, string> {
  const route = useApp((s) => s.route);
  const last = useApp((s) => s.lastPaths.play?.params);
  return useMemo(
    () => (route.area === "play" ? route.params : (last ?? {})),
    [route.area, route.params, last],
  );
}

/** The device params ask for: a preset, or `custom` with w/h/dpr, turned when landscape. */
export function deviceFromParams(
  list: readonly Device[],
  params: Record<string, string>,
): Device | undefined {
  let d: Device | undefined;
  if (params.device === "custom") {
    d = {
      id: "custom",
      name: "Custom",
      width: Number(params.w) || 390,
      height: Number(params.h) || 844,
      dpr: Number(params.dpr) || 2,
      safe: [0, 0, 0, 0],
      kind: "phone",
    } as Device;
  } else d = list.find((x) => x.id === params.device) ?? list[0];
  return d ? orient(d, params.land === "1") : undefined;
}

/** A shared game's URL (session `game` or `scenario`) for a device, or null when there's nothing to run. */
export function sharedGameSrc(
  devUrl: string | null,
  project: string | null,
  device: Device | undefined,
  params: Record<string, string>,
  session = "game",
  scenario?: string | null,
  inputs?: Record<string, unknown>,
): string | null {
  if (!devUrl || !project || !device) return null;
  return gameUrl(devUrl, project, {
    mode: "game",
    session,
    device: device.id,
    ...(params.safe !== "0" ? { safe: device.safe } : {}),
    ...(scenario ? { scenario, ...(inputs ? { inputs } : {}) } : {}),
  });
}

/** A device turned to landscape (safe insets rotate with it). */
export function orient(d: Device, landscape: boolean): Device {
  if (!landscape || d.width > d.height) return d;
  const [t, r, b, l] = d.safe;
  return { ...d, width: d.height, height: d.width, safe: [l, t, r, b] };
}

/** A content file's JSON through the daemon (in-memory edits included), kept current. */
export function useContentFile(file: string | null): JsonObject | undefined {
  const project = useProjectId();
  const edits = useEdits();
  const client = useQueryClient();
  const q = useRpc("content.get", project && file ? { project, file } : null);
  // Every edit (ours, the canvas's, an agent's) bumps the edits topic.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the topic is the trigger
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ["content.get"] });
  }, [client, edits]);
  return q.data?.value as JsonObject | undefined;
}

export function nodeAt(file: JsonObject | undefined, pointer: string): JsonObject | undefined {
  const v = getPointer(file as Json | undefined, pointer);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : undefined;
}

/**
 * Applies ops to a content file: the game shows it at once, the file saves 150 ms later. A
 * `draft` (an edit in Play's Scene view) stays unsaved until Save; Reset puts it back.
 */
export function patchContent(
  project: string,
  file: string,
  ops: PatchOp[],
  label: string,
  group?: string,
  draft = false,
) {
  return rpc("content.patch", {
    project,
    file,
    ops: ops as unknown as never[],
    label,
    ...(group ? { group } : {}),
    ...(draft ? { draft } : {}),
  });
}

/**
 * What a scene-view target is, from a ref (`scene:frost-1`, `actor:chest`, `ui:shop`, or
 * `scenario:boss`: the game paused on a Scenario).
 */
export function targetOf(
  ref: string | undefined,
):
  | { mode: "scene"; id: string; file: string }
  | { mode: "actor"; id: string; file: string }
  | { mode: "layout"; id: string; file: string }
  | { mode: "scenario"; id: string }
  | undefined {
  if (!ref) return undefined;
  const [kind, id] = ref.split(":");
  if (!id) return undefined;
  if (kind === "scene") return { mode: "scene", id, file: `scenes/${id}.scene.json` };
  if (kind === "actor") return { mode: "actor", id, file: `actors/${id}.actor.json` };
  if (kind === "ui") return { mode: "layout", id, file: `ui/${id}.layout.json` };
  if (kind === "scenario") return { mode: "scenario", id };
  return undefined;
}

/**
 * The name edits and the live link use for a content file, from its path in the project: its
 * path inside the content folder, or, for one of the game's own content files (doc 30), `/` and
 * its path from the game's root.
 */
export function contentFile(path: string, contentDir: string): string {
  return path.startsWith(`${contentDir}/`) ? path.slice(contentDir.length + 1) : `/${path}`;
}

/**
 * How to name an item's file for edits: where the index found it, else (not made yet) where a
 * new one goes ([`newContentFile`]).
 */
export function useFileOf(): (kind: "ui" | "actor" | "component" | "moment", id: string) => string {
  const items = useContent();
  const project = useProject();
  const contentDir = project?.config.content ?? "mosim";
  const runtime = project?.runtime ?? false;
  return useCallback(
    (kind, id) => {
      const found = items?.find((i) => i.kind === kind && i.id === id);
      if (found) return contentFile(found.path, contentDir);
      const paths = (items ?? [])
        .filter((i) => !i.path.startsWith(`${contentDir}/`))
        .map((i) => i.path);
      return newContentFile(kind, id, { runtime, paths });
    },
    [items, contentDir, runtime],
  );
}
