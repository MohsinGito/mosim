import {
  GAP_LABELS,
  type MoveMeasure,
  measureClip,
  measureMove,
  movedJoints,
  Rig,
  type RigData,
  RigPlayer,
} from "@mosim/runtime/rig";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { dragRef } from "@/data/attach";
import { useAnim, useCharacters } from "@/data/project";
import type { DemoLook } from "@/generated/DemoLook";
import {
  Badge,
  Button,
  Field,
  IconButton,
  Input,
  Section,
  Segmented,
  Select,
  Slider,
  Switch,
  Tooltip,
  VirtualList,
} from "@/kit";
import { EyeOff, Film, Pause, Play, RotateCcw, ScanLine } from "@/kit/icons";
import { cn, plural } from "@/lib/utils";
import { RigStage, useLive } from "../rig/RigStage";
import { type ImportedRigSource, type LoadedImportedRig, usePages } from "./load";

/** Outfit group of a skin name: `hair_F_01` → `hair`, `headOrnament_2_G_004` → `headOrnament_2`. */
export function outfitGroup(name: string): string {
  return name.match(/^([A-Za-z]+(?:_\d(?=_))?)/)?.[1] ?? name;
}

/** The bare base body: worn first, so outfits that redraw the same pieces cover it. */
const BASE_GROUP = "body_0";

/** `wear` in layering order for `Rig.wear` (later wins): the base body first, the rest as given. */
export function layered(wear: string[]): string[] {
  const base = wear.filter((s) => outfitGroup(s) === BASE_GROUP);
  return [...base, ...wear.filter((s) => outfitGroup(s) !== BASE_GROUP)];
}

/** Groups that make a complete look when one of each is worn. */
const DEFAULT_GROUPS = ["body_0", "body", "hair", "eye", "brow", "mouth", "faceShape"];

/** A rig's outfits by group (`hair`, `body`…), each group's names in file order. */
function outfitGroups(data: RigData): [string, string[]][] {
  const map = new Map<string, string[]>();
  for (const o of data.outfits.slice(1)) {
    const g = outfitGroup(o.name);
    map.set(g, [...(map.get(g) ?? []), o.name]);
  }
  return [...map].sort((a, b) => a[0].localeCompare(b[0]));
}

/** The first outfit of each group a complete look needs. */
function defaultDress(groups: [string, string[]][]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [g, names] of groups) {
    if (DEFAULT_GROUPS.includes(g) || groups.length <= 2) out[g] = names[0] ?? "";
  }
  return out;
}

/** What a rig wears when nothing was picked (the player's starting look), for `Rig.wear`. */
export function defaultWear(data: RigData): string[] {
  const groups = outfitGroups(data);
  const dress = defaultDress(groups);
  return layered(groups.map(([g]) => dress[g] ?? "").filter(Boolean));
}

/** A move's edits, saved in character.json `clips` (keyed by `from`, else `name`). */
export interface MoveOverride {
  name: string;
  from?: string;
  speed?: number;
  loop?: boolean;
  hidden?: boolean;
}

/** What a imported rig character keeps in its character.json. */
export interface ImportedRigSettings {
  wear?: string[];
  physics?: { weight?: number; wind?: number; gravity?: number };
  clips?: MoveOverride[];
}

/** The setup bounds with room for swings, capes and weapons. */
export function roomy(
  b: { x: number; y: number; width: number; height: number } | undefined,
): { x: number; y: number; width: number; height: number } | null {
  if (!b) return null;
  return {
    x: b.x - b.width * 0.35,
    y: b.y - b.height * 0.04,
    width: b.width * 1.7,
    height: b.height * 1.1,
  };
}

/** Moves shorter than this repeat in the showreel until it has passed. */
const REEL_DWELL = 2.2;

function dressOf(groups: [string, string[]][], wear: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [g] of groups) out[g] = "";
  for (const skin of wear) out[outfitGroup(skin)] = skin;
  return out;
}

