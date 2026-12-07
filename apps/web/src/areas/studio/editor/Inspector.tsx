import { useEffect, useMemo, useState } from "react";
import { useStudio } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { EditClip } from "@/generated/EditClip";
import type { EditOp } from "@/generated/EditOp";
import type { Keyframe } from "@/generated/Keyframe";
import {
  AxisField,
  Button,
  IconButton,
  Input,
  InspectorSection,
  Menu,
  NumberField,
  PropGrid,
  PropLabel,
  Resizable,
  Segmented,
  Select,
  SliderField,
  Switch,
  Textarea,
} from "@/kit";
import {
  Copy,
  FlipHorizontal,
  Gauge,
  Layers,
  MoreHorizontal,
  Move,
  Music,
  Palette,
  Pause,
  Trash2,
  TypeIcon,
  Volume2,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { clipEnd, clipLen, docDuration } from "../engine/ops";
import { displayName } from "../items";
import {
  ANIMS,
  animOf,
  animOps,
  canGroup,
  duplicateOps,
  find,
  fitMusicOps,
  freshIds,
  groupOps,
  LOOKS,
  lookAt,
  lookFilter,
  lookOps,
  lookPreset,
  PIPS,
  pipFrame,
  pipOps,
  QUALITIES,
  SHAPES,
  setFrameOps,
  shapeOfSettings,
  shapeSettings,
  speedOps,
  TEXT_STYLES,
  textStyleOps,
  ungroupOps,
} from "./actions";
import { type Facet, useEditor, useSlide } from "./context";
import { EffectStack } from "./Effects";
import { KeysSection, KeyToggle, useShown } from "./Keys";
import { MixerPanel } from "./Mixer";
import { useClipStill } from "./still";

/*
 * The inspector follows what's picked (plan `studio-video`, Phase 4): a clip shows Frame · Look ·
 * Sound · Speed, a text its words, style and animation, music its volume, ducking and fit; with
 * nothing picked, the edit's own shape and size. Sliders preview while dragged and save once.
 */

const secs = (us: number) => `${(us / 1e6).toFixed(1)} s`;
const LOOK_KEYS = ["brightness", "contrast", "saturation", "warmth"] as const;
const LOOK_LABEL = {
  brightness: "Brightness",
  contrast: "Contrast",
  saturation: "Color",
  warmth: "Warmth",
};

export function Inspector() {
  const ed = useEditor();
  const ids = [...ed.selected];
  const hit = ids.length === 1 ? find(ed.doc, ids[0] as string) : undefined;
  let body: React.ReactNode;
  if (ed.mixer) body = <MixerPanel engine={ed.engine} onClose={() => ed.setMixer(false)} />;
  else if (!ids.length) body = <EditPanel />;
  else if (!hit) body = <ManyPanel ids={ids} />;
  else {
    const kind = ed.doc.tracks[hit.track]?.kind;
    body =
      kind === "text" ? (
        <TextPanel clip={hit.clip} />
      ) : kind === "audio" ? (
        <MusicPanel clip={hit.clip} />
      ) : (
        <ClipPanel clip={hit.clip} />
      );
  }
  return (
    <Resizable
      id="studio.video.inspector"
      edge="left"
      size={280}
      min={220}
      max={520}
      as="aside"
      className="flex flex-col border-line border-l bg-bg"
    >
      {body}
    </Resizable>
  );
}

function Head({ clip, kind }: { clip: EditClip; kind: string }) {
  const ed = useEditor();
  const still = useClipStill(ed.engine, clip);
  const name =
    clip.source.kind === "media"
      ? displayName(clip.source.path)
      : clip.source.kind === "text"
        ? clip.source.text.split("\n")[0] || "Text"
        : clip.source.kind === "compound"
          ? `Group of ${clip.source.tracks.reduce((n, t) => n + t.clips.length, 0)} clips`
          : clip.source.kind === "adjust"
            ? "Adjustment layer"
            : "Color";
  return (
    <div className="flex items-center gap-2.5 border-line border-b p-3">
      <span className="grid h-9 w-14 shrink-0 place-items-center overflow-hidden rounded-[5px] bg-surface-2 text-faint">
        {still ? (
          <img
            src={still}
            alt=""
            className="size-full object-cover"
            style={{ filter: lookFilter(clip.look) }}
          />
        ) : kind === "Text" ? (
          <TypeIcon aria-hidden className="size-4" />
        ) : kind === "Music" ? (
          <Music aria-hidden className="size-4" />
        ) : null}
      </span>
      <span className="grid min-w-0 flex-1">
        <b className="truncate font-semibold text-fg text-sm">{name}</b>
        <span className="truncate text-2xs text-faint">
          {kind} · {secs(clipLen(clip))} · starts {secs(clip.start)}
        </span>
      </span>
      <Menu
        trigger={<IconButton icon={MoreHorizontal} label="More" size="sm" />}
        items={[
          {
            label: "Copy it right after",
            icon: Copy,
            onSelect: () => ed.apply(duplicateOps(ed.doc, clip.id)),
          },
          ...(clip.source.kind === "compound"
            ? [
                {
                  label: "Ungroup",
                  icon: Layers,
                  onSelect: () => {
                    ed.apply(ungroupOps(ed.doc, clip.id));
                    ed.select(new Set());
                  },
                },
              ]
            : []),
          ...(ed.kindOf(clip.id) === "video" && clip.source.kind === "media"
            ? [
                {
                  label: "Freeze the playhead's frame",
                  icon: Pause,
                  onSelect: () => ed.freeze(clip.id),
                },
              ]
            : []),
          "separator" as const,
          {
            label: "Delete",
            icon: Trash2,
            danger: true,
            onSelect: () => {
              ed.apply([{ op: "delete", clips: [clip.id] }]);
              ed.select(new Set());
            },
          },
        ]}
      />
    </div>
  );
}

const FACETS: { id: Facet; label: string; icon: typeof Move }[] = [
  { id: "frame", label: "Frame", icon: Move },
  { id: "look", label: "Look", icon: Palette },
  { id: "sound", label: "Sound", icon: Volume2 },
  { id: "speed", label: "Speed", icon: Gauge },
];

function ClipPanel({ clip }: { clip: EditClip }) {
  const ed = useEditor();
  const picture = clip.source.kind === "media" && clip.source.duration === null;
  const k = clip.source.kind;
  const silent = picture || k === "color" || k === "adjust";
  const facets = FACETS.filter(
    (f) => (!silent || f.id !== "sound") && (!(silent || k === "compound") || f.id !== "speed"),
  );
  const facet = facets.some((f) => f.id === ed.facet) ? ed.facet : "frame";
  return (
    <>
      <Head
        clip={clip}
        kind={
          picture
            ? "Picture"
            : k === "color"
              ? "Color"
              : k === "adjust"
                ? "Changes everything under it"
                : k === "compound"
                  ? "Group"
                  : "Clip"
        }
      />
      <div
        role="tablist"
        aria-label="Clip settings"
        className="grid grid-cols-4 gap-1 border-line border-b px-3 py-2.5"
      >
        {facets.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={facet === f.id}
            onClick={() => ed.setFacet(f.id)}
            className={cn(
              "flex flex-col items-center gap-0.5 rounded-[var(--radius-control)] py-1.5 font-medium text-[10.5px] text-faint hover:bg-surface hover:text-fg",
              facet === f.id && "bg-surface-2 text-fg shadow-[inset_0_0_0_1px_var(--line-2)]",
            )}
          >
            <f.icon aria-hidden className="size-3.5" />
            {f.label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {facet === "frame" ? (
          <FrameFacet clip={clip} />
        ) : facet === "look" ? (
          <LookFacet clip={clip} />
        ) : facet === "sound" ? (
          <SoundFacet clip={clip} />
        ) : (
          <>
            <SpeedFacet clip={clip} />
            <RampSection clip={clip} />
          </>
        )}
      </div>
      {facet === "look" ? <LookFooter clip={clip} /> : null}
    </>
  );
}

function FrameFacet({ clip }: { clip: EditClip }) {
  const ed = useEditor();
  const slide = useSlide();
  const studio = useStudio();
  const h = ed.doc.settings.height;
  const w = ed.doc.settings.width;
  const tr = clip.transform;
  const set = (path: string, value: unknown) => setFrameOps(clip, path, value, h);
  const size = useMemo(() => {
    if (clip.source.kind !== "media") return null;
    const p = clip.source.path;
    const m = studio?.flatMap((s) => s.media).find((x) => x.path === p);
    return m?.width && m.height ? { w: m.width, h: m.height } : null;
  }, [studio, clip.source]);
  const fill = () => {
    if (!size) return;
    const cw = size.w * (1 - tr.crop.left - tr.crop.right);
    const ch = size.h * (1 - tr.crop.top - tr.crop.bottom);
    const fit = Math.min(w / cw, h / ch);
    const cover = Math.max(w / cw, h / ch);
    ed.apply([
      ...set("transform.scale", Math.round((cover / fit) * 1000) / 1000),
      ...set("transform.x", 0),
      { op: "set", clip: clip.id, path: "transform.y", value: 0 },
    ]);
  };
  const slider = (
    label: string,
    path: string,
    value: number,
    min: number,
    max: number,
    k = 1,
    step = 1,
  ) => (
    <KeyedSlider
      clip={clip}
      label={label}
      path={path}
      value={value}
      min={min}
      max={max}
      k={k}
      step={step}
      ops={(v) => set(path, v)}
    />
  );
  const crop = (side: "left" | "right" | "top" | "bottom", label: string) => (
    <>
      <PropLabel>{label}</PropLabel>
      <SliderField
        label={`Crop ${label}`}
        value={Math.round(tr.crop[side] * 100)}
        min={0}
        max={45}
        onChange={(v) =>
          slide.change([
            { op: "set", clip: clip.id, path: `transform.crop.${side}`, value: v / 100 },
          ])
        }
        onCommit={(v) =>
          slide.commit([
            { op: "set", clip: clip.id, path: `transform.crop.${side}`, value: v / 100 },
          ])
        }
      />
    </>
  );
  return (
    <>
      <InspectorSection
        title="Position and size"
        actions={
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                ed.apply([
                  ...set("transform.scale", 1),
                  ...set("transform.x", 0),
                  ...set("transform.y", 0),
                  { op: "set", clip: clip.id, path: "transform.rotate", value: 0 },
                ])
              }
            >
              Fit
            </Button>
            {size ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={fill}
                title="Zoom so the picture covers the whole frame"
              >
                Fill
              </Button>
            ) : null}
          </>
        }
      >
        <PropGrid>
          <PropLabel>Position</PropLabel>
          <div className="grid grid-cols-2 gap-1.5">
            <AxisField
              axis="x"
              value={Math.round(tr.x)}
              onCommit={(v) => ed.apply(set("transform.x", v))}
            />
            <AxisField
              axis="y"
              value={Math.round(tr.y)}
              onCommit={(v) => ed.apply(set("transform.y", v))}
            />
          </div>
          {slider("Zoom", "transform.scale", tr.scale, 10, 400, 100)}
          {slider("Rotate", "transform.rotate", tr.rotate, -180, 180)}
          {slider("Opacity", "transform.opacity", tr.opacity, 0, 100, 100)}
          <PropLabel>Flip</PropLabel>
          <div className="flex gap-1">
            <Button
              size="sm"
              variant={tr.flipX ? "default" : "ghost"}
              icon={FlipHorizontal}
              aria-pressed={tr.flipX}
              onClick={() =>
                ed.apply([{ op: "set", clip: clip.id, path: "transform.flipX", value: !tr.flipX }])
              }
            >
              Mirror
            </Button>
            <Button
              size="sm"
              variant={tr.flipY ? "default" : "ghost"}
              icon={FlipHorizontal}
              aria-pressed={tr.flipY}
              className="[&_svg]:rotate-90"
              onClick={() =>
                ed.apply([{ op: "set", clip: clip.id, path: "transform.flipY", value: !tr.flipY }])
              }
            >
              Flip
            </Button>
          </div>
        </PropGrid>
      </InspectorSection>
      <InspectorSection title="Crop" defaultOpen={Object.values(tr.crop).some((v) => v > 0)}>
        <PropGrid>
          {crop("left", "Left")}
          {crop("right", "Right")}
          {crop("top", "Top")}
          {crop("bottom", "Bottom")}
        </PropGrid>
      </InspectorSection>
      {ed.pro && clip.source.kind !== "adjust" ? <PipSection clip={clip} size={size} /> : null}
      <FadeSection clip={clip} />
      <KeysSection clip={clip} />
    </>
  );
}

/** Picture-in-picture presets (pro tools): a corner at a third of the frame, the middle, or full. */
function PipSection({ clip, size }: { clip: EditClip; size: { w: number; h: number } | null }) {
  const ed = useEditor();
  const s = ed.doc.settings;
  const tr = clip.transform;
  // The clip's size fitted to the frame at zoom 1 (videos and pictures fit; the rest fill it).
  const cw = size ? size.w * (1 - tr.crop.left - tr.crop.right) : s.width;
  const ch = size ? size.h * (1 - tr.crop.top - tr.crop.bottom) : s.height;
  const fit = Math.min(s.width / cw, s.height / ch);
  const frames = PIPS.map((p) => ({ p, f: pipFrame(p, s, cw * fit, ch * fit) }));
  const now = frames.find(
    ({ f }) =>
      Math.abs(f.x - tr.x) < 1 && Math.abs(f.y - tr.y) < 1 && Math.abs(f.scale - tr.scale) < 0.001,
  );
  return (
    <InspectorSection title="Picture in picture" defaultOpen={!!now && now.p.id !== "full"}>
      <div className="grid grid-cols-3 gap-1">
        {frames.map(({ p, f }) => (
          <Button
            key={p.id}
            size="sm"
            variant={now?.p.id === p.id ? "default" : "ghost"}
            aria-pressed={now?.p.id === p.id}
            onClick={() => ed.apply(pipOps(clip, f))}
          >
            {p.name}
          </Button>
        ))}
      </div>
      <p className="mt-2 text-2xs text-faint leading-4">
        Put it on a track over the main video. Add the Device frame effect to show it on a phone.
      </p>
    </InspectorSection>
  );
}

function FadeSection({ clip }: { clip: EditClip }) {
  const slide = useSlide();
  const len = clipLen(clip);
  const max = Math.max(0.1, Math.min(5, len / 2e6));
  const fade = (path: "fadeIn" | "fadeOut", label: string) => (
    <>
      <PropLabel>{label}</PropLabel>
      <SliderField
        label={label}
        value={Math.round((clip[path] / 1e6) * 10) / 10}
        min={0}
        max={Math.floor(max * 10) / 10}
        step={0.1}
        onChange={(v) =>
          slide.change([{ op: "set", clip: clip.id, path, value: Math.round(v * 1e6) }])
        }
        onCommit={(v) =>
          slide.commit([{ op: "set", clip: clip.id, path, value: Math.round(v * 1e6) }])
        }
      />
    </>
  );
  return (
    <InspectorSection
      title="Fade"
      meta={<span className="text-2xs text-faint">seconds</span>}
      defaultOpen={clip.fadeIn > 0 || clip.fadeOut > 0}
    >
      <PropGrid>
        {fade("fadeIn", "In")}
        {fade("fadeOut", "Out")}
      </PropGrid>
    </InspectorSection>
  );
}

function LookFacet({ clip }: { clip: EditClip }) {
  const ed = useEditor();
  const slide = useSlide();
  const still = useClipStill(ed.engine, clip);
  const preset = lookPreset(clip.look);
  return (
    <>
      <InspectorSection
        title="Look"
        meta={
          preset && preset.preset.id !== "none" ? (
            <span className="text-2xs text-faint">
              Strength {Math.round(preset.strength * 100)}%
            </span>
          ) : null
        }
      >
        <div className="grid grid-cols-4 gap-1.5">
          {LOOKS.map((p) => (
            <button
              key={p.id}
              type="button"
              title={p.name}
              onClick={() => ed.apply(lookOps(clip, lookAt(p, 1)))}
              className="grid justify-items-center gap-0.5"
            >
              <span
                className={cn(
                  "aspect-square w-full overflow-hidden rounded-[var(--radius-control)] border-2 bg-surface-2",
                  preset?.preset.id === p.id ? "border-accent" : "border-transparent",
                )}
              >
                {still ? (
                  <img
                    src={still}
                    alt=""
                    className="size-full object-cover"
                    style={{ filter: lookFilter(p.look) }}
                  />
                ) : null}
              </span>
              <span className="w-full truncate text-center text-[10px] text-muted">{p.name}</span>
            </button>
          ))}
        </div>
        {preset && preset.preset.id !== "none" ? (
          <div className="mt-2">
            <SliderField
              label="Strength"
              value={Math.round(preset.strength * 100)}
              min={0}
              max={100}
              onChange={(v) => slide.change(lookOps(clip, lookAt(preset.preset, v / 100)))}
              onCommit={(v) => slide.commit(lookOps(clip, lookAt(preset.preset, v / 100)))}
            />
          </div>
        ) : null}
      </InspectorSection>
      <InspectorSection title="Adjust">
        <PropGrid>
          {LOOK_KEYS.map((k) => (
            <AdjustRow key={k} clip={clip} k={k} />
          ))}
        </PropGrid>
      </InspectorSection>
      <EffectStack clip={clip} />
      <KeysSection clip={clip} />
    </>
  );
}

function AdjustRow({ clip, k }: { clip: EditClip; k: (typeof LOOK_KEYS)[number] }) {
  return (
    <KeyedSlider
      clip={clip}
      label={LOOK_LABEL[k]}
      path={`look.${k}`}
      value={clip.look[k]}
      min={-100}
      max={100}
      k={100}
      ops={(v) => [{ op: "set", clip: clip.id, path: `look.${k}`, value: v }]}
    />
  );
}

/**
 * A slider for a keyable setting: shows its value at the playhead (keys applied), with ◆ to key
 * it (pro tools). Its ops set the plain value; the editor turns them into keys once it has some.
 */
function KeyedSlider({
  clip,
  label,
  path,
  value,
  min,
  max,
  k = 1,
  step = 1,
  ops,
}: {
  clip: EditClip;
  label: string;
  path: string;
  value: number;
  min: number;
  max: number;
  k?: number;
  step?: number;
  ops: (value: number) => EditOp[];
}) {
  const slide = useSlide();
  const shown = useShown(clip, path, value);
  return (
    <>
      <PropLabel>
        {label}
        <KeyToggle clip={clip} prop={path} />
      </PropLabel>
      <SliderField
        label={label}
        value={Math.round(shown * k * 10) / 10}
        min={min}
        max={max}
        step={step}
        onChange={(v) => slide.change(ops(v / k))}
        onCommit={(v) => slide.commit(ops(v / k))}
      />
    </>
  );
}

function LookFooter({ clip }: { clip: EditClip }) {
  const ed = useEditor();
  const others = ed.doc.tracks
    .filter((t) => t.kind === "video")
    .flatMap((t) => t.clips)
    .filter((c) => c.id !== clip.id);
  return (
    <div className="flex items-center gap-2 border-line border-t px-3 py-2.5">
      <Button
        size="sm"
        variant="ghost"
        disabled={!others.length}
        onClick={() => ed.apply(others.flatMap((c) => lookOps(c, clip.look)))}
      >
        Use on all clips
      </Button>
      <span className="grow" />
      <Button
        size="sm"
        onClick={() => ed.apply(lookOps(clip, lookAt(LOOKS[0] as (typeof LOOKS)[number], 1)))}
      >
        Reset
      </Button>
    </div>
  );
}

function SoundFacet({ clip }: { clip: EditClip }) {
  const ed = useEditor();
  const studio = useStudio();
  const path = clip.source.kind === "media" ? clip.source.path : "";
  const media = studio?.flatMap((s) => s.media).find((m) => m.path === path);
  if (media && media.hasAudio === false) {
    return <p className="p-3 text-muted text-xs">This clip was recorded without sound.</p>;
  }
  const vol = (v: number): EditOp[] => [
    { op: "set", clip: clip.id, path: "volume", value: v / 100 },
  ];
  return (
    <>
      <InspectorSection title="Volume">
        <PropGrid>
          <KeyedSlider
            clip={clip}
            label="Volume"
            path="volume"
            value={clip.volume}
            min={0}
            max={200}
            k={100}
            ops={(v) => vol(v * 100)}
          />
          <PropLabel>Mute</PropLabel>
          <Switch
            checked={clip.volume === 0}
            label="Mute this clip"
            onChange={(m) => ed.apply(vol(m ? 0 : 100))}
          />
        </PropGrid>
      </InspectorSection>
      <FadeSection clip={clip} />
      {clip.source.kind === "media" ? <CleanSection clip={clip} /> : null}
    </>
  );
}

/** Voice clean-up: noise removal and a gate that quiets the gaps between words. */
function CleanSection({ clip }: { clip: EditClip }) {
  const slide = useSlide();
  const set = (key: "gate" | "denoise", v: number): EditOp[] => [
    { op: "set", clip: clip.id, path: `clean.${key}`, value: v / 100 },
  ];
  return (
    <InspectorSection title="Clean up voice">
      <PropGrid>
        <PropLabel>Less noise</PropLabel>
        <SliderField
          label="Less noise"
          value={Math.round(clip.clean.denoise * 100)}
          min={0}
          max={100}
          onChange={(v) => slide.change(set("denoise", v))}
          onCommit={(v) => slide.commit(set("denoise", v))}
        />
        <PropLabel>Quiet gaps</PropLabel>
        <SliderField
          label="Quiet gaps"
          value={Math.round(clip.clean.gate * 100)}
          min={0}
          max={100}
          onChange={(v) => slide.change(set("gate", v))}
          onCommit={(v) => slide.commit(set("gate", v))}
        />
      </PropGrid>
      <p className="mt-2 text-2xs text-faint leading-4">
        Less noise brings steady hiss and hum down. Quiet gaps silences the room between words.
      </p>
    </InspectorSection>
  );
}

const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 4];

