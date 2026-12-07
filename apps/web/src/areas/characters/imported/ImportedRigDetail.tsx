import type { JsonObject } from "@mosim/runtime";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { CharacterEntry } from "@/generated/CharacterEntry";
import { Badge, EmptyState, Skeleton, Tooltip } from "@/kit";
import { useApp } from "@/stores/app";
import { ImportedRigPlayer, type ImportedRigSettings } from "./ImportedRigPlayer";
import { characterSource, useImportedRig } from "./load";

const SAVE_DELAY = 400;

function settingsOf(data: JsonObject): ImportedRigSettings {
  const out: ImportedRigSettings = {};
  if (Array.isArray(data.wear)) out.wear = data.wear as string[];
  if (data.physics && typeof data.physics === "object")
    out.physics = data.physics as ImportedRigSettings["physics"] & object;
  if (Array.isArray(data.clips)) out.clips = data.clips as ImportedRigSettings["clips"] & object;
  return out;
}

/**
 * A imported rig character in the project (a demo once added): plays from its own folder, and saves
 * the dress, move edits and dangle feel to its character.json. Never used in game.
 */
export function ImportedRigDetail({ entry }: { entry: CharacterEntry }) {
  const project = useProjectId();
  const data = (entry.data ?? {}) as JsonObject;
  const select = useApp((s) => s.select);
  const demoId = typeof data.demo === "string" ? data.demo : null;
  const demos = useRpc("demo.list", project && demoId ? { project } : null);
  const demo = demos.data?.find((d) => d.id === demoId);
  const source = useMemo(
    () =>
      project
        ? characterSource(
            project,
            entry.id,
            typeof data.source === "string" ? data.source : undefined,
          )
        : null,
    [project, entry.id, data.source],
  );
  const { loaded, error } = useImportedRig(source);

  // Edits show at once and are written shortly after; the file catches up through the topic.
  const [settings, setSettings] = useState<ImportedRigSettings>(() => settingsOf(data));
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(data);
  latest.current = data;
  useEffect(
    () => () => {
      if (pending.current) clearTimeout(pending.current);
    },
    [],
  );
  const onSettings = (next: ImportedRigSettings) => {
    setSettings(next);
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      pending.current = null;
      if (!project) return;
      const out: JsonObject = { ...latest.current };
      delete out.wear;
      delete out.physics;
      delete out.clips;
      if (next.wear) out.wear = next.wear;
      if (next.physics && Object.keys(next.physics).length) out.physics = next.physics;
      if (next.clips?.length) out.clips = next.clips as unknown as JsonObject[];
      rpc("character.save", { project, id: entry.id, data: out }).catch((e: Error) =>
        toast.error(e.message),
      );
    }, SAVE_DELAY);
  };

  useEffect(() => {
    select({ ref: `character:${entry.id}`, label: String(data.name ?? entry.id) });
  }, [entry.id, data.name, select]);

  if (error) {
    return (
      <EmptyState art="figure" title="Couldn't read this character" compact>
        {error}. Its rig.json, rig.atlas or images/ may have moved; add the demo again from Demos.
      </EmptyState>
    );
  }
  if (!loaded || !source || (demoId && demos.isPending)) {
    return (
      <div className="grid flex-1 place-items-center p-10 text-sm text-muted">
        <div className="grid w-72 gap-2 text-center">
          Loading {String(data.name ?? entry.id)}…
          <Skeleton lines={3} />
        </div>
      </div>
    );
  }
  return (
    <ImportedRigPlayer
      key={source.key}
      source={source}
      loaded={loaded}
      {...(demo ? { looks: demo.looks } : {})}
      settings={settings}
      onSettings={onSettings}
      badge={
        <Tooltip content="Demo characters show what Mosim's animation can do and stay out of games. Make your own character to use in game.">
          <span>
            <Badge tone="iris">{demo ? `Demo · ${demo.name}` : "Demo"} · not for games</Badge>
          </span>
        </Tooltip>
      }
    />
  );
}
