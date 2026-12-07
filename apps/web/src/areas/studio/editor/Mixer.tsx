import { useEffect, useRef } from "react";
import type { EditOp } from "@/generated/EditOp";
import type { EditTrack } from "@/generated/EditTrack";
import type { TrackMix } from "@/generated/TrackMix";
import { IconButton, SliderField } from "@/kit";
import { Volume2, VolumeX, X } from "@/kit/icons";
import type { Engine } from "../engine/engine";
import type { Meters } from "../engine/mix";
import { PLAIN_MIX } from "../engine/ops";
import { displayOrder, trackName } from "./actions";
import { useEditor, useSlide } from "./context";

/*
 * The mixer (pro tools, plan `studio-video` Phase 6 item 6): a strip per track that makes sound
 * (videos' own sound and sound tracks) with its level meter, volume, left/right, tone (lows,
 * middle, highs), squeeze (compressor) and room (reverb), and the whole mix's meter. Meters are
 * drawn straight from the mixer's reports, without re-rendering the panel.
 */

type Knob = {
  key: keyof TrackMix;
  label: string;
  min: number;
  max: number;
  /** Shown value per stored value. */
  k: number;
};

const KNOBS: Knob[] = [
  { key: "volume", label: "Volume", min: 0, max: 200, k: 100 },
  { key: "pan", label: "Left · right", min: -100, max: 100, k: 100 },
  { key: "low", label: "Lows", min: -12, max: 12, k: 1 },
  { key: "mid", label: "Middle", min: -12, max: 12, k: 1 },
  { key: "high", label: "Highs", min: -12, max: 12, k: 1 },
  { key: "compress", label: "Squeeze", min: 0, max: 100, k: 100 },
  { key: "reverb", label: "Room", min: 0, max: 100, k: 100 },
];

/** A peak (0..1) as a share of the meter: −60 dB at the bottom, 0 dB at the top. */
const height = (peak: number) =>
  `${Math.max(0, Math.min(1, 1 + (20 * Math.log10(Math.max(peak, 1e-6))) / 60)) * 100}%`;

export function MixerPanel({ engine, onClose }: { engine: Engine | null; onClose: () => void }) {
  const ed = useEditor();
  const bars = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    if (!engine) return;
    const show = (m: Meters) => {
      for (const [id, el] of bars.current) {
        const peak = id === "#L" ? m.master[0] : id === "#R" ? m.master[1] : (m.tracks[id] ?? 0);
        el.style.height = height(peak);
        el.dataset.hot = peak > 0.97 ? "1" : "";
      }
    };
    show(engine.meters);
    return engine.onMeters(show);
  }, [engine]);
  const bar = (id: string) => (el: HTMLElement | null) => {
    if (el) bars.current.set(id, el);
    else bars.current.delete(id);
  };
  const tracks = displayOrder(ed.doc)
    .map((i) => ({ track: ed.doc.tracks[i] as EditTrack, name: trackName(ed.doc, i) }))
    .filter(({ track }) => track.kind !== "text");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-line border-b px-3">
        <b className="font-semibold text-fg text-sm">Mixer</b>
        <span className="grow" />
        <IconButton icon={X} label="Close the mixer" size="sm" onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tracks.map(({ track, name }) => (
          <Strip key={track.id} track={track} name={name} meter={bar(track.id)} />
        ))}
        <div className="flex items-center gap-3 p-3">
          <span className="grow truncate font-semibold text-fg text-xs">Whole mix</span>
          <div className="flex h-10 gap-1">
            <MeterBar meter={bar("#L")} />
            <MeterBar meter={bar("#R")} />
          </div>
        </div>
      </div>
    </div>
  );
}

function MeterBar({ meter }: { meter: (el: HTMLElement | null) => void }) {
  return (
    <div className="relative h-full w-2 overflow-hidden rounded-full bg-surface-3">
      <div
        ref={meter}
        className="absolute inset-x-0 bottom-0 h-0 bg-ok transition-[height] duration-75 data-[hot=1]:bg-bad"
      />
    </div>
  );
}

function Strip({
  track,
  name,
  meter,
}: {
  track: EditTrack;
  name: string;
  meter: (el: HTMLElement | null) => void;
}) {
  const ed = useEditor();
  const slide = useSlide();
  const mix = track.mix ?? PLAIN_MIX;
  const ops = (key: keyof TrackMix, v: number): EditOp[] => [
    { op: "setTrack", track: track.id, mix: { ...mix, [key]: v } },
  ];
  const plain = KNOBS.every((k) => mix[k.key] === PLAIN_MIX[k.key]);
  return (
    <div className="grid content-start gap-1.5 border-line border-b p-3">
      <div className="flex items-center gap-1">
        <span className="min-w-0 grow truncate font-semibold text-fg text-xs">{name}</span>
        <IconButton
          icon={track.muted ? VolumeX : Volume2}
          label={track.muted ? `Unmute ${name}` : `Mute ${name}`}
          size="sm"
          active={track.muted}
          onClick={() => ed.apply([{ op: "setTrack", track: track.id, muted: !track.muted }])}
        />
      </div>
      <div className="flex gap-2.5">
        <div className="h-[13.5rem] py-1">
          <MeterBar meter={meter} />
        </div>
        <div className="grid min-w-0 grow content-start gap-1">
          {KNOBS.map((k) => (
            <div key={k.key} className="grid gap-0.5">
              <span className="text-2xs text-faint">{k.label}</span>
              <SliderField
                label={`${name} ${k.label}`}
                value={Math.round(mix[k.key] * k.k)}
                min={k.min}
                max={k.max}
                onChange={(v) => slide.change(ops(k.key, v / k.k))}
                onCommit={(v) => slide.commit(ops(k.key, v / k.k))}
              />
            </div>
          ))}
        </div>
      </div>
      <button
        type="button"
        disabled={plain}
        className="justify-self-start text-2xs text-muted hover:text-fg disabled:opacity-40"
        onClick={() => ed.apply([{ op: "setTrack", track: track.id, mix: PLAIN_MIX }])}
      >
        Reset
      </button>
    </div>
  );
}