function SpeedFacet({ clip }: { clip: EditClip }) {
  const ed = useEditor();
  const set = (s: number) => {
    const v = Math.min(16, Math.max(0.1, Math.round(s * 100) / 100));
    ed.apply(speedOps(ed.doc, clip.id, v));
  };
  return (
    <InspectorSection
      title="Speed"
      meta={<span className="text-2xs text-faint">now {secs(clipLen(clip))} long</span>}
    >
      <div className="grid grid-cols-3 gap-1">
        {SPEEDS.map((s) => (
          <Button
            key={s}
            size="sm"
            variant={clip.speed === s ? "default" : "ghost"}
            aria-pressed={clip.speed === s}
            onClick={() => set(s)}
          >
            {s}×
          </Button>
        ))}
      </div>
      <PropGrid className="mt-2">
        <PropLabel>Custom</PropLabel>
        <NumberField label="×" value={clip.speed} min={0.1} max={16} step={0.05} onCommit={set} />
      </PropGrid>
      <p className="mt-2 text-2xs text-faint leading-4">
        Clips after it on its track move to fit. At other speeds the sound's pitch changes too.
      </p>
      {clip.source.kind === "media" && clip.source.duration !== null ? (
        <PropGrid className="mt-2">
          <PropLabel>Smooth slow-mo</PropLabel>
          <Switch
            checked={clip.blend}
            label="Blend frames when slowed down"
            onChange={(on) => ed.apply([{ op: "set", clip: clip.id, path: "blend", value: on }])}
          />
        </PropGrid>
      ) : null}
    </InspectorSection>
  );
}