const sameWear = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * Plays a Spine rig with Mosim's own runtime: dress it, play any move, x-ray and measure. With
 * `looks` it has a showreel; with `onSettings` the dress, move edits and dangle feel are saved.
 */
export function ImportedRigPlayer({
  source,
  loaded,
  badge,
  looks,
  showreel = false,
  settings,
  onSettings,
  moveRef,
}: {
  source: ImportedRigSource;
  loaded: LoadedImportedRig;
  badge?: ReactNode;
  looks?: DemoLook[];
  /** Start on the first look's showreel. */
  showreel?: boolean;
  settings?: ImportedRigSettings;
  onSettings?: (next: ImportedRigSettings) => void;
  /** What a move row drags into Ask Mosim, when it can be dragged. */
  moveRef?: (move: string) => { ref: string; label: string };
}) {
  const { data, atlas, dangling } = loaded;
  const editable = onSettings !== undefined;
  const groups = useMemo(() => outfitGroups(data), [data]);
  const [dress, setDress] = useState<Record<string, string>>(() => {
    const wear = settings?.wear ?? looks?.[0]?.wear;
    return wear ? dressOf(groups, wear) : defaultDress(groups);
  });
  const worn = useMemo(
    () => layered(groups.map(([g]) => dress[g] ?? "").filter(Boolean)),
    [groups, dress],
  );
  const look = looks?.find((l) => sameWear(l.wear, worn))?.name ?? null;

  const overrides = useMemo(() => settings?.clips ?? [], [settings?.clips]);
  const bySource = useMemo(
    () => new Map(overrides.map((c) => [c.from ?? c.name, c] as const)),
    [overrides],
  );
  const overrideOf = (src: string) => bySource.get(src);
  const shownName = (src: string) => bySource.get(src)?.name ?? src;
  const [showHidden, setShowHidden] = useState(false);
  const hiddenCount = data.clipNames.filter((n) => overrideOf(n)?.hidden).length;

  const rows = useMemo(() => {
    const named = (n: string) => bySource.get(n)?.name ?? n;
    const sorted = [...data.clipNames]
      .filter((n) => showHidden || !bySource.get(n)?.hidden)
      .sort((a, b) => named(a).localeCompare(named(b)));
    const out: ({ kind: "group"; name: string } | { kind: "move"; name: string })[] = [];
    let last = "";
    for (const n of sorted) {
      const shown = named(n);
      const g = shown.includes("/") ? shown.slice(0, shown.indexOf("/")) : "";
      if (g !== last || out.length === 0) {
        out.push({ kind: "group", name: g || "(top)" });
        last = g;
      }
      out.push({ kind: "move", name: n });
    }
    return out;
  }, [data, showHidden, bySource]);

  const firstReel = showreel ? (looks?.[0]?.highlights ?? []) : [];
  const [reel, setReel] = useState<{ moves: string[]; index: number } | null>(
    firstReel.length ? { moves: firstReel, index: 0 } : null,
  );
  const [picked, setPicked] = useState(() => {
    const first = (looks?.find((l) => sameWear(l.wear, worn)) ?? looks?.[0])?.highlights[0];
    if (first && data.clipNames.includes(first)) return first;
    return (
      data.clipNames.find((n) => /idle/.test(n) && !overrideOf(n)?.hidden) ??
      data.clipNames[0] ??
      ""
    );
  });
  const move = reel ? (reel.moves[reel.index] ?? picked) : picked;
  const over = overrideOf(move);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState("1");
  const [xray, setXray] = useState(false);
  const [silhouette, setSilhouette] = useState(false);
  const elapsed = useRef(0);

  const rig = useMemo(() => new Rig(data), [data]);
  const player = useMemo(() => new RigPlayer(rig), [rig]);
  const { pageSource, broken } = usePages(source, loaded.atlas);
  useEffect(() => {
    rig.wear(worn);
  }, [rig, worn]);
  const physics = settings?.physics;
  useEffect(() => {
    rig.dangleWeight = physics?.weight ?? 1;
    rig.wind = physics?.wind ?? 0;
    rig.gravity = physics?.gravity ?? 0;
  }, [rig, physics?.weight, physics?.wind, physics?.gravity]);
  const loop = reel ? true : over?.loop !== false;
  const moveSpeed = over?.speed ?? 1;
  useEffect(() => {
    elapsed.current = 0;
    player.play(move, { loop, speed: moveSpeed });
  }, [player, move, loop, moveSpeed]);

  const clip = data.clip(move);
  const measure = useMemo(() => (clip ? measureClip(clip, data.fps) : null), [clip, data.fps]);
  const posed = useMemo(() => (clip ? movedJoints(clip) : new Set<number>()), [clip]);
  const keyedReaches = useMemo(
    () => (clip ? [...clip.reaches.keys()].map((i) => data.reaches[i]?.name ?? "") : []),
    [clip, data],
  );
  const scrub = useRef<number | null>(null);
  const length = clip?.length ?? 0;
  const activeDangles = rig.data.dangles.filter((d) => rig.active[d.joint]).length;

  const save = (patch: Partial<ImportedRigSettings>) => onSettings?.({ ...settings, ...patch });
  const wearNow = (next: Record<string, string>) => {
    setDress(next);
    if (editable) {
      save({
        wear: layered(groups.map(([g]) => next[g] ?? "").filter(Boolean)),
      });
    }
  };
  const editMove = (src: string, patch: Partial<MoveOverride>) => {
    const current = overrideOf(src) ?? { name: src };
    const next: MoveOverride = { ...current, ...patch };
    if (next.name !== src) next.from = src;
    else delete next.from;
    for (const k of ["speed", "loop", "hidden"] as const) {
      if (next[k] === undefined || (k === "speed" && next.speed === 1)) delete next[k];
      if (k === "loop" && next.loop === true) delete next.loop;
      if (k === "hidden" && next.hidden === false) delete next.hidden;
    }
    const trivial = Object.keys(next).length === 1 && next.name === src;
    const rest = overrides.filter((c) => (c.from ?? c.name) !== src);
    save({ clips: trivial ? rest : [...rest, next] });
  };
  const pick = (name: string) => {
    setReel(null);
    setPicked(name);
    setPlaying(true);
  };
  const playReel = (l: DemoLook) => {
    setDress(dressOf(groups, l.wear));
    if (editable) save({ wear: l.wear });
    if (l.highlights.length) setReel({ moves: l.highlights, index: 0 });
    setPlaying(true);
  };

  return (
    <div className="flex min-h-0 flex-1">
      <nav className="flex w-60 shrink-0 flex-col border-r border-line">
        <div className="grid max-h-[45%] gap-1.5 overflow-auto border-b border-line p-3">
          {looks?.length ? (
            <div className="grid gap-1.5 pb-1.5">
              <p className="text-2xs font-semibold tracking-wide text-faint uppercase">Looks</p>
              <div className="flex flex-wrap gap-1.5">
                {looks.map((l) => (
                  <Button
                    key={l.name}
                    size="sm"
                    variant={look === l.name ? "primary" : "default"}
                    onClick={() => playReel(l)}
                  >
                    {l.name}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
          <p className="text-2xs font-semibold tracking-wide text-faint uppercase">
            Dress · {groups.length} slots
          </p>
          {groups.map(([g, names]) => (
            <Select
              key={g}
              size="sm"
              label={g}
              value={dress[g] || "none"}
              onChange={(v) => wearNow({ ...dress, [g]: v === "none" ? "" : v })}
              options={[
                { value: "none", label: `${g}: none` },
                ...names.map((n) => ({ value: n, label: n })),
              ]}
            />
          ))}
        </div>
        <div className="flex items-center gap-2 px-3 pt-3 pb-1">
          <p className="flex-1 text-2xs font-semibold tracking-wide text-faint uppercase">
            Moves · {data.clipNames.length - hiddenCount}
          </p>
          {hiddenCount ? (
            <button
              type="button"
              onClick={() => setShowHidden((s) => !s)}
              className="text-2xs text-muted hover:text-fg"
            >
              {showHidden ? "Hide hidden" : `${hiddenCount} hidden`}
            </button>
          ) : null}
        </div>
        <VirtualList
          className="min-h-0 flex-1 px-2"
          items={rows}
          getKey={(r) => `${r.kind}:${r.name}`}
          render={(r) => {
            if (r.kind === "group")
              return <p className="px-2 pt-2 font-mono text-2xs text-faint">{r.name}/</p>;
            const shown = shownName(r.name);
            const hidden = overrideOf(r.name)?.hidden;
            const drag = moveRef?.(r.name);
            return (
              <button
                type="button"
                {...(drag ? dragRef(drag.ref, drag.label) : {})}
                onClick={() => pick(r.name)}
                className={cn(
                  "flex h-7 w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-left font-mono text-xs",
                  r.name === move
                    ? "bg-surface-3 text-fg"
                    : "text-muted hover:bg-surface-2 hover:text-fg",
                  hidden && "opacity-50",
                )}
              >
                <span className="min-w-0 flex-1 truncate">
                  {shown.slice(shown.indexOf("/") + 1)}
                </span>
                {hidden ? <EyeOff className="size-3 shrink-0" /> : null}
              </button>
            );
          }}
        />
      </nav>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
          <IconButton
            icon={playing ? Pause : Play}
            label={playing ? "Pause" : "Play"}
            onClick={() => setPlaying((p) => !p)}
          />
          <Scrub
            read={() => {
              const t = scrub.current ?? player.current()?.time ?? 0;
              return length ? t % length : 0;
            }}
            length={length}
            fps={data.fps}
            onChange={(v) => {
              setPlaying(false);
              setReel(null);
              setPicked(move);
              scrub.current = v;
            }}
          />
          <Segmented
            size="sm"
            label="Speed"
            value={speed}
            onChange={setSpeed}
            options={["0.25", "0.5", "1", "2"].map((r) => ({ value: r, label: `${r}×` }))}
          />
          <IconButton
            icon={ScanLine}
            label="X-ray"
            active={xray}
            onClick={() => setXray((x) => !x)}
          />
          <span className="flex items-center gap-1.5 text-xs text-muted">
            <Switch label="Silhouette" checked={silhouette} onChange={setSilhouette} />
            Silhouette
          </span>
          {looks?.length ? (
            <IconButton
              icon={Film}
              label={reel ? "Stop the showreel" : "Showreel"}
              active={reel !== null}
              onClick={() => {
                if (reel) {
                  setPicked(move);
                  setReel(null);
                } else {
                  const l = looks.find((x) => x.name === look) ?? looks[0];
                  if (l) setReel({ moves: l.highlights, index: 0 });
                  setPlaying(true);
                }
              }}
            />
          ) : null}
          {broken.length || badge ? (
            <span className="ml-auto flex items-center gap-2">
              {broken.length ? (
                <Tooltip
                  content={`Not drawn: these atlas pages are missing or are stand-ins in the export (${broken.join(", ")}). Export them again to see those pieces.`}
                >
                  <span>
                    <Badge tone="warn">{plural(broken.length, "page")} missing</Badge>
                  </span>
                </Tooltip>
              ) : null}
              {badge}
            </span>
          ) : null}
        </div>
        <div className="relative min-h-0 flex-1">
          <RigStage
            rig={rig}
            resolve={(img) => atlas.regions.get(img)}
            pageSource={pageSource}
            silhouette={silhouette}
            bounds={roomy(data.bounds)}
            fitKey={source.key}
            tick={(dt) => {
              if (scrub.current !== null) {
                player.seek(scrub.current);
                scrub.current = null;
                player.apply();
                rig.update(0, "hold");
              } else if (playing) {
                const step = dt * Number(speed);
                player.update(step);
                if (reel) {
                  elapsed.current += step;
                  const once = length / Math.max(0.05, moveSpeed);
                  if (elapsed.current >= Math.max(once, REEL_DWELL)) {
                    elapsed.current = 0;
                    setReel((r) => (r ? { ...r, index: (r.index + 1) % r.moves.length } : r));
                  }
                }
              } else {
                player.apply();
                rig.update(0, "hold");
              }
            }}
            liveOverlay={xray}
            overlay={(api) => (
              <>
                {reel ? (
                  <div className="pointer-events-none absolute top-3 left-3 grid gap-1">
                    <span className="font-mono text-sm text-fg">{shownName(move)}</span>
                    <span className="flex gap-1">
                      {reel.moves.map((m, i) => (
                        <span
                          key={m}
                          className={cn(
                            "h-1 w-5 rounded-full",
                            i === reel.index ? "bg-accent" : "bg-line-2",
                          )}
                        />
                      ))}
                    </span>
                  </div>
                ) : null}
                {xray ? (
                  <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
                    {rig.data.joints.map((j, i) => {
                      if (j.parent < 0 || !rig.active[i]) return null;
                      const [ax, ay] = api.toScreen(rig.origin(j.parent));
                      const [bx, by] = api.toScreen(rig.origin(i));
                      const tone = posed.has(i)
                        ? "stroke-accent"
                        : dangling.has(i)
                          ? "stroke-iris"
                          : "stroke-faint";
                      return (
                        <line
                          key={j.name}
                          x1={ax}
                          y1={ay}
                          x2={bx}
                          y2={by}
                          className={tone}
                          strokeWidth={posed.has(i) ? 2 : 1}
                        />
                      );
                    })}
                  </svg>
                ) : null}
              </>
            )}
          />
        </div>
      </div>

      <aside className="flex w-[320px] shrink-0 flex-col overflow-auto border-l border-line bg-surface">
        <div className="grid gap-6 p-4">
          {editable && move ? (
            <MoveEdits
              key={move}
              src={move}
              override={over}
              taken={(name) => data.clipNames.some((n) => n !== move && shownName(n) === name)}
              onStart={() => {
                if (reel) {
                  setPicked(move);
                  setReel(null);
                }
              }}
              onChange={(patch) => editMove(move, patch)}
            />
          ) : null}
          {editable ? (
            <Section title="Hair & cloth">
              <div className="grid gap-3">
                <Knob
                  label="Weight"
                  value={physics?.weight ?? 1}
                  format={(v) => `${v.toFixed(2)}×`}
                  min={0}
                  max={2}
                  step={0.05}
                  onChange={(v) => save({ physics: { ...physics, weight: v } })}
                />
                <Knob
                  label="Wind"
                  value={physics?.wind ?? 0}
                  min={-10}
                  max={10}
                  step={0.5}
                  onChange={(v) => save({ physics: { ...physics, wind: v } })}
                />
                <Knob
                  label="Gravity"
                  value={physics?.gravity ?? 0}
                  min={-10}
                  max={10}
                  step={0.5}
                  onChange={(v) => save({ physics: { ...physics, gravity: v } })}
                />
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => rig.resetDangles()}>
                    Settle
                  </Button>
                  {physics ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={RotateCcw}
                      onClick={() => {
                        const { physics: _, ...rest } = settings ?? {};
                        onSettings?.(rest);
                      }}
                    >
                      As authored
                    </Button>
                  ) : null}
                </div>
                <p className="text-2xs text-faint">
                  {activeDangles} dangles move by themselves; nothing here is keyed.
                </p>
              </div>
            </Section>
          ) : null}
          <Section title="X-ray">
            <div className="grid gap-1.5 text-xs text-muted">
              <p>
                <span className="text-accent">■</span> {posed.size} joints posed by this move (of{" "}
                {data.joints.length})
              </p>
              <p>
                <span className="text-iris">■</span> {activeDangles} dangles on the worn outfits (
                {data.dangles.length} in the rig) move themselves
              </p>
              <p>
                Handles keyed:{" "}
                {keyedReaches.length ? (
                  <span className="font-mono text-fg">{keyedReaches.join(", ")}</span>
                ) : (
                  "none (all free)"
                )}
              </p>
              <p className="text-faint">
                A body is small: a few dozen joints carry the move, the rest are hair and cloth.
              </p>
            </div>
          </Section>
          {measure ? <MeasurePanel measure={measure} /> : null}
        </div>
      </aside>
    </div>
  );
}

/** The scrub bar and frame count: they follow the playing move on their own, every frame. */
function Scrub({
  read,
  length,
  fps,
  onChange,
}: {
  read: () => number;
  length: number;
  fps: number;
  onChange: (t: number) => void;
}) {
  const t = useLive(() => Math.round(read() * fps) / fps, true);
  return (
    <>
      <Slider
        label="Scrub"
        className="w-48"
        value={t}
        min={0}
        max={Math.max(0.01, length)}
        step={1 / fps}
        onChange={onChange}
      />
      <span className="w-24 font-mono text-2xs text-faint">
        {Math.round(t * fps)} / {Math.round(length * fps)} f
      </span>
    </>
  );
}

/** Rename, speed, loop and hide one move (saved in character.json `clips`). */
function MoveEdits({
  src,
  override,
  taken,
  onStart,
  onChange,
}: {
  src: string;
  override: MoveOverride | undefined;
  taken: (name: string) => boolean;
  /** Editing begins (the showreel stops on this move). */
  onStart: () => void;
  onChange: (patch: Partial<MoveOverride>) => void;
}) {
  const [name, setName] = useState(override?.name ?? src);
  const clash = name.trim() !== (override?.name ?? src) && taken(name.trim());
  const commit = () => {
    const next = name.trim();
    if (!next || clash) {
      setName(override?.name ?? src);
      return;
    }
    if (next !== (override?.name ?? src)) onChange({ name: next });
  };
  return (
    <Section title="This move">
      {/* Any edit pins the move, so the showreel can't swap it mid-edit. */}
      <div className="grid gap-3" onFocusCapture={onStart} onPointerDownCapture={onStart}>
        <Field label="Name">
          <Input
            mono
            aria-label="Move name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
            }}
          />
        </Field>
        {clash ? <p className="text-2xs text-bad">Another move has that name.</p> : null}
        {(override?.name ?? src) !== src ? (
          <p className="text-2xs text-faint">
            Was <span className="font-mono">{src}</span>
          </p>
        ) : null}
        <Knob
          label="Speed"
          value={override?.speed ?? 1}
          format={(v) => `${v.toFixed(2)}×`}
          min={0.25}
          max={3}
          step={0.05}
          onChange={(v) => onChange({ speed: v })}
        />
        <div className="flex flex-wrap items-center gap-4 text-xs text-muted">
          <span className="flex items-center gap-1.5">
            <Switch
              label="Loop"
              checked={override?.loop !== false}
              onChange={(on) => onChange({ loop: on })}
            />
            Loop
          </span>
          <span className="flex items-center gap-1.5">
            <Switch
              label="Hidden"
              checked={override?.hidden === true}
              onChange={(on) => onChange({ hidden: on })}
            />
            Hide from the list
          </span>
        </div>
      </div>
    </Section>
  );
}

/** A slider with its name and value above it. */
function Knob({
  label,
  value,
  format = (v) => String(v),
  ...rest
}: {
  label: string;
  value: number;
  format?: (v: number) => string;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  return (
    <div className="grid gap-1.5">
      <span className="flex justify-between text-xs">
        <span className="text-muted">{label}</span>
        <span className="font-mono text-fg">{format(value)}</span>
      </span>
      <Slider label={label} value={value} {...rest} />
    </div>
  );
}

function Bars({ a, b }: { a: MoveMeasure; b: MoveMeasure | null }) {
  const total = (m: MoveMeasure) => m.gaps.reduce((s, n) => s + n, 0) || 1;
  return (
    <div className="grid gap-1">
      {GAP_LABELS.map((label, i) => (
        <div key={label} className="grid grid-cols-[44px_1fr] items-center gap-2">
          <span className="text-right font-mono text-2xs text-faint">{label} f</span>
          <div className="grid gap-0.5">
            <span
              className="h-1.5 rounded-full bg-muted"
              style={{ width: `${((a.gaps[i] ?? 0) / total(a)) * 100}%` }}
            />
            {b ? (
              <span
                className="h-1.5 rounded-full bg-accent"
                style={{ width: `${((b.gaps[i] ?? 0) / total(b)) * 100}%` }}
              />
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Timing numbers beside one of our moves (the same numbers `mosim anim measure` prints). */
function MeasurePanel({ measure }: { measure: MoveMeasure }) {
  const characters = useCharacters();
  const rigs = (characters ?? []).filter((c) => (c.data as { dim?: string } | null)?.dim === "rig");
  const [charId, setCharId] = useState<string>("");
  const anim = useAnim(charId || null);
  const [ours, setOurs] = useState<string>("");
  const other = useMemo(() => {
    const m = anim?.moves.find((x) => x.name === ours);
    return m?.data ? measureMove(m.data as never) : null;
  }, [anim, ours]);
  const rows: [string, (m: MoveMeasure) => string][] = [
    ["Length", (m) => `${m.length.toFixed(2)} s · ${m.frames} f`],
    ["Joints moved", (m) => String(m.jointsMoved)],
    ["Keys / second", (m) => m.keysPerSecond.toFixed(0)],
    ["Median gap", (m) => `${m.medianGap} f`],
    [
      "Linear / stepped / bezier",
      (m) => `${pct(m.curves.linear)} / ${pct(m.curves.stepped)} / ${pct(m.curves.bezier)}`,
    ],
  ];
  return (
    <Section title="Measure">
      <div className="grid gap-3">
        <div className="grid gap-1 text-xs">
          {rows.map(([label, f]) => (
            <div key={label} className="grid grid-cols-[1fr_auto] gap-2">
              <span className="text-muted">{label}</span>
              <span className="text-right font-mono text-fg">
                {f(measure)}
                {other ? <span className="block text-accent">{f(other)}</span> : null}
              </span>
            </div>
          ))}
        </div>
        <div className="grid gap-1">
          <span className="text-xs font-medium text-muted">Gaps between keys</span>
          <Bars a={measure} b={other} />
        </div>
        <div className="grid gap-1.5">
          <span className="text-xs font-medium text-muted">Side by side with one of yours</span>
          {rigs.length === 0 ? (
            <p className="text-xs text-faint">
              No rigged characters yet. Make one, then compare its moves here.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              <Select
                size="sm"
                label="Character"
                value={charId || "none"}
                onChange={(v) => {
                  setCharId(v === "none" ? "" : v);
                  setOurs("");
                }}
                options={[
                  { value: "none", label: "Character…" },
                  ...rigs.map((c) => ({ value: c.id, label: c.id })),
                ]}
              />
              <Select
                size="sm"
                label="Move"
                value={ours || "none"}
                onChange={(v) => setOurs(v === "none" ? "" : v)}
                options={[
                  { value: "none", label: "Move…" },
                  ...(anim?.moves ?? []).map((m) => ({ value: m.name, label: m.name })),
                ]}
              />
            </div>
          )}
          <p className="text-2xs text-faint">
            Grey is this rig; <span className="text-accent">accent</span> is yours, counted from its
            poses. Learn from the numbers, never copy keys.
          </p>
        </div>
      </div>
    </Section>
  );
}
