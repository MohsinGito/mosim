import { useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { EmptyState, Illustration, Input } from "@/kit";
import { Play, Plus, RefreshCw, Square } from "@/kit/icons";
import { cn, plural } from "@/lib/utils";
import { usePlay } from "@/stores/play";
import { FolderPath, FolderTile } from "../shared/FolderTiles";
import { folderExists, openFolder, soundDirs } from "../shared/folders";
import { type AudioData, useOpenSound } from "./data";
import { clipPath, EVENT_ID, groupEvents, type SoundEvent } from "./model";
import { Waveform } from "./parts";
import { type Playing, playEvent } from "./player";

/**
 * Every sound as a small tile, like Play's Screens tab: click plays it, double-click opens it.
 * `requests` shows instead the sounds code plays but nobody made yet; `unused` the sounds nothing
 * in the game plays.
 */
export function SoundGrid({
  data,
  undefinedSounds,
  query,
  onDefine,
  show,
  unused,
}: {
  data: AudioData;
  undefinedSounds: string[];
  query: string;
  onDefine: (id: string) => void;
  show: "sounds" | "requests" | "unused";
  unused: Set<string>;
}) {
  const [playing, setPlaying] = useState<{ id: string; p: Playing } | null>(null);
  // The open folder: a sound's dotted name is its folders (`ui.menu.open` sits in ui › menu).
  const wanted = usePlay((s) => s.folders.audio) ?? [];
  const setAt = (at: string[]) => usePlay.getState().setFolder("audio", at);
  const q = query.trim().toLowerCase();
  const missing = undefinedSounds.filter((id) => !q || id.includes(q));
  const groups = groupEvents(data.eventList.filter(([id]) => !q || id.toLowerCase().includes(q)));

  const toggle = async (id: string, event: SoundEvent) => {
    playing?.p.stop();
    if (playing?.id === id || !data.projectId) {
      setPlaying(null);
      return;
    }
    try {
      const p = await playEvent(data.projectId, data.audioDir, event, data.busMap);
      if (!p) return;
      setPlaying({ id, p });
      void p.done.then(() => setPlaying((cur) => (cur?.p === p ? null : cur)));
    } catch (e) {
      toast.error("Can't play it", { description: (e as Error).message });
    }
  };

  const every = groups.flatMap(([, l]) => l).filter(([id]) => show !== "unused" || unused.has(id));
  const dirOf = ([id]: [string, SoundEvent]) => soundDirs(id);
  const at = q || !folderExists(every, dirOf, wanted) ? [] : wanted;
  const view = q ? { folders: [], items: every } : openFolder(every, dirOf, at);
  const list = view.items;
  if (show === "requests")
    return (
      <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
        {missing.length === 0 ? (
          <EmptyState art="wave" title={q ? "Nothing matches" : "No requests"} compact>
            {q
              ? `Clear the search to see all ${plural(undefinedSounds.length, "request")}.`
              : "Every sound the game plays has been made."}
          </EmptyState>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(calc(var(--tile,132px)*0.73),1fr))] gap-2">
            {missing.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => onDefine(id)}
                title={`${id} · the game plays it, but it has no sound yet · click to make it`}
                className={cn(TILE, "border-dashed border-warn/50 hover:border-warn")}
              >
                <div className={PREVIEW}>
                  <Illustration name="wave" className="w-4/5 text-faint opacity-60" />
                </div>
                <span className="w-full truncate font-mono text-2xs text-warn">{id}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {q ? null : <FolderPath root="Sounds" at={at} onGo={setAt} />}
      <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
        {show === "unused" && every.length === 0 ? (
          <EmptyState art="wave" title={q ? "Nothing matches" : "Nothing unused"} compact>
            {q
              ? `Clear the search to see all ${plural(unused.size, "unused sound")}.`
              : "Every sound is played somewhere in the game."}
          </EmptyState>
        ) : data.eventList.length > 0 && every.length === 0 ? (
          <EmptyState art="wave" title="Nothing matches" compact>
            Clear the search to see all {plural(data.eventList.length, "sound")}.
          </EmptyState>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(calc(var(--tile,132px)*0.73),1fr))] gap-2">
            {view.folders.map((f) => (
              <FolderTile key={f.name} folder={f} onOpen={() => setAt([...at, f.name])} />
            ))}
            {show === "unused" ? null : <NewTile data={data} onDefine={onDefine} />}
            {list.map(([id, event]) => (
              <SoundTile
                key={id}
                data={data}
                id={id}
                event={event}
                playing={playing?.id === id}
                onPlay={() => void toggle(id, event)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** The tile and its picture box, the same as Play's Screens tab. */
const TILE =
  "flex w-full flex-col items-center gap-1 rounded-[var(--radius-card)] border border-line bg-surface-2 p-1.5 hover:border-line-2";
const PREVIEW =
  "relative grid h-16 w-full place-items-center overflow-hidden rounded-[3px] bg-bg-2";

/** Click plays it, double-click opens it. */
function SoundTile({
  data,
  id,
  event,
  playing,
  onPlay,
}: {
  data: AudioData;
  id: string;
  event: SoundEvent;
  playing: boolean;
  onPlay: () => void;
}) {
  const openSound = useOpenSound();
  const first = event.clips
    .map((c) => clipPath(data.audioDir, c))
    .find((p) => data.existing.has(p));
  return (
    <button
      type="button"
      {...dragRef(`sound:${id}`, id)}
      onClick={() => first && onPlay()}
      onDoubleClick={() => openSound(id)}
      title={`${id} · ${event.clips.length === 0 ? "no clips" : plural(event.clips.length, "clip")}${event.bus ? ` · ${event.bus}` : ""}${event.loop ? " · loops" : ""} · click to play, double-click to open`}
      className={cn(TILE, "group", playing && "border-accent")}
    >
      <div className={PREVIEW}>
        {first ? (
          <Waveform
            project={data.projectId}
            path={first}
            bars={24}
            className={cn("h-10 px-1.5", playing && "text-accent")}
          />
        ) : (
          <span className="text-2xs text-faint">no clips</span>
        )}
        {first ? (
          <span
            className={cn(
              "absolute inset-0 grid place-items-center bg-bg-2/60 opacity-0 transition-opacity group-hover:opacity-100",
              playing && "opacity-100",
            )}
          >
            {playing ? (
              <Square className="size-4 text-fg" />
            ) : (
              <Play className="size-5 translate-x-px text-fg" />
            )}
          </span>
        ) : null}
        {event.loop ? (
          <RefreshCw className="absolute bottom-1 left-1 size-3 text-faint" aria-label="loops" />
        ) : null}
      </div>
      <span className="w-full truncate font-mono text-2xs text-muted">{id}</span>
    </button>
  );
}

/** The last tile: type a name to make a new sound. */
function NewTile({ data, onDefine }: { data: AudioData; onDefine: (id: string) => void }) {
  const openSound = useOpenSound();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const add = () => {
    const id = name.trim();
    setAdding(false);
    setName("");
    if (!id) return;
    if (!EVENT_ID.test(id)) {
      toast.error("Sound names are lowercase words joined by dots or dashes (ui.tap)");
      return;
    }
    if (data.eventMap.has(id)) openSound(id);
    else onDefine(id);
  };
  return adding ? (
    <div className={cn(TILE, "col-span-2 justify-center border-dashed border-accent")}>
      <span className="text-2xs text-faint">Name the sound</span>
      <Input
        autoFocus
        mono
        value={name}
        placeholder="battle.hit"
        aria-label="New sound name"
        onChange={(e) => setName(e.target.value.toLowerCase())}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key === "Enter") add();
          if (e.key === "Escape") setAdding(false);
        }}
      />
    </div>
  ) : (
    <button
      type="button"
      onClick={() => setAdding(true)}
      className={cn(TILE, "border-dashed bg-transparent text-faint hover:text-fg")}
    >
      <div className={cn(PREVIEW, "bg-transparent")}>
        <Plus className="size-5" />
      </div>
      <span className="w-full truncate text-2xs">New sound</span>
    </button>
  );
}
