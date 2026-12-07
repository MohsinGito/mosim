import { toast } from "sonner";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { rpc } from "@/data/core";
import { useProject, useProjectId } from "@/data/project";
import type { Zoom } from "../GameFrame";

/** Games running at once on the Devices tab; past this the machine is the limit. */
export const MAX_SHOWN = 6;

interface DevicesPrefs {
  /** Devices kept in the list but off the stage. */
  hidden: string[];
  /** Devices turned to landscape. */
  turned: string[];
  frame: boolean;
  safe: boolean;
  lint: boolean;
  zoom: Zoom;
  /** Bumped per device to reload its game (not saved). */
  nonce: Record<string, number>;
  set: (p: Partial<Omit<DevicesPrefs, "set" | "toggle" | "reload">>) => void;
  toggle: (key: "hidden" | "turned", id: string) => void;
  reload: (ids: string[]) => void;
}

const flip = (list: string[], id: string) =>
  list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

export const useDevicesView = create<DevicesPrefs>()(
  persist(
    (set) => ({
      hidden: [],
      turned: [],
      frame: true,
      safe: false,
      lint: true,
      zoom: "fit",
      nonce: {},
      set: (p) => set(p),
      toggle: (key, id) => set((s) => ({ [key]: flip(s[key], id) })),
      reload: (ids) =>
        set((s) => ({
          nonce: { ...s.nonce, ...Object.fromEntries(ids.map((id) => [id, Date.now()])) },
        })),
    }),
    {
      name: "mosim.devices",
      version: 1,
      partialize: ({ hidden, turned, frame, safe, lint, zoom }) => ({
        hidden,
        turned,
        frame,
        safe,
        lint,
        zoom,
      }),
    },
  ),
);

/** The game's device list (project.json `devices`) and a saver. */
export function useDeviceList() {
  const project = useProject();
  const projectId = useProjectId();
  const ids = project?.config.devices ?? [];
  const save = async (devices: string[]) => {
    if (!project || !projectId) return;
    try {
      await rpc("project.config.save", {
        project: projectId,
        config: { ...project.config, devices },
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return { devices: project?.devices ?? [], ids, save };
}

/** Rows for the stage (gap and label in screen px): the row count that shows every device biggest. */
export function arrange(
  sizes: { w: number; h: number }[],
  box: { w: number; h: number },
  gap: number,
  label: number,
): { rows: number[][]; k: number } {
  let best = { rows: [sizes.map((_, i) => i)], k: 0 };
  for (let r = 1; r <= sizes.length; r++) {
    const per = Math.ceil(sizes.length / r);
    const rows = Array.from({ length: Math.ceil(sizes.length / per) }, (_, i) =>
      sizes.map((_, j) => j).slice(i * per, i * per + per),
    );
    const k = Math.min(
      2,
      ...rows.map((row) => {
        const w = row.reduce((a, i) => a + (sizes[i]?.w ?? 0), 0);
        return (box.w - gap * (row.length - 1)) / w;
      }),
      (box.h - (gap + label) * rows.length) /
        rows.reduce((a, row) => a + Math.max(...row.map((i) => sizes[i]?.h ?? 0)), 0),
    );
    if (k > best.k) best = { rows, k };
  }
  return best;
}
