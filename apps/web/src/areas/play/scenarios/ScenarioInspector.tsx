import type { FeelKnobs, Json, JsonObject, PatchOp } from "@mosim/runtime";
import { readKnobs } from "@mosim/runtime";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useConfigs, useContent, useKit, useProjectId } from "@/data/project";
import type { Scenario } from "@/generated/Scenario";
import type { ScenarioEvent } from "@/generated/ScenarioEvent";
import type { Shown } from "@/generated/Shown";
import { Button, IconButton, InspectorSection, PanelHead, Slider, Spinner, Tooltip } from "@/kit";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Film,
  Gauge,
  Play,
  RotateCcw,
  Settings as Settings2,
  Sparkles,
  SquareTerminal,
  Undo2,
  X,
  Zap,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { empty, type Field, InputControl } from "../actions/ActionsPanel";
import { KnobControl } from "../configs/KnobControl";
import { ScrubField } from "../configs/KnobList";
import { KnobScenarios } from "../configs/KnobScenarios";
import { formatValue, fullPath, sameValue } from "../configs/model";
import { SESSION, useTuning } from "../configs/store";
import { KnobsPanel, newProfile, PROFILE_FILE } from "../feel/Knobs";
import { LayerPanel, type Patch } from "../feel/LayerPanel";
import { LAYER_TONE } from "../feel/model";
import { patchContent, type Session, sendLink, useContentFile, useFileOf } from "../link";
import { scenarioPicture, useScenariosState } from "../ScenarioTiles";
import { chaptersOf, knobsUsed, noteOf, scenarioName } from "./model";
import { scenarioTone } from "./ScenarioList";
import { referAgent, useScenarioInputs, useScenarioPick } from "./store";

const STATUS: Record<Scenario["play"], string> = {
  works: "works",
  broken: "broken",
  "looks-different": "looks different",
  "not-checked": "not checked",
};

/** The layers of a feel file that are objects. */
function layersOf(feel: JsonObject | undefined): JsonObject[] {
  return (Array.isArray(feel?.layers) ? feel.layers : []).filter(
    (l): l is JsonObject => !!l && typeof l === "object" && !Array.isArray(l),
  );
}

/** How long after the last change to a "Start with" box the Scenario plays again. */
const REPLAY_MS = 500;

/**
 * The Scenarios tab's right side (doc 29): everything the user can do with the picked Scenario,
 * top to bottom: what it starts with, events to fire while it runs, the moments it played (each
 * opens its effects), and the settings it shows. Sections with nothing in them stay hidden.
 */
export function ScenarioInspector({
  scenario,
  session,
  onReplay,
  onSelect,
}: {
  scenario: Scenario | undefined;
  session: Session | undefined;
  onReplay: () => void;
  /** Plays another Scenario (one of this one's chapters). */
  onSelect: (id: string) => void;
}) {
  const pick = useScenarioPick((p) => p.pick);
  const setPick = useScenarioPick((p) => p.setPick);
  if (!scenario) {
    return (
      <div className="flex h-full flex-col bg-bg">
        <PanelHead title="Scenario" />
        <p className="p-3 text-sm text-faint">Pick a scenario on the left to play it here.</p>
      </div>
    );
  }
  const [kind, ...rest] = (pick ?? "").split(":");
  if (kind === "effect") {
    const moment = rest.slice(0, -1).join(":");
    return (
      <div className="flex h-full min-h-0 flex-col bg-bg">
        <EffectPanel
          moment={moment}
          index={Number(rest.at(-1))}
          onBack={() => setPick(`moment:${moment}`)}
        />
      </div>
    );
  }
  if (kind === "moment")
    return (
      <div className="flex h-full min-h-0 flex-col bg-bg">
        <MomentPanel
          moment={rest.join(":")}
          session={session?.id ?? SESSION}
          onBack={() => setPick(null)}
          onEffect={(i) => setPick(`effect:${rest.join(":")}:${i}`)}
        />
      </div>
    );
  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <ScenarioPanel
        scenario={scenario}
        session={session}
        onReplay={onReplay}
        onSelect={onSelect}
      />
    </div>
  );
}