/** Speed ramps (pro tools): the clip keeps its length; its pace changes along it. */
function RampSection({ clip }: { clip: EditClip }) {
  const ed = useEditor();
  if (!ed.pro || clip.source.kind !== "media" || clip.source.duration === null) return null;
  const len = clipLen(clip);
  const keys = clip.keyframes.speed ?? [];
  const now = RAMPS.find((r) => r.match(keys, len));
  const use = (r: (typeof RAMPS)[number]) =>
    ed.apply([
      ...keys.map((k): EditOp => ({ op: "removeKeyframe", clip: clip.id, prop: "speed", t: k.t })),
      ...r
        .keys(len)
        .map((key): EditOp => ({ op: "setKeyframe", clip: clip.id, prop: "speed", key })),
      ...(r.id !== "none" && !clip.blend
        ? [{ op: "set" as const, clip: clip.id, path: "blend", value: true }]
        : []),
    ]);
  return (
    <InspectorSection title="Speed ramp">
      <div className="grid grid-cols-2 gap-1">
        {RAMPS.map((r) => (
          <Button
            key={r.id}
            size="sm"
            variant={now?.id === r.id ? "default" : "ghost"}
            aria-pressed={now?.id === r.id}
            onClick={() => use(r)}
          >
            {r.name}
          </Button>
        ))}
      </div>
      <p className="mt-2 text-2xs text-faint leading-4">
        The clip keeps its length and its start and end; the ramp changes the pace in between. Fine
        tune it in Keyframes (Speed). Ramped clips are silent.
      </p>
    </InspectorSection>
  );
}

