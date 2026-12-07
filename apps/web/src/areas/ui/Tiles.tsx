import type { JsonObject } from "@mosim/runtime";
import { expandStates } from "@mosim/runtime";
import { useMemo } from "react";
import { useJsonFiles } from "@/data/files";
import { useContent, useKit, useProject, useProjectId, useThumbs } from "@/data/project";
import type { Device } from "@/generated/Device";
import type { ItemSummary } from "@/generated/ItemSummary";
import { Skeleton } from "@/kit";
import { fileUrl } from "@/lib/core";
import { Preview } from "./Preview";

/** Shared data for tiles: layouts, states, kit components, and the tile renderer. */
export function useTileData(layouts: ItemSummary[]) {
  const all = useContent();
  const contentDir = useProject()?.config.content ?? "mosim";
  const layoutFiles = useJsonFiles(useMemo(() => layouts.map((l) => l.path), [layouts]));
  // A game's own screen (`<id>.screen.json`, doc 30) carries its states; a layout in the
  // content folder has them beside it.
  const statePaths = useMemo(
    () =>
      layouts
        .filter((l) => l.path.endsWith(".layout.json"))
        .map((l) => l.path.replace(/\.layout\.json$/, ".states.json")),
    [layouts],
  );
  const stateFiles = useJsonFiles(statePaths);
  const componentFiles = useJsonFiles(
    useMemo(
      () =>
        (all ?? [])
          // A game's own actors (doc 30) can be placed in its screens.
          .filter(
            (i) =>
              i.kind === "component" ||
              (i.kind === "actor" && !i.path.startsWith(`${contentDir}/`)),
          )
          .map((i) => i.path),
      [all, contentDir],
    ),
  );
  const components = useMemo(() => {
    const out: Record<string, JsonObject> = {};
    for (const [path, json] of Object.entries(componentFiles)) {
      const name = path.split("/").pop()?.replace(".actor.json", "");
      if (name) out[name] = json;
    }
    return out;
  }, [componentFiles]);
  const expanded = useMemo(() => {
    const out: Record<string, Record<string, JsonObject>> = {};
    for (const l of layouts) {
      const file = l.path.endsWith(".layout.json")
        ? stateFiles[l.path.replace(/\.layout\.json$/, ".states.json")]
        : (layoutFiles[l.path]?.states as JsonObject | undefined);
      out[l.id] = expandStates(file) as Record<string, JsonObject>;
    }
    return out;
  }, [layouts, stateFiles, layoutFiles]);
  const byId = useMemo(() => {
    const out: Record<string, JsonObject | undefined> = {};
    for (const l of layouts) out[l.id] = layoutFiles[l.path];
    return out;
  }, [layouts, layoutFiles]);
  return { layouts: byId, states: expanded, components };
}

export type TileData = ReturnType<typeof useTileData>;

/** A real render when the gallery has one; else the schematic preview from the same engine. */
export function TileImage({
  id,
  state,
  device,
  data,
  height,
  fill = false,
}: {
  id: string;
  state: string;
  device: Device;
  data: TileData;
  height: number;
  /** Fit inside the parent box (a content tile) instead of a fixed height. */
  fill?: boolean;
}) {
  const projectId = useProjectId();
  const project = useProject();
  const thumbs = useThumbs();
  const kit = useKit() as JsonObject | undefined;
  const key = `${id}@${state}.${device.id}`;
  const at = thumbs?.shots[key];
  if (projectId && thumbs && at !== undefined) {
    const url = fileUrl(projectId, `${thumbs.dir}/${key}.png`);
    return (
      <img
        src={`${url}${url.includes("?") ? "&" : "?"}t=${at}`}
        alt={`${id} · ${state} on ${device.name}`}
        className={
          fill
            ? "absolute inset-0 size-full object-contain"
            : "max-h-full max-w-full rounded-[var(--radius-small)] object-contain shadow-raised"
        }
        style={fill ? undefined : { height }}
        draggable={false}
      />
    );
  }
  const root = data.layouts[id]?.root as JsonObject | undefined;
  if (!root || !project || !projectId) return <Skeleton lines={2} className="p-0" />;
  return (
    <div className="pointer-events-none">
      <Preview
        project={projectId}
        root={root}
        state={data.states[id]?.[state] ?? {}}
        tokens={kit ?? {}}
        slices={(kit?.slices as JsonObject | undefined) ?? {}}
        components={data.components}
        design={project.config.design}
        device={device}
        imagesDir={project.config.assets.images}
        issues={new Set()}
        selected={null}
        onSelect={() => {}}
        height={height}
      />
    </div>
  );
}