/** A head with a way back to where it was opened from. */
function BackHead({ title, onBack }: { title: ReactNode; onBack: () => void }) {
  return (
    <PanelHead className="pl-1">
      <span className="flex min-w-0 items-center gap-1">
        <IconButton size="sm" icon={ArrowLeft} label="Back" onClick={onBack} />
        <span className="truncate text-xs font-semibold text-fg">{title}</span>
      </span>
    </PanelHead>
  );
}

/** A row in a section: a name on the left, controls on the right. */
function Row({
  children,
  picked,
  onClick,
  end,
}: {
  children: ReactNode;
  picked?: boolean;
  onClick?: () => void;
  end?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "group flex min-h-8 items-center gap-2 rounded-[var(--radius-control)] px-2 text-sm",
        onClick && "hover:bg-surface",
        picked && "bg-selected hover:bg-selected",
      )}
    >
      {onClick ? (
        <button
          type="button"
          onClick={onClick}
          className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left text-muted hover:text-fg"
        >
          {children}
        </button>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-muted">{children}</span>
      )}
      {end}
    </div>
  );
}

/** A section of the Scenario panel: a heading that folds it, then its content. */
function Section({
  title,
  icon: Icon,
  actions,
  children,
}: {
  title: string;
  icon: typeof Zap;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section className="grid gap-2 border-b border-line px-3 py-2.5">
      <header className="flex h-5 items-center gap-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex flex-1 items-center gap-1.5 text-[10.5px] font-semibold tracking-wider text-faint uppercase hover:text-muted"
        >
          <Chevron aria-hidden className="size-3" />
          <Icon aria-hidden className="size-3.5" />
          {title}
        </button>
        {open ? actions : null}
      </header>
      {open ? children : null}
    </section>
  );
}

