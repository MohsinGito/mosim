import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { PlatformId } from "@/generated/PlatformId";
import type { Target } from "@/generated/Target";

interface BuildPrefs {
  /** The device Run used last, per platform (web runs in a browser, Android on a phone). */
  lastDevice: Partial<Record<PlatformId, string>>;
  setLastDevice: (platform: PlatformId, device: string) => void;
  /**
   * Settings edited but not saved, by `<project>|<target>`: switching platform or target keeps
   * them, so coming back shows the edit where it was left.
   */
  drafts: Record<string, Target>;
  setDraft: (key: string, draft: Target | null) => void;
}

/** Build's per-machine choices, kept in local storage. */
export const useBuildPrefs = create<BuildPrefs>()(
  persist(
    (set) => ({
      lastDevice: {},
      setLastDevice: (platform, device) =>
        set((s) => ({ lastDevice: { ...s.lastDevice, [platform]: device } })),
      drafts: {},
      setDraft: (key, draft) =>
        set((s) => {
          const drafts = { ...s.drafts };
          if (draft) drafts[key] = draft;
          else delete drafts[key];
          return { drafts };
        }),
    }),
    {
      name: "mosim.build",
      version: 4,
      partialize: (s) => ({ lastDevice: s.lastDevice, drafts: s.drafts }),
      // v4 dropped Advanced (Build has one layout now).
      migrate: (old) => {
        const { advanced: _advanced, ...rest } = (old ?? {}) as Partial<BuildPrefs> & {
          advanced?: boolean;
        };
        return { drafts: {}, ...rest } as BuildPrefs;
      },
    },
  ),
);

/** The key a target's unsaved Settings are kept under. */
export const draftKey = (project: string | null | undefined, target: string) =>
  `${project ?? "-"}|${target}`;
