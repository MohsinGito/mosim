import { useEffect, useMemo, useState } from "react";
import { useMissing } from "@/data/project";
import { Button, Dialog, EmptyState, SearchInput, Segmented, Skeleton } from "@/kit";
import { Plus, SlidersIcon } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { usePlay } from "@/stores/play";
import { MadeInCode } from "../shared/MadeInCode";
import { Usages } from "../shared/Usages";
import { type AudioData, newGroup, useAudio, useOpenSound } from "./data";
import { EventEditor } from "./EventEditor";
import { GenerateDialog } from "./Generate";
import { defineEvent } from "./model";
import { SoundGrid } from "./Sounds";

/** Sounds code plays that nobody made yet. */
function useRequests(data: AudioData): string[] {
  const missing = useMissing();
  return useMemo(
    () =>
      (missing?.missing ?? [])
        .filter((m) => m.kind === "sound" && !data.eventMap.has(m.id))
        .map((m) => m.id),
    [missing, data.eventMap],
  );
}

/** Sounds made that nothing in the game plays. */
function useUnused(): Set<string> {
  const missing = useMissing();
  return useMemo(
    () => new Set((missing?.unused ?? []).filter((i) => i.kind === "sound").map((i) => i.id)),
    [missing],
  );
}

export type AudioShow = "sounds" | "requests" | "unused";

/**
 * The Audio tab's options in the bottom panel's head, like Content's: Sounds, Requests or Unused, the
 * search, and Mixer (which opens the mix in the inspector).
 */
export function AudioBar({
  show,
  onShow,
  query,
  onQuery,
}: {
  show: AudioShow;
  onShow: (show: AudioShow) => void;
  query: string;
  onQuery: (query: string) => void;
}) {
  const data = useAudio();
  const requests = useRequests(data);
  const unused = useUnused();
  const mixer = usePlay((s) => s.mixer);
  const setMixer = usePlay((s) => s.setMixer);
  return (
    <>
      <Segmented
        size="sm"
        label="Audio"
        value={show}
        onChange={onShow}
        options={[
          { value: "sounds", label: `Sounds ${data.eventList.length}` },
          { value: "requests", label: `Requests ${requests.length}` },
          { value: "unused", label: `Unused ${unused.size}` },
        ]}
      />
      <SearchInput
        value={query}
        onChange={onQuery}
        placeholder={show === "requests" ? "Search requests" : "Search sounds"}
        className="ml-auto w-40 min-w-24 shrink"
      />
      <Button
        size="sm"
        variant={mixer ? "default" : "ghost"}
        icon={SlidersIcon}
        aria-pressed={mixer}
        onClick={() => {
          // The mixer shows in the inspector: open it if it's hidden.
          const play = usePlay.getState();
          if (!mixer && !play.panels.inspector) play.togglePanel("inspector");
          setMixer(!mixer);
        }}
      >
        Mixer
      </Button>
    </>
  );
}

/**
 * Play's Audio tab (doc 08 · Audio): the sounds (or the requests) as tiles; its options sit in
 * the bottom panel's head (`AudioBar`). A sound opens over Play (the `sound` route param).
 */
export function AudioPanel({ show, query }: { show: AudioShow; query: string }) {
  const data = useAudio();
  const openSound = useOpenSound();
  const sound = useApp((s) => (s.route.area === "play" ? s.route.params.sound : undefined));
  const [generating, setGenerating] = useState(false);
  const undefinedSounds = useRequests(data);
  const unused = useUnused();

  const define = (sound: string) => {
    void data.events.patch(defineEvent(sound), `define ${sound}`, newGroup("define"));
    openSound(sound);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MadeInCode
        code="outside.audio"
        noun="sounds"
        ask={(at) =>
          `Move the sounds played in code (${at}) into .mosim/content/audio/events.json and play them with this.mosim.sound('<id>') or this.mosim.music('<id>') (this game uses @mosim/runtime). Keep the same clips and volumes.`
        }
      />
      <div className="flex min-h-0 flex-1">
        {data.events.loading ? (
          <Skeleton lines={3} className="flex-1 p-3" />
        ) : (
          <SoundGrid
            data={data}
            undefinedSounds={undefinedSounds}
            query={query}
            onDefine={define}
            show={show}
            unused={unused}
          />
        )}
      </div>
      <SoundDialog
        data={data}
        undefinedSounds={undefinedSounds}
        onDefine={define}
        onGenerate={() => setGenerating(true)}
      />
      <GenerateDialog
        open={generating}
        onClose={() => setGenerating(false)}
        event={sound ?? null}
        audioDir={data.audioDir}
      />
    </div>
  );
}

/** The open sound, over Play: every field, its clips and where code plays it. */
function SoundDialog({
  data,
  undefinedSounds,
  onDefine,
  onGenerate,
}: {
  data: AudioData;
  undefinedSounds: string[];
  onDefine: (id: string) => void;
  onGenerate: () => void;
}) {
  const route = useApp((s) => s.route);
  const select = useApp((s) => s.select);
  const openSound = useOpenSound();
  const id = route.area === "play" ? route.params.sound : undefined;
  const event = id ? data.eventMap.get(id) : undefined;

  useEffect(() => {
    if (id) select({ ref: `sound:${id}`, label: id });
  }, [id, select]);

  return (
    <Dialog
      open={Boolean(id)}
      onOpenChange={(o) => !o && openSound(null)}
      title="Sound"
      className="w-[min(760px,92vw)]"
    >
      <div className="p-5">
        {id && event ? (
          <EventEditor data={data} id={id} event={event} onGenerate={onGenerate} />
        ) : id ? (
          <div className="grid gap-6">
            <EmptyState
              art="wave"
              title={undefinedSounds.includes(id) ? `${id} has no sound yet` : `No sound ${id}`}
              compact
              action={
                <Button variant="primary" icon={Plus} onClick={() => onDefine(id)}>
                  Make it
                </Button>
              }
            >
              {undefinedSounds.includes(id)
                ? "The game plays it, but it's silent until you make it."
                : "It doesn't exist yet."}
            </EmptyState>
            <Usages refName={`sound:${id}`} />
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