function ScenarioPanel({
  scenario: s,
  session,
  onReplay,
  onSelect,
}: {
  scenario: Scenario;
  session: Session | undefined;
  onReplay: () => void;
  onSelect: (id: string) => void;
}) {
  const project = useProjectId();
  const list = useScenariosState()?.scenarios ?? [];
  const fileId = s.chapterOf ?? s.id;
  const file = list.find((x) => x.id === fileId) ?? s;
  const chapters = chaptersOf(list, fileId);
  const live = Boolean(session?.connected);
  const tone = scenarioTone(s);
  const problems = [...s.problems.map((p) => p.message), ...s.playProblems];
  const note = noteOf(s.trace);
  const moments = s.trace?.moments ?? [];
  const setPick = useScenarioPick((p) => p.setPick);
  const picture = project ? scenarioPicture(project, s) : undefined;
  const name = scenarioName(file);
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {/* The situation itself, big: its picture, name and how it's doing. */}
      <div className="relative h-28 w-full overflow-hidden border-b border-line bg-surface">
        {picture ? (
          <img
            src={picture}
            alt=""
            draggable={false}
            className="absolute inset-0 size-full object-cover"
          />
        ) : (
          <div className="dot-grid absolute inset-0" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-bg via-bg/50 to-transparent" />
        <Tooltip content="Open the agent's terminal with this scenario in it">
          <button
            type="button"
            aria-label="Tell the agent about this scenario"
            onClick={() => referAgent(`scenario:${s.id}`)}
            className="absolute top-2 right-2 grid size-7 place-items-center rounded-full border border-line-2 bg-bg/70 text-muted backdrop-blur hover:bg-bg hover:text-fg"
          >
            <SquareTerminal aria-hidden className="size-3.5" />
          </button>
        </Tooltip>
        <div className="absolute inset-x-0 bottom-0 grid gap-0.5 px-3 pb-2.5">
          <span className="flex items-center gap-1.5 text-2xs text-muted">
            <span className={cn("size-1.5 shrink-0 rounded-full", DOT[tone])} />
            {s.link === "broken" ? "Broken" : STATUS[s.play]}
            {s.chapterOf ? <span className="text-faint">· {scenarioName(s)}</span> : null}
          </span>
          <h2 className="truncate text-base leading-tight font-semibold text-fg">{name}</h2>
          {note && note !== name ? <p className="truncate text-xs text-muted">{note}</p> : null}
        </div>
      </div>
      {problems.length > 0 ? (
        <div className="m-3.5 mb-0 grid gap-1.5 rounded-[var(--radius-card)] bg-bad/10 p-3">
          {problems.slice(0, 3).map((p) => (
            <span key={p} className="text-xs text-bad">
              {p}
            </span>
          ))}
        </div>
      ) : null}
      {chapters.length > 0 ? (
        <Section title="Jump to" icon={Film}>
          <Beats
            beats={[file, ...chapters]}
            current={s.id}
            first={file.id}
            onPick={(id) => (id === s.id ? onReplay() : onSelect(id))}
          />
        </Section>
      ) : null}
      <StartWith scenario={s} onReplay={onReplay} />
      {s.events.length > 0 ? (
        <Section title="Events" icon={Zap}>
          {!live ? <span className="text-xs text-faint">Play the game to fire these.</span> : null}
          <div className="grid grid-cols-2 gap-2">
            {s.events.map((e) => (
              <EventTile key={e.id} event={e} live={live} />
            ))}
          </div>
        </Section>
      ) : null}
      {moments.length > 0 ? (
        <Section title="Moments" icon={Sparkles}>
          <div className="flex flex-wrap gap-1.5">
            {moments.map((m) => (
              <button
                key={m}
                type="button"
                {...dragRef(`moment:${m}`, m)}
                onClick={() => setPick(`moment:${m}`)}
                className="flex h-7 items-center gap-1 rounded-full border border-line-2 bg-surface pr-2 pl-3 text-xs text-muted hover:bg-surface-2 hover:text-fg"
              >
                {m}
                <ChevronRight aria-hidden className="size-3 text-faint" />
              </button>
            ))}
          </div>
        </Section>
      ) : null}
      <Settings scenario={s} session={session} />
    </div>
  );
}

const DOT: Record<string, string> = {
  ok: "bg-ok",
  bad: "bg-bad",
  warn: "bg-warn",
  neutral: "bg-faint",
};

/**
 * A Scenario's jump points, one slim card per row: its picture, name, and one line of what it
 * sets up, plays and lets you tune. The one the game is on is lit; clicking it plays it again.
 */
function Beats({
  beats,
  current,
  first,
  onPick,
}: {
  beats: Scenario[];
  current: string;
  first: string;
  onPick: (id: string) => void;
}) {
  const project = useProjectId();
  const files = useConfigs()?.files;
  return (
    <div className="grid gap-1">
      {beats.map((b, i) => {
        const on = b.id === current;
        const picture = project ? scenarioPicture(project, b) : undefined;
        const settings = knobsUsed(files ?? [], b.id).length;
        const about = [
          noteOf(b.trace),
          ...(b.trace?.moments.length ? [`plays ${b.trace.moments.join(", ")}`] : []),
          ...(settings > 0 ? [`${settings} ${settings === 1 ? "setting" : "settings"}`] : []),
        ].filter(Boolean);
        return (
          <button
            key={b.id}
            type="button"
            {...dragRef(`scenario:${b.id}`, scenarioName(b))}
            onClick={() => onPick(b.id)}
            title={on ? "Play it again" : `Jump to ${scenarioName(b)}`}
            className={cn(
              "group flex items-center gap-2.5 rounded-[var(--radius-control)] border p-1 pr-2 text-left hover:bg-surface",
              on ? "border-accent/50 bg-selected hover:bg-selected" : "border-transparent",
            )}
          >
            <span className="dot-grid relative block h-9 w-14 shrink-0 overflow-hidden rounded-[var(--radius-small)] bg-bg">
              {picture ? (
                <img
                  src={picture}
                  alt=""
                  draggable={false}
                  className="absolute inset-0 size-full object-cover"
                />
              ) : null}
              <span className="absolute inset-0 grid place-items-center bg-bg/50 opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover:opacity-100">
                <Play aria-hidden className="size-3 text-fg" />
              </span>
            </span>
            <span className="grid min-w-0 flex-1">
              <span
                className={cn(
                  "flex items-center gap-1.5 truncate text-[13px] font-medium",
                  on ? "text-fg" : "text-muted group-hover:text-fg",
                )}
              >
                <span className={cn("font-mono text-2xs", on ? "text-accent" : "text-faint")}>
                  {String(i + 1).padStart(2, "0")}
                </span>
                <span className="truncate">
                  {b.id === first ? "From the start" : scenarioName(b)}
                </span>
              </span>
              <span className="truncate text-2xs text-faint">
                {about.length > 0 ? about.join(" · ") : "Play it once to see what happens"}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * "Start with": the boxes the Scenario's file offers (`export const inputs`). A change plays it
 * again from the start with the new values; the arrow goes back to its defaults.
 */
function StartWith({ scenario: s, onReplay }: { scenario: Scenario; onReplay: () => void }) {
  const fields = Object.entries(s.inputs ?? {}) as [string, Field][];
  const values = useScenarioInputs((v) => v.values[s.path]);
  const set = useScenarioInputs((v) => v.set);
  const reset = useScenarioInputs((v) => v.reset);
  const timer = useRef<number | undefined>(undefined);
  const replay = useRef(onReplay);
  replay.current = onReplay;
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (fields.length === 0) return null;
  const later = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => replay.current(), REPLAY_MS);
  };
  const changed = values && Object.keys(values).length > 0;
  return (
    <Section
      title="Start with"
      icon={Gauge}
      actions={
        changed ? (
          <IconButton
            size="sm"
            icon={RotateCcw}
            label="Back to its defaults"
            onClick={() => {
              reset(s.path);
              later();
            }}
          />
        ) : null
      }
    >
      <div className="grid gap-px overflow-hidden rounded-[var(--radius-card)] border border-line bg-line">
        {fields.map(([key, f]) => {
          const label = f.label ?? key;
          return (
            <div key={key} className="flex items-center gap-3 bg-surface px-3 py-1.5 text-[13px]">
              <span className="min-w-0 flex-1 truncate text-muted">{label}</span>
              <span className="w-28 shrink-0">
                <InputControl
                  input={f}
                  label={label}
                  value={values?.[key] ?? f.default ?? empty(f)}
                  onChange={(v) => {
                    set(s.path, key, v);
                    later();
                  }}
                />
              </span>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

type Ran = { ok: boolean; message: string };

/** One event as a big button that fires it in the running game, its boxes, and what it said. */
function EventTile({ event: e, live }: { event: ScenarioEvent; live: boolean }) {
  const project = useProjectId();
  const fields = Object.entries(e.inputs ?? {}) as [string, Field][];
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    Object.fromEntries(fields.map(([k, f]) => [k, f.default ?? empty(f)])),
  );
  const [busy, setBusy] = useState(false);
  const [ran, setRan] = useState<Ran | undefined>();
  const fire = () => {
    if (!project || busy || !live) return;
    setBusy(true);
    rpc("action.run", { project, id: e.id, inputs: values })
      .then((r) => setRan({ ok: true, message: r.message }))
      .catch((err: Error) => setRan({ ok: false, message: err.message }))
      .finally(() => setBusy(false));
  };
  return (
    <div
      className={cn(
        "grid content-start gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-2",
        fields.length > 0 && "col-span-2",
      )}
    >
      <button
        type="button"
        onClick={fire}
        disabled={!live || busy}
        className="group flex items-center gap-2.5 text-left disabled:cursor-default disabled:opacity-50"
      >
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent/15 text-accent transition-transform duration-[var(--dur-fast)] group-enabled:group-hover:scale-110 group-enabled:group-active:scale-95">
          {busy ? <Spinner className="size-3.5" /> : <Zap aria-hidden className="size-4" />}
        </span>
        <span className="min-w-0 flex-1 text-sm leading-tight font-medium text-fg">{e.name}</span>
      </button>
      {fields.map(([key, f]) => {
        const label = f.label ?? key;
        return (
          <div key={key} className="flex items-center gap-2 text-xs text-muted">
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <span className="w-28 shrink-0">
              <InputControl
                input={f}
                label={label}
                value={values[key]}
                onChange={(v) => setValues((x) => ({ ...x, [key]: v }))}
              />
            </span>
          </div>
        );
      })}
      {ran ? (
        <p className={cn("flex items-start gap-1.5 text-xs", ran.ok ? "text-muted" : "text-bad")}>
          {ran.ok ? (
            <Check aria-hidden className="mt-px size-3 shrink-0 text-ok" />
          ) : (
            <X aria-hidden className="mt-px size-3 shrink-0" />
          )}
          {ran.message || (ran.ok ? "Done" : "It didn't work")}
        </p>
      ) : null}
    </div>
  );
}

/** The settings that name this Scenario as where they show, live in the game. */
function Settings({ scenario: s, session }: { scenario: Scenario; session: Session | undefined }) {
  const { files, currentOf, change, was: before } = useTuning(session);
  const knobs = useMemo(() => knobsUsed(files, s.id), [files, s.id]);
  if (knobs.length === 0) return null;
  return (
    <Section title="Settings" icon={Settings2}>
      <div className="grid gap-px overflow-hidden rounded-[var(--radius-card)] border border-line bg-line">
        {knobs.map((k) => {
          const f = files.find((x) => x.knobs.includes(k));
          const value = currentOf(k);
          const was = before[fullPath(k)];
          const changed = was !== undefined && !sameValue(was, value);
          return (
            <div key={fullPath(k)} className="grid gap-1.5 bg-surface px-3 py-2.5">
              <div className="flex items-baseline gap-2">
                <span
                  className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg"
                  title={k.says ?? undefined}
                >
                  {k.name}
                </span>
                {changed ? (
                  <button
                    type="button"
                    onClick={() => change(f, k, was as Json)}
                    title={`Back to ${formatValue(was, k)}`}
                    className="flex items-center gap-1 text-2xs text-faint hover:text-fg"
                  >
                    <span className="font-mono line-through">{formatValue(was, k)}</span>
                    <Undo2 aria-hidden className="size-3" />
                  </button>
                ) : null}
                {typeof value !== "object" ? (
                  <span
                    className={cn(
                      "rounded-[var(--radius-small)] px-1.5 py-0.5 font-mono text-xs",
                      changed ? "bg-warn/15 text-warn" : "bg-accent/10 text-accent",
                    )}
                  >
                    {formatValue(value, k)}
                  </span>
                ) : null}
              </div>
              <KnobControl
                knob={k}
                value={value}
                was={was}
                compact
                onChange={(v) => change(f, k, v)}
              />
            </div>
          );
        })}
      </div>
    </Section>
  );
}

/**
 * One knob's controls (Configs' right side): its words and slider, what it was
 * with a way back, the other knobs `scenario` uses, and Save or Reset once it changed.
 */
export function KnobPanel({
  scenario,
  session,
  path,
}: {
  /** Opened from a Scenario: its other knobs show below. */
  scenario: Scenario | undefined;
  session: Session | undefined;
  path: string | undefined;
}) {
  const { files, all, currentOf, change, was: before } = useTuning(session);
  const found = all.find(([, k]) => fullPath(k) === path);
  const others = useMemo(
    () => knobsUsed(files, scenario?.id).filter((k) => fullPath(k) !== path),
    [files, scenario?.id, path],
  );
  if (!found || !path)
    return (
      <div className="flex h-full flex-col bg-bg">
        <PanelHead title="Config" />
        <p className="p-3 text-sm text-faint">Pick a config on the left to see what it does.</p>
      </div>
    );
  const [file, knob] = found;
  const value = currentOf(knob);
  const was = before[path];
  const changed = was !== undefined && !sameValue(was, value);
  const presets = file.presets.filter((p) => knob.path in p.values);
  const onChange = (v: Json) => change(file, knob, v);
  const undo = changed ? (
    <span className="ml-auto flex shrink-0 items-center gap-1 self-center text-xs text-faint">
      was <span className="font-mono line-through">{formatValue(was, knob)}</span>
      <IconButton
        size="sm"
        icon={Undo2}
        label={`Back to ${formatValue(was, knob)}`}
        onClick={() => onChange(was as Json)}
      />
    </span>
  ) : null;
  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <PanelHead title="Config" />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="grid gap-1 border-b border-line px-3.5 pt-3 pb-3">
          <span className="text-base font-semibold text-fg">{knob.name}</span>
          <span className="truncate font-mono text-2xs text-faint" title={file.file}>
            {path}
          </span>
          {knob.says ? <p className="mt-1 text-sm text-muted">{knob.says}</p> : null}
        </div>
        <div className="grid gap-3 border-b border-line px-3.5 py-4">
          {knob.view === "slider" ? (
            <>
              <div className="flex items-baseline gap-1.5">
                <ScrubField big knob={knob} value={value} was={was} onChange={onChange} />
                {knob.unit ? (
                  <span className="font-mono text-sm text-faint">{knob.unit}</span>
                ) : null}
                {undo}
              </div>
              <div className="grid gap-1">
                <Slider
                  label={knob.name}
                  min={knob.min ?? 0}
                  max={knob.max ?? Math.max(1, Number(value) * 2)}
                  step={knob.step ?? 1}
                  value={typeof value === "number" ? value : 0}
                  mark={typeof was === "number" && changed ? was : undefined}
                  onChange={onChange}
                />
                <span className="flex justify-between text-2xs text-faint">
                  <span>{knob.low ?? knob.min}</span>
                  <span>{knob.high ?? knob.max}</span>
                </span>
              </div>
            </>
          ) : (
            <>
              {undo ? <div className="flex">{undo}</div> : null}
              <KnobControl knob={knob} value={value} was={was} onChange={onChange} />
            </>
          )}
        </div>
        {presets.length > 0 ? (
          <InspectorSection title="Presets">
            <div className="grid gap-1 px-2.5 pb-3">
              {presets.map((p) => (
                <span key={p.name} className="flex items-center text-sm text-muted">
                  {p.name}
                  <span className="ml-auto font-mono text-xs text-fg">
                    {formatValue(p.values[knob.path], knob)}
                  </span>
                </span>
              ))}
            </div>
          </InspectorSection>
        ) : null}
        <InspectorSection title="Where it shows">
          <div className="px-2.5 pb-3">
            <KnobScenarios knob={knob} session={session} />
          </div>
        </InspectorSection>
        {others.length > 0 ? (
          <InspectorSection title="Also in this scenario">
            <div className="grid gap-2 px-2.5 pb-3">
              {others.map((k) => {
                const f = files.find((x) => x.knobs.includes(k));
                return (
                  <KnobControl
                    key={fullPath(k)}
                    knob={k}
                    value={currentOf(k)}
                    was={before[fullPath(k)]}
                    compact
                    onChange={(v) => change(f, k, v)}
                  />
                );
              })}
            </div>
          </InspectorSection>
        ) : null}
      </div>
    </div>
  );
}

function EffectPanel({
  moment,
  index,
  onBack,
}: {
  moment: string;
  index: number;
  onBack: () => void;
}) {
  const project = useProjectId();
  const fileOf = useFileOf();
  const file = fileOf("moment", moment);
  const feel = useContentFile(file);
  const kit = useKit() as JsonObject | undefined;
  const content = useContent();
  const layers = layersOf(feel);
  const layer = layers[index];
  const sounds = useMemo(
    () => (content ?? []).filter((i) => i.kind === "sound").map((i) => i.id),
    [content],
  );
  const colors = useMemo(() => {
    const c = kit?.color;
    return c && typeof c === "object" && !Array.isArray(c) ? (c as Record<string, string>) : {};
  }, [kit]);
  const targets = useMemo(
    () => [
      ...new Set(
        layers.map((l) => l.target).filter((t): t is string => typeof t === "string" && t !== "at"),
      ),
    ],
    [layers],
  );
  const patch: Patch = useCallback(
    (ops: PatchOp[], label: string, group?: string) => {
      if (!project || ops.length === 0) return;
      void patchContent(project, file, ops, label, group, true).catch((e: Error) =>
        toast.error(e.message),
      );
    },
    [project, file],
  );
  return (
    <>
      <BackHead
        title={layer ? String(layer.label ?? layer.type ?? "") : "Effect"}
        onBack={onBack}
      />
      <div className="min-h-0 flex-1 overflow-auto p-2.5 pt-3">
        {layer ? (
          <LayerPanel
            key={`${moment}:${index}`}
            layer={layer}
            index={index}
            colors={colors}
            sounds={sounds}
            targets={targets}
            patch={patch}
          />
        ) : (
          <p className="text-sm text-faint">This effect is gone.</p>
        )}
      </div>
      <InspectorSection title="Whole game" meta="every moment">
        <div className="px-2.5 pb-3">
          <WholeGameKnobs />
        </div>
      </InspectorSection>
    </>
  );
}

/** Creates a content file through the edit loop (an `add` at the root). */
function createFile(project: string, file: string, value: JsonObject, label: string) {
  return rpc("content.patch", {
    project,
    file,
    ops: [{ op: "add", path: "", value }] as unknown as never[],
    label,
  });
}

/**
 * The global feel knobs (doc 08) every moment scales by: juice, shake, freeze, number style, in
 * `feel/profile.json` (made on the first change).
 */
function WholeGameKnobs() {
  const project = useProjectId();
  const profile = useContentFile(PROFILE_FILE);
  const save = async (key: keyof FeelKnobs | null, value: unknown, group?: string) => {
    if (!project) return;
    const knobs = readKnobs(profile as never);
    if (profile === undefined) {
      const next = key ? { ...knobs, [key]: value } : readKnobs(undefined);
      await createFile(project, PROFILE_FILE, newProfile(next) as JsonObject, "Feel knobs");
      return;
    }
    const ops: PatchOp[] = key
      ? [{ op: "add", path: `/${key}`, value: value as never }]
      : (["juice", "shake", "hitstop", "number"] as const).map((k) => ({
          op: "add" as const,
          path: `/${k}`,
          value: (k === "number" ? "pop" : 1) as never,
        }));
    await patchContent(
      project,
      PROFILE_FILE,
      ops,
      key ? `Set ${key}` : "Reset feel knobs",
      group,
      true,
    );
  };
  return <KnobsPanel profile={profile} exists={profile !== undefined} save={save} />;
}

/**
 * The moment frame by frame: Mosim plays the moment's own Scenario with the game's clock held and
 * shoots it at exact times (`show.render`), with what
 * was read from the game.
 */
function MomentFrames({ moment }: { moment: string }) {
  const withStamp = (url: string, t: number) => `${url}${url.includes("?") ? "&" : "?"}t=${t}`;
  const project = useProjectId();
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [stamp, setStamp] = useState(0);
  const shoot = () => {
    if (!project) return;
    setBusy(true);
    setError(null);
    rpc("show.render", {
      project,
      show: {
        what: `moment:${moment}`,
        sheet: false,
        silhouette: false,
        xray: false,
        graph: false,
      },
    })
      .then((s) => {
        setShown(s);
        setAt(0);
        setStamp(Date.now());
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const frame = shown?.frames[at];
  return (
    <InspectorSection title="Frame by frame">
      <div className="grid gap-2 px-3 pb-3">
        {frame && project ? (
          <>
            <img
              src={withStamp(fileUrl(project, frame.file), stamp)}
              alt={`${moment} at ${frame.t.toFixed(2)} s`}
              className="w-full rounded-md border border-line"
            />
            <div className="flex items-center gap-2">
              <Slider
                value={at}
                min={0}
                max={Math.max(0, (shown?.frames.length ?? 1) - 1)}
                step={1}
                onChange={setAt}
                label="Frame"
                className="flex-1"
              />
              <span className="w-14 text-right text-sm tabular-nums text-muted">
                {frame.t.toFixed(2)} s
              </span>
            </div>
            {shown?.numbers.map((line) => (
              <p key={line} className="text-xs text-muted">
                {line}
              </p>
            ))}
          </>
        ) : null}
        {error ? <p className="text-sm text-faint">{error}</p> : null}
        <Button size="sm" icon={Film} onClick={shoot} disabled={busy}>
          {busy ? "Playing it…" : shown ? "Again" : "Show frame by frame"}
        </Button>
      </div>
    </InspectorSection>
  );
}

function MomentPanel({
  moment,
  session,
  onBack,
  onEffect,
}: {
  moment: string;
  session: string;
  onBack: () => void;
  onEffect: (index: number) => void;
}) {
  const project = useProjectId();
  const fileOf = useFileOf();
  const layers = layersOf(useContentFile(fileOf("moment", moment)));
  return (
    <>
      <BackHead title={moment} onBack={onBack} />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="border-b border-line p-3">
          <Button
            size="sm"
            icon={Play}
            onClick={() =>
              project && void sendLink(project, session, { type: "moment", id: moment })
            }
          >
            Play the moment
          </Button>
        </div>
        <MomentFrames moment={moment} />
        <InspectorSection title="Effects">
          <div className="grid gap-0.5 px-1.5 pb-2">
            {layers.length === 0 ? (
              <span className="px-2 text-sm text-faint">No effects yet.</span>
            ) : (
              layers.map((l, i) => {
                const type = String(l.type ?? "");
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: layers are a fixed list in order
                  <Row key={i} onClick={() => onEffect(i)}>
                    <span
                      className={cn(
                        "size-2 shrink-0 rounded-[3px]",
                        LAYER_TONE[type] ?? "bg-faint",
                      )}
                    />
                    <span className="truncate">{String(l.label ?? type)}</span>
                    <ChevronRight aria-hidden className="ml-auto size-3.5 shrink-0 text-faint" />
                  </Row>
                );
              })
            )}
          </div>
        </InspectorSection>
      </div>
    </>
  );
}
