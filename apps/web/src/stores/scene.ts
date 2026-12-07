import { create } from "zustand";
import type { Zoom } from "@/areas/play/GameFrame";
import type { Device } from "@/generated/Device";

/**
 * Where the shared Scene view shows (doc 05). Play's Scene view and UI's layout page each render
 * a slot; one editor iframe (`SharedScene`) sits over whichever slot is active, so a layout opened
 * in UI is the same editor, hierarchy, inspector and selection as in Play (link session `scene`).
 */
export interface SceneSlot {
  el: HTMLElement;
  /** The slot is on screen (its tab is open and showing the scene). */
  active: boolean;
  /** What the editor opens: `scene:…`, `actor:…` or `ui:…`. */
  target: string;
  device: Device | undefined;
  /** A layout's sample state. */
  state: string | undefined;
  safeOn: boolean;
  zoom: Zoom;
}

interface SceneState {
  slots: Record<string, SceneSlot>;
  setSlot: (owner: string, slot: SceneSlot | null) => void;
}

export const useScene = create<SceneState>()((set) => ({
  slots: {},
  setSlot: (owner, slot) =>
    set((s) => {
      const slots = { ...s.slots };
      if (slot) slots[owner] = slot;
      else delete slots[owner];
      return { slots };
    }),
}));

/** The slot the scene shows in now, if any. */
export function activeSceneSlot(slots: Record<string, SceneSlot>): SceneSlot | undefined {
  return Object.values(slots).find((s) => s.active);
}
