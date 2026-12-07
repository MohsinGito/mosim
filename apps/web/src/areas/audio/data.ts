/**
 * The Audio tab's live data: events and buses (with the edit loop's latest value, so sliders
 * don't jump back while the file is being written), the audio files in the index, and patching.
 */
import type { JsonObject, PatchOp } from "@mosim/runtime";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useJsonFile } from "@/data/files";
import { useContent, useProject, useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import { useApp } from "@/stores/app";
import { patchContent } from "../play/link";
import { BUSES_FILE, type Bus, EVENTS_FILE, readBuses, readEvents, type SoundEvent } from "./model";

/** A content file kept in sync with disk and with our own patches. */
function useDoc(content: string, file: string) {
  const projectId = useProjectId();
  const disk = useJsonFile(`${content}/${file}`);
  const [local, setLocal] = useState<{ at: number; value: JsonObject } | null>(null);
  // Our own patch result shows until disk catches up (or an outside change arrives later).
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new disk read clears it
  useEffect(() => {
    if (!local) return;
    const same = JSON.stringify(disk.data) === JSON.stringify(local.value);
    if (same || Date.now() - local.at > 1500) setLocal(null);
  }, [disk.data]);
  const value = local?.value ?? disk.data;

  const patch = async (ops: PatchOp[], label: string, group?: string) => {
    if (!projectId || ops.length === 0) return;
    try {
      const doc = await patchContent(projectId, file, ops, label, group);
      setLocal({ at: Date.now(), value: doc.value as JsonObject });
    } catch (e) {
      toast.error(`Couldn't change ${file}`, { description: (e as Error).message });
    }
  };
  return { value, error: disk.error, loading: disk.loading, patch };
}

export function useAudio() {
  const project = useProject();
  const projectId = useProjectId();
  const content = project?.config.content ?? "mosim";
  const audioDir = project?.config.assets.audio ?? "public/assets/audio";
  const events = useDoc(content, EVENTS_FILE);
  const buses = useDoc(content, BUSES_FILE);
  const assets = useRpc("index.assets", projectId ? { project: projectId } : null);
  const items = useContent();

  const eventList = useMemo(() => readEvents(events.value), [events.value]);
  const busList = useMemo(() => readBuses(buses.value), [buses.value]);
  const busMap = useMemo(() => new Map<string, Bus>(busList), [busList]);
  const files = useMemo(() => (assets.data ?? []).filter((a) => a.kind === "audio"), [assets.data]);
  const existing = useMemo(() => new Set(files.map((f) => f.path)), [files]);
  /** How many places in code play each event. */
  const played = useMemo(
    () =>
      new Map(
        (items ?? []).filter((i) => i.kind === "sound").map((i) => [i.id, i.codeUses] as const),
      ),
    [items],
  );

  return {
    projectId,
    content,
    audioDir,
    events,
    buses,
    eventList,
    eventMap: useMemo(() => new Map<string, SoundEvent>(eventList), [eventList]),
    busList,
    busMap,
    files,
    filesLoading: assets.isLoading,
    existing,
    played,
  };
}

export type AudioData = ReturnType<typeof useAudio>;

/** A fresh undo group id: one per gesture (a slider drag, one rename). */
export function newGroup(what: string): string {
  return `audio:${what}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Opens a sound (or, with `null`, closes it) over Play, keeping the rest of the route. */
export function useOpenSound(): (id: string | null) => void {
  const navigate = useApp((s) => s.navigate);
  return (id) => {
    const { route } = useApp.getState();
    const { sound: _, ...rest } = route.params;
    navigate(
      "play",
      route.area === "play" ? route.path : [],
      id ? { ...rest, bottom: "audio", sound: id } : rest,
    );
  };
}