type Key = { t: number; value: number; ease: Keyframe["ease"] };
const RAMPS: {
  id: string;
  name: string;
  keys: (len: number) => Key[];
  match: (k: Key[], len: number) => boolean;
}[] = [
  { id: "none", name: "Even", keys: () => [], match: (k) => k.length === 0 },
  {
    id: "middle",
    name: "Slow in the middle",
    keys: (l) => [
      { t: 0, value: 2, ease: "inOut" },
      { t: Math.round(l * 0.5), value: 0.3, ease: "inOut" },
      { t: l - 1, value: 2, ease: "inOut" },
    ],
    match: (k) => k.length === 3 && k[1]?.value === 0.3,
  },
  {
    id: "end",
    name: "Slow at the end",
    keys: (l) => [
      { t: 0, value: 1.5, ease: "linear" },
      { t: Math.round(l * 0.6), value: 1.5, ease: "inOut" },
      { t: l - 1, value: 0.25, ease: "inOut" },
    ],
    match: (k) => k.length === 3 && k[2]?.value === 0.25,
  },
  {
    id: "up",
    name: "Speed up",
    keys: (l) => [
      { t: 0, value: 0.3, ease: "in" },
      { t: l - 1, value: 2.5, ease: "in" },
    ],
    match: (k) => k.length === 2 && k[0]?.value === 0.3,
  },
  {
    id: "pause",
    name: "Hit pause",
    keys: (l) => [
      { t: 0, value: 1, ease: "hold" },
      { t: Math.round(l * 0.45), value: 0, ease: "hold" },
      { t: Math.round(l * 0.55), value: 1, ease: "hold" },
    ],
    match: (k) => k.length === 3 && k[1]?.value === 0,
  },
];

