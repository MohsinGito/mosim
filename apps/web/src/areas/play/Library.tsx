import { type CSSProperties, type ReactNode, useMemo } from "react";
import { useArt, useContent } from "@/data/project";
import { TileZoom, TreeRow } from "@/kit";
import {
  Box,
  Clapperboard,
  Folder,
  FolderOpen,
  type IconType,
  ImageIcon,
  LayoutTemplate,
  Music,
  Puzzle,
} from "@/kit/icons";
import { usePlay } from "@/stores/play";
import { useGameImages } from "../art/images";
import { useAudio } from "../audio/data";
import { dirParts, openFolder, relativeDirs, soundDirs } from "../shared/folders";
import { useKitSlices } from "../ui/KitView";
import { type ContentTab, inPlay, KINDS, useContentTabs } from "./Bottom";

/** A Content section: a kind of game content, or the game's images or sounds. */
export type Section = ContentTab | "art" | "audio";

const ICONS: Record<Section, IconType> = {
  scenes: Clapperboard,
  actors: Box,
  screens: LayoutTemplate,
  kits: Puzzle,
  art: ImageIcon,
  audio: Music,
};

const LABELS: Record<Section, string> = {
  scenes: "Scenes",
  actors: "Actors",
  screens: "Screens",
  kits: "Kits",
  art: "Images",
  audio: "Audio",
};

export function sectionLabel(s: Section): string {
  return LABELS[s];
}

/** How many items each section has, and the folders of the open one's items. */
function useLibrary(section: Section) {
  const tabs = useContentTabs();
  const items = useContent();
  const slices = useKitSlices();
  const images = useGameImages(useArt());
  const audio = useAudio();
  const counts: Record<Section, number> = {
    ...(Object.fromEntries(tabs.map((t) => [t.value, t.count])) as Record<ContentTab, number>),
    art: images?.length ?? 0,
    audio: audio.eventList.length,
  };
  const dirs = useMemo((): string[][] => {
    if (section === "art") return (images ?? []).map((i) => dirParts(i.rel));
    if (section === "audio") return audio.eventList.map(([id]) => soundDirs(id));
    const all = (items ?? []).filter((i) => KINDS[section].includes(i.kind) && inPlay(i));
    const files = [...relativeDirs(all, (i) => i.path).values()];
    // Kits › Slices and the folders the slices are arranged in.
    if (section === "kits")
      return [...files, ...slices.map((s) => ["Slices", ...(s.folder ? s.folder.split("/") : [])])];
    return files;
  }, [section, items, slices, images, audio.eventList]);
  return { counts, dirs };
}

/**
 * The Content tab: the library on the left — game content (Scenes, Actors, Screens, Kits) and media (Images, Audio), each with a count, the open section showing its folders down
 * to the one open — and the shelf (`children`) on the right, with a count and a tile size slider.
 */
export function ContentDrawer({
  section,
  onSection,
  children,
}: {
  section: Section;
  onSection: (s: Section) => void;
  children: ReactNode;
}) {
  const { counts, dirs } = useLibrary(section);
  const tile = usePlay((s) => s.tile);
  const setTile = usePlay((s) => s.setTile);
  const at = usePlay((s) => s.folders[section]) ?? [];
  const setFolder = usePlay((s) => s.setFolder);
  // The folders inside each folder on the open path: the tree, opened down to `at`.
  const levels = useMemo(() => {
    const out: { path: string[]; name: string; count: number; depth: number }[] = [];
    const walk = (prefix: string[], depth: number) => {
      for (const f of openFolder(dirs, (d) => d, prefix).folders) {
        const path = [...prefix, f.name];
        out.push({ path, name: f.name, count: f.count, depth });
        if (at[prefix.length] === f.name) walk(path, depth + 1);
      }
    };
    walk([], 1);
    return out;
  }, [dirs, at]);

  const row = (s: Section) => {
    const open = s === section;
    return (
      <div key={s}>
        <TreeRow
          icon={ICONS[s]}
          name={LABELS[s]}
          open={open && levels.length > 0 ? true : undefined}
          selected={open && at.length === 0}
          onClick={() => {
            if (open) setFolder(s, []);
            else onSection(s);
          }}
          badge={<span className="ml-auto text-2xs text-faint tabular-nums">{counts[s]}</span>}
        />
        {open
          ? levels.map((l) => {
              const here = l.path.join("/") === at.join("/");
              return (
                <TreeRow
                  key={l.path.join("/")}
                  depth={l.depth}
                  icon={here ? FolderOpen : Folder}
                  name={l.name}
                  selected={here}
                  onClick={() => setFolder(s, l.path)}
                  badge={
                    <span className="ml-auto text-2xs text-faint tabular-nums">{l.count}</span>
                  }
                />
              );
            })
          : null}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label="Content library"
        className="w-44 shrink-0 overflow-auto border-r border-line px-1 py-1.5"
      >
        <Group label="Game" />
        {(["scenes", "actors", "screens", "kits"] as const).map(row)}
        <Group label="Media" />
        {(["art", "audio"] as const).map(row)}
      </nav>
      <div
        className="flex min-w-0 flex-1 flex-col"
        style={{ "--tile": `${tile}px` } as CSSProperties}
      >
        {children}
        <div className="flex h-7 shrink-0 items-center gap-3 border-t border-line px-3 text-2xs text-faint">
          <span className="tabular-nums">
            {counts[section]} {LABELS[section].toLowerCase()}
          </span>
          <span className="ml-auto">
            <TileZoom value={tile} onChange={setTile} min={96} max={240} />
          </span>
        </div>
      </div>
    </div>
  );
}

function Group({ label }: { label: string }) {
  return (
    <div className="px-2 pt-2 pb-1 text-2xs font-semibold tracking-wide text-faint uppercase">
      {label}
    </div>
  );
}
