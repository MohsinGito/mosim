import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Badge,
  Button,
  Card,
  confirmDelete,
  IconButton,
  Input,
  Menu,
  NumberField,
  Section,
  Select,
  Switch,
} from "@/kit";
import {
  MessageSquare,
  Music,
  Pencil,
  Play,
  Plus,
  Radio,
  Sparkles,
  Square,
  Trash2,
  X,
} from "@/kit/icons";
import { cn, plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { sendLink, useLink } from "../play/link";
import { Usages } from "../shared/Usages";
import { type AudioData, newGroup, useOpenSound } from "./data";
import {
  addClip,
  clipOf,
  clipPath,
  deleteEvent,
  EVENT_ID,
  mixVolume,
  removeClip,
  renameEvent,
  type SoundEvent,
  setField,
} from "./model";
import { FileStats, Prop, RangeField, Waveform } from "./parts";
import { type Playing, playEvent, playFile, stopPreview } from "./player";

const UNDO = "Undo with Mod+Z in Play, or ask the dock.";

/** One sound event: every field editable, previews and where code plays it. */
export function EventEditor({
  data,
  id,
  event,
  onGenerate,
}: {
  data: AudioData;
  id: string;
  event: SoundEvent;
  onGenerate: () => void;
}) {
  const openSound = useOpenSound();
  const toggleDock = useApp((s) => s.toggleDock);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(id);
  const [playing, setPlaying] = useState<Playing | null>(null);
  const games = useLink().filter((s) => s.connected);
  const project = data.projectId;
  const patch = (ops: Parameters<typeof data.events.patch>[0], label: string, group?: string) =>
    void data.events.patch(ops, label, group);
  const set = (field: keyof SoundEvent, value: SoundEvent[keyof SoundEvent], group?: string) =>
    patch(setField(id, field, value as never, event), `${id} ${field}`, group);

  useEffect(() => {
    setName(id);
    setRenaming(false);
  }, [id]);
  useEffect(() => () => stopPreview(), []);

  const rename = () => {
    const to = name.trim();
    setRenaming(false);
    if (!to || to === id) return;
    if (!EVENT_ID.test(to)) {
      toast.error("Event ids are lowercase words joined by dots or dashes (ui.tap)");
      setName(id);
      return;
    }
    if (data.eventMap.has(to)) {
      toast.error(`${to} already exists`);
      setName(id);
      return;
    }
    patch(renameEvent(id, to), `rename ${id}`, newGroup("rename"));
    openSound(to);
    if ((data.played.get(id) ?? 0) > 0)
      toast.warning(`Code still plays ${id}`, {
        description: "Rename it in code too (see Played from), or ask the dock.",
      });
  };

  const preview = async () => {
    if (!project) return;
    if (playing) {
      playing.stop();
      setPlaying(null);
      return;
    }
    try {
      const p = await playEvent(project, data.audioDir, event, data.busMap);
      setPlaying(p);
      void p?.done.then(() => setPlaying((cur) => (cur === p ? null : cur)));
    } catch (e) {
      toast.error("Can't play it", { description: (e as Error).message });
    }
  };

  const busOptions = [
    ...data.busList.filter(([b]) => b !== "master").map(([b]) => ({ value: b, label: b })),
    ...(event.bus && !data.busMap.has(event.bus)
      ? [{ value: event.bus, label: `${event.bus} (unknown)` }]
      : []),
  ];
  const mixed = mixVolume(event, data.busMap);
  const used = new Set(event.clips.map((c) => clipPath(data.audioDir, c)));
  const unused = data.files.map((f) => f.path).filter((p) => !used.has(p));

  return (
    <div className="grid min-w-0 gap-8">
      <div className="flex items-center gap-4">
        <button
          type="button"
          aria-label={playing ? "Stop" : "Play"}
          disabled={event.clips.length === 0}
          onClick={preview}
          className={cn(
            "grid size-14 shrink-0 place-items-center rounded-full bg-accent text-accent-fg shadow-raised transition-transform hover:scale-105 disabled:opacity-40 disabled:hover:scale-100",
          )}
        >
          {playing ? <Square className="size-5" /> : <Play className="size-6 translate-x-0.5" />}
        </button>
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex items-center gap-1">
            {renaming ? (
              <Input
                autoFocus
                mono
                value={name}
                aria-label="Sound name"
                onChange={(e) => setName(e.target.value)}
                onBlur={rename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") rename();
                  if (e.key === "Escape") {
                    setName(id);
                    setRenaming(false);
                  }
                }}
                className="w-72 text-lg"
              />
            ) : (
              <>
                <h2 className="truncate font-mono text-[22px] leading-8 text-fg">{id}</h2>
                <IconButton
                  icon={Pencil}
                  label="Rename sound"
                  size="sm"
                  onClick={() => setRenaming(true)}
                />
              </>
            )}
          </div>
          <span className="truncate text-xs text-faint">
            {playing
              ? `Playing ${playing.clip} · pitch ${playing.pitch.toFixed(2)} · volume ${mixed.toFixed(2)}`
              : `${plural(event.clips.length, "clip")}${event.bus ? ` · ${event.bus}` : ""}${event.loop ? " · loops" : ""}`}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            icon={Radio}
            disabled={games.length === 0 || !project}
            title={
              games.length === 0
                ? "Open the game in Play (or run it with the live link) to hear it in game."
                : `Plays moment ${id} in ${plural(games.length, "game")}`
            }
            onClick={() => project && void sendLink(project, undefined, { type: "moment", id })}
          >
            In game
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={Sparkles}
            className="text-iris-2"
            onClick={onGenerate}
          >
            Generate
          </Button>
          <IconButton
            icon={MessageSquare}
            label="Change in dock"
            size="sm"
            onClick={() => {
              toggleDock(true);
              requestAnimationFrame(() => document.getElementById("dock-input")?.focus());
            }}
          />
          <IconButton
            icon={Trash2}
            label="Delete sound"
            size="sm"
            onClick={async () => {
              if (!(await confirmDelete({ title: `Delete ${id}?`, description: UNDO }))) return;
              patch(deleteEvent(id), `delete ${id}`, newGroup("delete"));
              openSound(null);
              toast.success(`Deleted ${id}`, {
                description: "Undo with Mod+Z in Play, or ask the dock.",
              });
            }}
          />
        </div>
      </div>

      <Section
        title={`Clips · ${event.clips.length}`}
        description="One is picked at random each time it plays."
        actions={
          <Menu
            trigger={
              <Button size="sm" variant="ghost" icon={Plus} disabled={unused.length === 0}>
                Add file
              </Button>
            }
            items={[]}
            list={unused.map((path) => ({
              id: path,
              label: clipOf(data.audioDir, path),
              icon: Music,
              onSelect: () =>
                patch(addClip(id, clipOf(data.audioDir, path), event), `${id} add clip`),
            }))}
          />
        }
      >
        <div className="grid gap-1 rounded-[var(--radius-card)] border border-line bg-surface p-1.5">
          {event.clips.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-faint">
              No clips yet. Add a file or Generate one.
            </p>
          ) : (
            event.clips.map((clip, i) => {
              const path = clipPath(data.audioDir, clip);
              const exists = data.existing.has(path);
              return (
                <div
                  key={clip}
                  className="group grid grid-cols-[28px_minmax(80px,1fr)_minmax(60px,2fr)_auto_24px] items-center gap-3 rounded-[var(--radius-control)] px-1.5 py-1.5 hover:bg-surface-2"
                >
                  <IconButton
                    icon={Play}
                    label={`Play ${clip}`}
                    size="sm"
                    disabled={!exists}
                    onClick={() =>
                      project && exists && void playFile(project, path).catch(() => undefined)
                    }
                  />
                  <span
                    className={cn("truncate font-mono text-xs", exists ? "text-fg" : "text-bad")}
                    title={path}
                  >
                    {clip}
                  </span>
                  {exists ? (
                    <Waveform project={project} path={path} bars={64} className="h-6" />
                  ) : (
                    <span />
                  )}
                  {exists ? (
                    <FileStats project={project} path={path} />
                  ) : (
                    <Badge tone="bad">missing</Badge>
                  )}
                  <IconButton
                    icon={X}
                    label={`Remove ${clip}`}
                    size="sm"
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                    onClick={async () => {
                      const yes = await confirmDelete({
                        title: `Remove ${clip} from ${id}?`,
                        description: UNDO,
                        action: "Remove",
                      });
                      if (yes) patch(removeClip(id, i), `${id} remove clip`);
                    }}
                  />
                </div>
              );
            })
          )}
        </div>
      </Section>

      <Section title="How it plays">
        <Card className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-4 gap-y-4 p-5">
          <Prop label="Bus">
            <div className="flex flex-wrap items-center gap-2">
              <Select
                size="sm"
                label="Bus"
                value={event.bus ?? ""}
                onChange={(b) => set("bus", b)}
                options={busOptions.length > 0 ? busOptions : [{ value: "", label: "no buses" }]}
              />
              <span className="text-xs text-faint">
                heard at {mixed.toFixed(2)} after the mixer
              </span>
            </div>
          </Prop>
          <Prop label="Volume">
            <RangeField
              bare
              label="volume"
              value={event.volume ?? 1}
              min={0}
              max={1}
              step={0.01}
              onChange={(v, g) => set("volume", v, g)}
            />
          </Prop>
          <Prop label="Pitch range">
            <div className="flex flex-wrap items-center gap-2">
              <NumberField
                label="min"
                value={event.pitch?.[0] ?? 1}
                min={0.25}
                max={4}
                step={0.01}
                onCommit={(v) => set("pitch", [v, Math.max(v, event.pitch?.[1] ?? 1)])}
                className="w-32"
              />
              <NumberField
                label="max"
                value={event.pitch?.[1] ?? 1}
                min={0.25}
                max={4}
                step={0.01}
                onCommit={(v) => set("pitch", [Math.min(v, event.pitch?.[0] ?? 1), v])}
                className="w-32"
              />
              {event.pitch ? (
                <Button size="sm" variant="ghost" onClick={() => set("pitch", undefined)}>
                  No variation
                </Button>
              ) : null}
            </div>
          </Prop>
          <Prop label="Cooldown">
            <div className="flex flex-wrap items-center gap-2">
              <NumberField
                label="ms"
                value={event.cooldown ?? 0}
                min={0}
                max={10000}
                step={10}
                onCommit={(v) => set("cooldown", v > 0 ? v : undefined)}
                className="w-32"
              />
              <span className="text-xs text-faint">Minimum time between two plays.</span>
            </div>
          </Prop>
          <Prop label="Loop">
            <Switch
              label="Loop"
              checked={Boolean(event.loop)}
              onChange={(on) => set("loop", on ? true : undefined)}
            />
          </Prop>
          <Prop label="Fade">
            <div className="flex flex-wrap items-center gap-2">
              <NumberField
                label="ms"
                value={event.fade ?? 0}
                min={0}
                max={10000}
                step={50}
                onCommit={(v) => set("fade", v > 0 ? v : undefined)}
                className="w-32"
              />
              <span className="text-xs text-faint">Fade in and out (music, ambience).</span>
            </div>
          </Prop>
        </Card>
      </Section>

      <Section title="Played from">
        <Usages
          refName={`sound:${id}`}
          empty="No code plays it yet: this.mosim.sound(id), music(id) or moment(id) would."
        />
      </Section>
    </div>
  );
}
