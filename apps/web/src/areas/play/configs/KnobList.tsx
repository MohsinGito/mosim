import type { Json } from "@mosim/runtime";
import { type ReactNode, useRef, useState } from "react";
import { dragRef } from "@/data/attach";
import type { ConfigFile } from "@/generated/ConfigFile";
import type { ElsewhereGroup } from "@/generated/ElsewhereGroup";
import type { Knob } from "@/generated/Knob";
import { Badge, Chip, NumberField, Row, SearchInput, Segmented, Select, Switch } from "@/kit";
import { AlertTriangle, ArrowUpRight, ChevronDown, ChevronRight } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { NewDot } from "@/news";
import {
  axisLabels,
  folder,
  formatValue,
  fullPath,
  sameValue,
  search,
  sliderFraction,
} from "./model";

/**
 * Play's Configs list (doc 18): a property grid. Search by words, one section per config file
 * (its presets as quick picks, `advanced` knobs under More), and each knob as a row with its
 * control right there: drag a number sideways to change it, click it to type. Dragging the rest of
 * a row carries the knob (into the chat, a board, a note). The picked
 * knob opens in the inspector.
 */
export function KnobList({
  files,
  news = [],
  elsewhere,
  selected,
  currentOf,
  changed,
  before,
  unseen,
  onSelect,
  onChange,
  onPreset,
  onOpen,
  searchTrail,
  empty,
}: {
  files: ConfigFile[];
  /** Knobs new or updated this visit, from any file: listed on top. */
  news?: (readonly [ConfigFile, Knob])[];
  elsewhere: ElsewhereGroup[];
  selected: string | undefined;
  currentOf: (knob: Knob) => unknown;
  /** Full paths changed this visit. */
  changed: ReadonlySet<string>;
  /** What each changed knob was, by full path. */
  before: Record<string, unknown>;
  /** Full paths that name no Scenario that exists (a change there may be hard to see). */
  unseen: ReadonlySet<string>;
  onSelect: (knob: Knob) => void;
  onChange: (file: ConfigFile, knob: Knob, value: Json, group?: string) => void;
  onPreset: (file: ConfigFile, name: string) => void;
  /** Opens another tab's route (`game/economy`). */
  onOpen: (route: string) => void;
  /** Beside the search (the All switch). */
  searchTrail?: ReactNode;
  /** Shown when no file has a knob (nothing in scope). */
  empty?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const row = (f: ConfigFile, k: Knob, label?: ReactNode) => (
    <KnobRow
      key={fullPath(k)}
      knob={k}
      label={label}
      value={currentOf(k)}
      was={before[fullPath(k)]}
      changed={changed.has(fullPath(k))}
      unseen={unseen.has(fullPath(k))}
      selected={selected === fullPath(k)}
      onSelect={() => onSelect(k)}
      onChange={(v, g) => onChange(f, k, v, g)}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 pt-1 pb-2">
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="Find a config, or describe a feel"
          className="min-w-0 flex-1"
        />
        {searchTrail}
      </div>
      <div className="min-h-0 flex-1 overflow-auto pb-3">
        {query.trim() ? (
          <SearchResults
            files={files}
            elsewhere={elsewhere}
            query={query}
            row={row}
            onOpen={onOpen}
          />
        ) : (
          <>
            {news.length > 0 ? (
              <section>
                <h3 className="flex h-8 items-center border-b border-line px-2 text-xs font-semibold text-fg">
                  New and updated
                </h3>
                <div className="grid pt-1 pb-1.5">
                  {news.map(([f, k]) =>
                    row(
                      f,
                      k,
                      <>
                        {k.name} <span className="text-2xs text-faint">{f.name}</span>
                      </>,
                    ),
                  )}
                </div>
              </section>
            ) : null}
            {files.length === 0 ? empty : null}
            {files.map((f) => (
              <Section
                key={f.id}
                file={f}
                row={(k) => row(f, k)}
                currentOf={currentOf}
                onPreset={(name) => onPreset(f, name)}
              />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/** One config file: a sticky head that folds, its presets, its knobs (key ones first). */
function Section({
  file,
  row,
  currentOf,
  onPreset,
}: {
  file: ConfigFile;
  row: (k: Knob) => ReactNode;
  currentOf: (knob: Knob) => unknown;
  onPreset: (name: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const [more, setMore] = useState(false);
  const { main, more: advanced } = folder(file);
  const listed = [...main.filter((k) => k.key), ...main.filter((k) => !k.key)];
  // A preset is on when every value it sets is the value now.
  const isOn = (values: Record<string, unknown>) => {
    const entries = Object.entries(values);
    return (
      entries.length > 0 &&
      entries.every(([path, v]) => {
        const k = file.knobs.find((x) => x.path === path);
        return k !== undefined && sameValue(currentOf(k), v);
      })
    );
  };
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={file.says ?? file.file}
        {...dragRef(`config:${file.id}`, file.name)}
        className="sticky top-0 z-10 flex h-8 w-full items-center gap-1.5 border-b border-line bg-bg px-2 text-left text-xs font-semibold text-fg hover:bg-surface"
      >
        <Chevron aria-hidden className="size-3 shrink-0 text-faint" />
        <span className="truncate">{file.name}</span>
        <span className="ml-auto text-2xs font-normal text-faint tabular-nums">
          {main.length + advanced.length}
        </span>
      </button>
      {open ? (
        <div className="grid pt-1 pb-1.5">
          {file.problem ? (
            <p className="px-3 py-1 text-xs text-bad">
              {file.file}: {file.problem}
            </p>
          ) : null}
          {file.presets.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1 px-6 pt-0.5 pb-1.5">
              {file.presets.map((p) => (
                <Chip
                  key={p.name}
                  on={isOn(p.values)}
                  onClick={() => onPreset(p.name)}
                  className={cn(isOn(p.values) && "border-accent/60 bg-selected text-accent")}
                >
                  {p.name}
                </Chip>
              ))}
            </div>
          ) : null}
          {listed.map(row)}
          {advanced.length > 0 ? (
            <>
              <button
                type="button"
                aria-expanded={more}
                onClick={() => setMore(!more)}
                className="flex h-7 items-center gap-1.5 px-6 text-left text-xs text-faint hover:text-muted"
              >
                {more ? "Less" : `More (${advanced.length})`}
              </button>
              {more ? advanced.map(row) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** One knob: its name and its control, side by side. A dot marks a change this visit. */
function KnobRow({
  knob,
  label,
  value,
  was,
  changed,
  unseen,
  selected,
  onSelect,
  onChange,
}: {
  knob: Knob;
  /** Replaces the name (search shows the file too). */
  label?: ReactNode;
  value: unknown;
  was: unknown;
  changed: boolean;
  unseen: boolean;
  selected: boolean;
  onSelect: () => void;
  onChange: (value: Json, group?: string) => void;
}) {
  return (
    <Row
      selected={selected}
      onClick={onSelect}
      title={knob.says ?? `${fullPath(knob)} needs words`}
      {...dragRef(`config:${fullPath(knob)}`, knob.name)}
      className="relative grid min-h-8 grid-cols-[minmax(0,40%)_minmax(0,1fr)] gap-2 rounded-none py-0.5 pr-2.5 pl-6"
    >
      {changed ? (
        <span
          aria-hidden
          className="absolute top-1/2 left-3 size-1.5 -translate-y-1/2 rounded-full bg-accent"
        />
      ) : null}
      <span
        className={cn(
          "flex min-w-0 items-center gap-1 text-sm",
          changed || selected ? "text-fg" : "text-muted",
        )}
      >
        <span className="truncate">{label ?? knob.name}</span>
        <NewDot kind="knob" id={fullPath(knob)} />
        {unseen ? (
          <AlertTriangle
            aria-label="No scenario shows this yet"
            className="size-3 shrink-0 text-warn"
          />
        ) : null}
      </span>
      {/* The control takes its own clicks and drags: the row's click picks the knob and the
          row's drag carries it, everywhere but here. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: keeps the row's click and drag off the control */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: keeps the row's click and drag off the control */}
      <div
        className="min-w-0"
        onClick={(e) => e.stopPropagation()}
        onPointerDownCapture={(e) => holdRowDrag(e.currentTarget)}
        onDragStart={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <RowControl knob={knob} value={value} was={was} onChange={onChange} onPick={onSelect} />
      </div>
    </Row>
  );
}

/** Turns the row's drag off while the pointer is down on its control, so a scrub never starts a drop. */
function holdRowDrag(el: HTMLElement) {
  const row = el.closest<HTMLElement>("[draggable='true']");
  if (!row) return;
  row.draggable = false;
  const back = () => {
    row.draggable = true;
    window.removeEventListener("pointerup", back, true);
    window.removeEventListener("pointercancel", back, true);
  };
  window.addEventListener("pointerup", back, true);
  window.addEventListener("pointercancel", back, true);
}

const AXES = ["X", "Y", "Z", "W"];
const AXIS_TONE = ["bg-bad/80 text-bg", "bg-ok/80 text-bg", "bg-iris/80 text-bg", "bg-surface-3"];

/** The compact control for a row: a scrub field, a switch, choices, axes or a preview. */
function RowControl({
  knob,
  value,
  was,
  onChange,
  onPick,
}: {
  knob: Knob;
  value: unknown;
  was: unknown;
  onChange: (value: Json, group?: string) => void;
  /** Curves and tables edit in the inspector. */
  onPick: () => void;
}) {
  switch (knob.view) {
    case "slider":
      return <ScrubField knob={knob} value={value} was={was} onChange={onChange} />;
    case "toggle":
      return <Switch label={knob.name} checked={value === true} onChange={(c) => onChange(c)} />;
    case "choice": {
      const options = knob.options.map((o) => ({ value: String(o), label: String(o) }));
      const pick = (s: string) => {
        const raw = knob.options.find((o) => String(o) === s);
        if (raw !== undefined) onChange(raw);
      };
      return options.length <= 3 ? (
        <Segmented
          size="sm"
          label={knob.name}
          value={String(value)}
          onChange={pick}
          options={options}
          className="w-full"
        />
      ) : (
        <Select
          size="sm"
          label={knob.name}
          value={String(value)}
          onChange={pick}
          options={options}
        />
      );
    }
    case "vector": {
      const list = Array.isArray(value) ? (value as number[]) : [];
      const axes = axisLabels(knob, list.length);
      const range = axes[0] === "Min";
      return (
        <div className="grid grid-flow-col gap-1" style={{ gridAutoColumns: "minmax(0, 1fr)" }}>
          {list.map((n, i) => (
            <NumberField
              // biome-ignore lint/suspicious/noArrayIndexKey: a vector's axes are positional
              key={i}
              label={range ? (axes[i] ?? "") : (AXES[i] ?? String(i))}
              labelClassName={range ? "pl-1.5" : cn("px-1 pl-1", AXIS_TONE[i])}
              value={n}
              step={knob.step ?? 0.01}
              className="h-6"
              onCommit={(next) => onChange(list.map((x, j) => (j === i ? next : x)))}
            />
          ))}
        </div>
      );
    }
    case "color": {
      const v = typeof value === "string" ? value : "#000000";
      return (
        <label className="flex h-6 items-center gap-2 rounded-[var(--radius-small)] border border-line bg-surface px-1">
          <input
            type="color"
            aria-label={knob.name}
            value={v.length === 7 ? v : v.slice(0, 7)}
            onChange={(e) => onChange(e.target.value)}
            className="h-4 w-7 cursor-pointer rounded-[3px] border-0 bg-transparent p-0"
          />
          <span className="truncate font-mono text-2xs text-muted">{v}</span>
        </label>
      );
    }
    case "curve":
    case "table":
      return (
        <button
          type="button"
          onClick={onPick}
          className="flex h-6 w-full items-center gap-2 rounded-[var(--radius-small)] border border-line bg-surface px-1.5 hover:border-line-2"
        >
          {knob.view === "curve" ? (
            <Sparkline values={Array.isArray(value) ? (value as number[]) : []} />
          ) : (
            <span className="flex-1" />
          )}
          <span className="shrink-0 font-mono text-2xs text-faint">
            {knob.view === "curve" ? "curve" : `${Array.isArray(value) ? value.length : 0} rows`}
          </span>
        </button>
      );
    default:
      return (
        <span className="block truncate text-right font-mono text-2xs text-muted">
          {formatValue(value, knob)}
        </span>
      );
  }
}

/**
 * A number as a field you drag sideways (Shift for fine steps) or click to type. The fill
 * shows where it sits between min and max; a tick marks what it was before this visit.
 */
export function ScrubField({
  knob,
  value,
  was,
  onChange,
  className,
  big,
}: {
  knob: Knob;
  value: unknown;
  was: unknown;
  onChange: (value: Json, group?: string) => void;
  className?: string;
  /** The inspector's version: just the large number, no box. */
  big?: boolean;
}) {
  const v = typeof value === "number" ? value : 0;
  const min = knob.min ?? 0;
  const max = knob.max ?? Math.max(1, v * 2);
  const step = knob.step ?? 1;
  const [typing, setTyping] = useState(false);
  const drag = useRef<{ x: number; start: number; moved: boolean; group: string } | null>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const snap = (n: number) => clamp(Number((Math.round(n / step) * step).toFixed(decimals(step))));
  const at = sliderFraction(knob, value);
  const wasAt = typeof was === "number" && was !== v ? sliderFraction(knob, was) : null;
  const { unit: _, ...bare } = knob;
  const shown = formatValue(value, bare);

  const handlers = {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (typing || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = {
        x: e.clientX,
        start: v,
        moved: false,
        group: `knob:${fullPath(knob)}:${Date.now()}`,
      };
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d) return;
      const dx = e.clientX - d.x;
      if (Math.abs(dx) > 2) d.moved = true;
      if (!d.moved) return;
      const width = big ? 320 : e.currentTarget.getBoundingClientRect().width || 160;
      const next = snap(d.start + (dx / width) * (max - min) * (e.shiftKey ? 0.1 : 1));
      if (next !== v) onChange(next, d.group);
    },
    onPointerUp: () => {
      const d = drag.current;
      drag.current = null;
      // A click (no drag) types a value.
      if (d && !d.moved) {
        setTyping(true);
        return;
      }
      if (d?.moved) onChange(v, d.group);
    },
  };

  if (typing)
    return (
      <input
        // biome-ignore lint/a11y/noAutofocus: typing starts on a click
        autoFocus
        inputMode="decimal"
        aria-label={knob.name}
        defaultValue={String(v)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => {
          const n = Number(e.currentTarget.value);
          if (Number.isFinite(n) && n !== v) onChange(knob.ranged ? snap(n) : n);
          setTyping(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setTyping(false);
        }}
        className={cn(
          big
            ? "w-40 bg-transparent font-mono text-3xl font-semibold text-fg focus:outline-none"
            : "h-6 w-full rounded-[var(--radius-small)] border border-accent bg-bg-2 text-center font-mono text-2xs text-fg focus:outline-none",
          className,
        )}
      />
    );

  if (big)
    return (
      <span
        role="slider"
        tabIndex={0}
        aria-label={`${knob.name} (drag to change, click to type)`}
        aria-valuenow={v}
        aria-valuemin={min}
        aria-valuemax={max}
        title="Drag sideways to change · click to type"
        {...handlers}
        className={cn(
          "cursor-ew-resize font-mono text-3xl font-semibold tracking-tight text-fg tabular-nums select-none",
          className,
        )}
      >
        {shown}
      </span>
    );

  return (
    <span
      role="slider"
      tabIndex={0}
      aria-label={`${knob.name} (drag to change, click to type)`}
      aria-valuenow={v}
      aria-valuemin={min}
      aria-valuemax={max}
      title={[knob.low, knob.high].every(Boolean) ? `${knob.low} ← → ${knob.high}` : undefined}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowUp") onChange(snap(v + step));
        if (e.key === "ArrowLeft" || e.key === "ArrowDown") onChange(snap(v - step));
        if (e.key === "Enter") setTyping(true);
      }}
      {...handlers}
      className={cn(
        "relative flex h-6 cursor-ew-resize items-center justify-center overflow-hidden rounded-[var(--radius-small)] border border-line bg-surface select-none hover:border-line-2 hover:bg-surface-2",
        className,
      )}
    >
      {at !== null ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-y-0 left-0",
            wasAt !== null ? "bg-accent/15" : "bg-fg/5",
          )}
          style={{ width: `${at * 100}%` }}
        />
      ) : null}
      {wasAt !== null ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 w-px bg-faint"
          style={{ left: `${wasAt * 100}%` }}
        />
      ) : null}
      <span className="relative font-mono text-2xs text-fg tabular-nums">
        {shown}
        {knob.unit ? <span className="ml-0.5 text-faint">{knob.unit}</span> : null}
      </span>
    </span>
  );
}

function decimals(step: number): number {
  const s = String(step);
  return s.includes(".") ? (s.split(".")[1]?.length ?? 0) : 0;
}

/** A tiny line for a curve in a row. */
function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return <span className="flex-1" />;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * 100;
      const y = 20 - ((v - min) / (max - min || 1)) * 18 - 1;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg viewBox="0 0 100 20" className="h-4 flex-1 text-accent" preserveAspectRatio="none">
      <title>curve</title>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function SearchResults({
  files,
  elsewhere,
  query,
  row,
  onOpen,
}: {
  files: ConfigFile[];
  elsewhere: ElsewhereGroup[];
  query: string;
  row: (f: ConfigFile, k: Knob, label?: ReactNode) => ReactNode;
  onOpen: (route: string) => void;
}) {
  const hits = search(files, elsewhere, query).slice(0, 40);
  if (hits.length === 0)
    return (
      <p className="px-3 py-2 text-sm text-faint">
        No config matches “{query}”. Describe it in the chat and the agent can make it a config.
      </p>
    );
  return (
    <div className="grid pt-1">
      {hits.map((h) =>
        h.kind === "knob" ? (
          row(
            h.file,
            h.knob,
            <>
              {h.knob.name} <span className="text-2xs text-faint">{h.file.name}</span>
            </>,
          )
        ) : (
          <Row
            key={`${h.group.id}:${h.item.name}`}
            onClick={() => onOpen(h.group.route)}
            title={`Opens in ${h.group.name}`}
            className="h-8 rounded-none pr-2.5 pl-6"
          >
            <span className="min-w-0 flex-1 truncate text-sm text-muted">{h.item.name}</span>
            <Badge>{h.group.name}</Badge>
            <ArrowUpRight className="size-3 text-faint" />
          </Row>
        ),
      )}
    </div>
  );
}
