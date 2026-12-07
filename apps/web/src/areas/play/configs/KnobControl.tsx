import type { Json, JsonObject } from "@mosim/runtime";
import { useRef } from "react";
import type { Knob } from "@/generated/Knob";
import { Input, NumberField, Segmented, Select, Slider, Switch } from "@/kit";
import { CurveEditor } from "../../game/economy/CurveEditor";
import { columnsOf, Grid } from "../../game/economy/Grid";
import { axisLabels } from "./model";

/**
 * One knob's control, from its view (doc 18): a `low ── high` slider with words, a toggle,
 * choices, a colour, a vector, a curve or a table. `onChange` fires while dragging with the same
 * `group` for one gesture (one undo step); everything else sends one change.
 */
export function KnobControl({
  knob,
  value,
  onChange,
  compact,
  was,
}: {
  knob: Knob;
  value: unknown;
  /** The value before this visit's change: a tick on a slider. */
  was?: unknown;
  onChange: (value: Json, group?: string) => void;
  /** The list row version: no number field, no table or curve editor. */
  compact?: boolean;
}) {
  const group = useRef<string | undefined>(undefined);
  const label = knob.name;
  switch (knob.view) {
    case "slider": {
      const v = typeof value === "number" ? value : 0;
      const min = knob.min ?? 0;
      const max = knob.max ?? Math.max(1, v * 2);
      const step = knob.step ?? 1;
      return (
        <div
          className={
            compact
              ? "grid grid-cols-[auto_1fr_auto] items-center gap-2"
              : "grid grid-cols-[auto_1fr_auto_96px] items-center gap-2"
          }
        >
          <span className="w-14 truncate text-right text-2xs text-faint">{knob.low ?? min}</span>
          <Slider
            label={label}
            min={min}
            max={max}
            step={step}
            value={Math.min(max, Math.max(min, v))}
            mark={typeof was === "number" && was !== v ? was : undefined}
            onChange={(n) => {
              group.current ??= `knob:${knob.config}.${knob.path}:${Date.now()}`;
              onChange(n, group.current);
            }}
            onCommit={(n) => {
              onChange(n, group.current);
              group.current = undefined;
            }}
          />
          <span className="w-14 truncate text-2xs text-faint">{knob.high ?? max}</span>
          {compact ? null : (
            <NumberField
              label={label}
              value={v}
              step={step}
              {...(knob.ranged && knob.min !== undefined ? { min: knob.min } : {})}
              {...(knob.ranged && knob.max !== undefined ? { max: knob.max } : {})}
              {...(knob.unit ? { suffix: knob.unit } : {})}
              onCommit={(n) => onChange(n)}
            />
          )}
        </div>
      );
    }
    case "toggle":
      return <Switch label={label} checked={value === true} onChange={(c) => onChange(c)} />;
    case "choice": {
      const options = knob.options.map((o) => ({ value: String(o), label: String(o) }));
      const pick = (s: string) => {
        const raw = knob.options.find((o) => String(o) === s);
        if (raw !== undefined) onChange(raw);
      };
      return options.length <= 4 ? (
        <Segmented
          size="sm"
          label={label}
          value={String(value)}
          onChange={pick}
          options={options}
        />
      ) : (
        <Select size="sm" label={label} value={String(value)} onChange={pick} options={options} />
      );
    }
    case "color": {
      const v = typeof value === "string" ? value : "#000000";
      return (
        <div className="flex items-center gap-2">
          <input
            type="color"
            aria-label={label}
            value={v.length === 7 ? v : v.slice(0, 7)}
            onChange={(e) => {
              group.current ??= `knob:${knob.config}.${knob.path}:${Date.now()}`;
              onChange(e.target.value, group.current);
            }}
            onBlur={() => {
              group.current = undefined;
            }}
            className="h-6 w-10 cursor-pointer rounded-[var(--radius-small)] border border-line bg-surface-2"
          />
          <span className="font-mono text-xs text-muted">{v}</span>
        </div>
      );
    }
    case "vector": {
      const list = Array.isArray(value) ? (value as number[]) : [];
      const axes = axisLabels(knob, list.length);
      return (
        <div className="grid grid-flow-col gap-1.5" style={{ gridAutoColumns: "minmax(0, 1fr)" }}>
          {list.map((n, i) => (
            <NumberField
              // biome-ignore lint/suspicious/noArrayIndexKey: a vector's axes are positional
              key={i}
              label={axes[i] ?? String(i)}
              value={n}
              step={knob.step ?? 1}
              {...(knob.unit ? { suffix: knob.unit } : {})}
              onCommit={(next) => onChange(list.map((x, j) => (j === i ? next : x)))}
            />
          ))}
        </div>
      );
    }
    case "curve": {
      const list = Array.isArray(value) ? (value as number[]) : [];
      if (compact) return <Sparkline values={list} />;
      return (
        <CurveEditor
          xs={list.map((_, i) => i + 1)}
          values={list}
          xLabel="#"
          yLabel={knob.unit ?? knob.name}
          onChange={(vs) => {
            group.current ??= `knob:${knob.config}.${knob.path}:${Date.now()}`;
            onChange(vs, group.current);
          }}
          onCommit={(vs) => {
            onChange(vs, group.current);
            group.current = undefined;
          }}
        />
      );
    }
    case "table": {
      const rows = Array.isArray(value) ? (value as JsonObject[]) : [];
      if (compact) return <span className="text-xs text-muted">{rows.length} rows</span>;
      // As tall as its rows (up to 8 before it scrolls); columns at their own width.
      return (
        <div
          className="flex min-h-0 flex-col"
          style={{ height: 36 + Math.min(rows.length, 8) * 34 + 2 }}
        >
          <Grid
            fit
            rows={rows}
            columns={columnsOf(rows)}
            onSet={(index, path, v) => {
              const next = structuredClone(rows);
              let target: JsonObject | undefined = next[index];
              for (const k of path.slice(0, -1)) target = target?.[k] as JsonObject | undefined;
              const last = path[path.length - 1];
              if (target && last !== undefined) target[last] = v;
              onChange(next as Json);
            }}
          />
        </div>
      );
    }
    default:
      return (
        <Input
          aria-label={label}
          defaultValue={typeof value === "string" ? value : JSON.stringify(value)}
          key={JSON.stringify(value)}
          onBlur={(e) => {
            const raw = e.target.value;
            if (typeof value === "string") onChange(raw);
            else {
              try {
                onChange(JSON.parse(raw) as Json);
              } catch {
                onChange(raw);
              }
            }
          }}
        />
      );
  }
}

/** A tiny line for a curve in a list row. */
function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return null;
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
    <svg viewBox="0 0 100 20" className="h-5 w-full text-accent" preserveAspectRatio="none">
      <title>curve</title>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