// ---- Text -------------------------------------------------------------------------------------

function useGameFonts(): { value: string; label: string }[] {
  const { project } = useEditor();
  const assets = useRpc("index.assets", { project });
  return useMemo(
    () =>
      (assets.data ?? [])
        .filter((a) => a.kind === "font" && !a.path.startsWith(".mosim/"))
        .map((a) => ({ value: a.path, label: `${displayName(a.path)} (game)` })),
    [assets.data],
  );
}

const COLORS = ["#ffffff", "#000000", "#ffd166", "#ff5c7a", "#7ee2a8", "#5ba8f5", "#b18cff"];

function TextPanel({ clip }: { clip: EditClip }) {
  const ed = useEditor();
  const slide = useSlide();
  const fonts = useGameFonts();
  const s = clip.source.kind === "text" ? clip.source : null;
  const [text, setText] = useState(s?.text ?? "");
  useEffect(() => setText(s?.text ?? ""), [s?.text]);
  if (!s) return null;
  const h = ed.doc.settings.height;
  const set = (path: string, value: unknown): EditOp[] => [
    { op: "set", clip: clip.id, path, value },
  ];
  const commitText = () => {
    const t = text.trim() ? text : s.text;
    if (t !== s.text) ed.apply(set("source.text", t));
    else setText(s.text);
  };
  const anim = animOf(clip);
  const fontOptions = [
    { value: "Inter Variable", label: "Inter" },
    { value: "Georgia", label: "Georgia" },
    { value: "Courier New", label: "Courier" },
    { value: "Impact", label: "Impact" },
    ...fonts,
  ];
  if (!fontOptions.some((f) => f.value === s.font))
    fontOptions.push({ value: s.font, label: s.font });
  return (
    <>
      <Head clip={clip} kind="Text" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <InspectorSection title="Words">
          <Textarea
            aria-label="Words"
            value={text}
            rows={3}
            onChange={(e) => setText(e.target.value)}
            onBlur={commitText}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) commitText();
            }}
          />
        </InspectorSection>
        <InspectorSection title="Style">
          <div className="grid grid-cols-3 gap-1.5">
            {TEXT_STYLES.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() =>
                  ed.apply(animFollow(clip, textStyleOps(clip, st, ed.doc.settings), h))
                }
                className="grid aspect-[16/10] place-items-center overflow-hidden rounded-[var(--radius-control)] border border-line bg-stage px-1 hover:border-line-2"
                title={st.name}
              >
                <span
                  className="max-w-full truncate leading-none"
                  style={{
                    color: st.color,
                    fontWeight: st.bold ? 700 : 400,
                    fontSize: Math.max(9, st.size * 110),
                  }}
                >
                  {st.name}
                </span>
              </button>
            ))}
          </div>
          <PropGrid className="mt-2.5">
            <PropLabel>Font</PropLabel>
            <Select
              size="sm"
              label="Font"
              value={s.font}
              onChange={(v) => ed.apply(set("source.font", v))}
              options={fontOptions}
            />
            <PropLabel>Size</PropLabel>
            <SliderField
              label="Size"
              value={Math.round(s.size)}
              min={8}
              max={Math.max(400, Math.round(h / 3))}
              onChange={(v) => slide.change(set("source.size", v))}
              onCommit={(v) => slide.commit(set("source.size", v))}
            />
            <PropLabel>Color</PropLabel>
            <div className="flex flex-wrap items-center gap-1">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Color ${c}`}
                  onClick={() => ed.apply(set("source.color", c))}
                  className={cn(
                    "size-5 rounded-full border border-line-2",
                    s.color.toLowerCase() === c && "outline-2 outline-accent outline-offset-1",
                  )}
                  style={{ background: c }}
                />
              ))}
              <input
                type="color"
                aria-label="Any color"
                value={/^#[0-9a-f]{6}$/i.test(s.color) ? s.color : "#ffffff"}
                onChange={(e) => slide.change(set("source.color", e.target.value))}
                onBlur={(e) => slide.commit(set("source.color", e.target.value))}
                className="size-5 cursor-pointer rounded-full border-0 bg-transparent p-0"
              />
            </div>
            <PropLabel>Bold</PropLabel>
            <Switch
              checked={s.bold}
              label="Bold"
              onChange={(b) => ed.apply(set("source.bold", b))}
            />
            <PropLabel>Align</PropLabel>
            <Segmented
              size="sm"
              value={s.align as "left" | "center" | "right"}
              onChange={(a) => ed.apply(set("source.align", a))}
              options={[
                { value: "left", label: "Left" },
                { value: "center", label: "Center" },
                { value: "right", label: "Right" },
              ]}
            />
            <PropLabel>Position</PropLabel>
            <div className="grid grid-cols-2 gap-1.5">
              <AxisField
                axis="x"
                value={Math.round(clip.transform.x)}
                onCommit={(v) => ed.apply(setFrameOps(clip, "transform.x", v, h))}
              />
              <AxisField
                axis="y"
                value={Math.round(clip.transform.y)}
                onCommit={(v) => ed.apply(setFrameOps(clip, "transform.y", v, h))}
              />
            </div>
          </PropGrid>
        </InspectorSection>
        <InspectorSection title="Comes in">
          <div className="grid grid-cols-5 gap-1">
            {ANIMS.map((a) => (
              <Button
                key={a.id}
                size="sm"
                variant={anim === a.id ? "default" : "ghost"}
                aria-pressed={anim === a.id}
                className="px-1"
                onClick={() => {
                  ed.apply(animOps(clip, a.id, h));
                  ed.engine?.seek(clip.start);
                }}
              >
                {a.name}
              </Button>
            ))}
          </div>
        </InspectorSection>
        <FadeSection clip={clip} />
      </div>
    </>
  );
}

/** Style changes that move a text keep its enter animation. */
function animFollow(clip: EditClip, ops: EditOp[], height: number): EditOp[] {
  const y = ops.find((o) => o.op === "set" && o.path === "transform.y");
  if (y?.op !== "set") return ops;
  return [...ops.filter((o) => o !== y), ...setFrameOps(clip, "transform.y", y.value, height)];
}

// ---- Music ------------------------------------------------------------------------------------

function MusicPanel({ clip }: { clip: EditClip }) {
  const ed = useEditor();
  const slide = useSlide();
  const vol = (v: number): EditOp[] => [
    { op: "set", clip: clip.id, path: "volume", value: v / 100 },
  ];
  const duck = (v: number): EditOp[] => [
    { op: "set", clip: clip.id, path: "duck", value: v / 100 },
  ];
  const videoEnd = ed.doc.tracks
    .filter((t) => t.kind !== "audio")
    .flatMap((t) => t.clips)
    .reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  return (
    <>
      <Head clip={clip} kind="Music" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <InspectorSection title="Volume">
          <PropGrid>
            <PropLabel>Volume</PropLabel>
            <SliderField
              label="Volume"
              value={Math.round(clip.volume * 100)}
              min={0}
              max={200}
              onChange={(v) => slide.change(vol(v))}
              onCommit={(v) => slide.commit(vol(v))}
            />
          </PropGrid>
        </InspectorSection>
        <InspectorSection title="Quieter under other sound">
          <div className="grid gap-2">
            <div className="flex items-center gap-2">
              <Switch
                checked={clip.duck > 0}
                label="Ducking"
                onChange={(on) => ed.apply(duck(on ? 60 : 0))}
              />
              <span className="text-muted text-xs">
                Lower the music while the game's sound plays
              </span>
            </div>
            {clip.duck > 0 ? (
              <SliderField
                label="How much quieter"
                value={Math.round(clip.duck * 100)}
                min={5}
                max={100}
                onChange={(v) => slide.change(duck(v))}
                onCommit={(v) => slide.commit(duck(v))}
              />
            ) : null}
          </div>
        </InspectorSection>
        <CleanSection clip={clip} />
        <InspectorSection title="Length">
          <div className="grid gap-1.5">
            <Button
              size="sm"
              disabled={!videoEnd || clipEnd(clip) <= clip.start}
              onClick={() => ed.apply(fitMusicOps(ed.doc, clip.id))}
            >
              Fit to the video
            </Button>
            <p className="text-2xs text-faint leading-4">
              Ends it with the last picture ({secs(videoEnd)}) and fades it out.
            </p>
          </div>
        </InspectorSection>
        <FadeSection clip={clip} />
        <SpeedFacet clip={clip} />
      </div>
    </>
  );
}

// ---- Nothing or many picked -------------------------------------------------------------------

function EditPanel() {
  const ed = useEditor();
  const { doc } = ed;
  const [name, setName] = useState(doc.name);
  useEffect(() => setName(doc.name), [doc.name]);
  const shape = shapeOfSettings(doc.settings);
  const short = Math.min(doc.settings.width, doc.settings.height);
  const clips = doc.tracks.reduce((n, t) => n + t.clips.length, 0);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="border-line border-b p-3">
        <b className="font-semibold text-fg text-sm">This video</b>
        <p className="text-2xs text-faint">
          {secs(docDuration(doc))} · {clips} clip{clips === 1 ? "" : "s"} · pick a clip to change it
        </p>
      </div>
      <InspectorSection title="Name">
        <Input
          aria-label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            if (name.trim() && name.trim() !== doc.name) ed.apply([{ op: "rename", name }]);
            else setName(doc.name);
          }}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
      </InspectorSection>
      <InspectorSection title="Shape">
        <div className="grid grid-cols-4 gap-1.5">
          {SHAPES.map((x) => (
            <button
              key={x.id}
              type="button"
              title={x.hint}
              aria-pressed={shape === x.id}
              onClick={() =>
                ed.apply([{ op: "settings", settings: shapeSettings(doc.settings, x.id, short) }])
              }
              className={cn(
                "grid justify-items-center gap-1 rounded-[var(--radius-control)] border py-2 text-2xs",
                shape === x.id
                  ? "border-accent/40 bg-selected text-fg"
                  : "border-line text-muted hover:border-line-2",
              )}
            >
              <span
                aria-hidden
                className="rounded-[2px] border border-current"
                style={{
                  width: x.w >= x.h ? 22 : (22 * x.w) / x.h,
                  height: x.w >= x.h ? (22 * x.h) / x.w : 22,
                }}
              />
              {x.id}
            </button>
          ))}
        </div>
        <PropGrid className="mt-2.5">
          <PropLabel>Quality</PropLabel>
          <Select
            size="sm"
            label="Quality"
            value={String(short)}
            onChange={(v) =>
              ed.apply([
                {
                  op: "settings",
                  settings: shapeSettings(doc.settings, shape ?? "16:9", Number(v)),
                },
              ])
            }
            options={[...new Set([...QUALITIES, short])].map((q) => ({
              value: String(q),
              label: q === 2160 ? "4K" : `${q}p`,
            }))}
          />
          <PropLabel>Frames</PropLabel>
          <Segmented
            size="sm"
            value={String(doc.settings.fps) as "30" | "60"}
            onChange={(v) =>
              ed.apply([{ op: "settings", settings: { ...doc.settings, fps: Number(v) } }])
            }
            options={[
              { value: "30", label: "30 fps" },
              { value: "60", label: "60 fps" },
            ]}
          />
          <PropLabel>Size</PropLabel>
          <span className="font-mono text-muted text-xs">
            {doc.settings.width} × {doc.settings.height}
          </span>
        </PropGrid>
        <p className="mt-2 text-2xs text-faint leading-4">
          Clips keep their place from the center; use Fill on a clip to cover a new shape.
        </p>
      </InspectorSection>
    </div>
  );
}

function ManyPanel({ ids }: { ids: string[] }) {
  const ed = useEditor();
  return (
    <div className="grid content-start gap-2 p-3">
      <b className="font-semibold text-fg text-sm">{ids.length} clips picked</b>
      <p className="text-2xs text-faint">Pick one to change it, or group them into one clip.</p>
      <Button
        size="sm"
        icon={Layers}
        className="justify-self-start"
        disabled={!canGroup(ed.doc, ids)}
        title="Group them into one clip you can move, frame and color as one (⌘G)"
        onClick={() => {
          const [id] = freshIds(ed.doc, 1, "g");
          if (!id) return;
          ed.apply(groupOps(ed.doc, ids, id));
          ed.select(new Set([id]));
        }}
      >
        Group into one clip
      </Button>
      <div className="flex gap-1.5">
        <Button
          size="sm"
          icon={Trash2}
          variant="danger"
          onClick={() => {
            ed.apply([{ op: "delete", clips: ids }]);
            ed.select(new Set());
          }}
        >
          Delete
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            ed.apply([{ op: "delete", clips: ids, ripple: true }]);
            ed.select(new Set());
          }}
        >
          Delete and close gaps
        </Button>
      </div>
    </div>
  );
}
