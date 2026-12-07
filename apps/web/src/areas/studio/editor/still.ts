import { useEffect, useState } from "react";
import type { EditClip } from "@/generated/EditClip";
import type { Engine } from "../engine/engine";
import { clipEnd } from "../engine/ops";

/**
 * A small picture of a clip's own frame (no look, no frame settings), made by the engine for
 * look tiles and the inspector. The playhead's frame when it's inside the clip, else its first.
 */
export function useClipStill(engine: Engine | null, clip: EditClip | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const key = clip ? `${clip.id}|${JSON.stringify(clip.source)}|${clip.in}|${clip.out}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the clip's picture
  useEffect(() => {
    if (!engine || !clip || (clip.source.kind !== "media" && clip.source.kind !== "color")) {
      setUrl(null);
      return;
    }
    let live = true;
    let made: string | null = null;
    const now = engine.time;
    const t = now >= clip.start && now < clipEnd(clip) ? now : clip.start;
    // Wait a moment: picking clips quickly shouldn't make a still for each.
    const timer = setTimeout(() => {
      engine
        .snapshot({ t, clip: clip.id, maxWidth: 240, format: "image/jpeg" })
        .then((b) => {
          if (!live) return;
          made = URL.createObjectURL(b);
          setUrl(made);
        })
        .catch(() => live && setUrl(null));
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
      if (made) URL.revokeObjectURL(made);
    };
  }, [engine, key]);
  return url;
}
