import type { JsonObject, PatchOp } from "@mosim/runtime";
import { Fragment, useRef, useState } from "react";
import { AxisField, Input, NumberField, PropGrid, PropLabel, Select, Slider } from "@/kit";
import type { Field as FieldSpec, LayerType } from "./model";
import { EASES, FIELDS, getField, LAYER_TYPES, setFieldOps, TARGETED } from "./model";

export type Patch = (ops: PatchOp[], label: string, group?: string) => void;

/** A number with a slider (live, one undo step per drag) and a typed/scrubbed field. */
export function SliderField({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** `group` is the same for every change of one slider drag. */
  onChange: (value: number, group?: string) => void;
}) {
  const group = useRef<string | undefined>(undefined);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Slider
        label={label}
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, value))}
        onChange={(v) => {
          group.current ??= `slider:${label}:${Date.now()}`;
          onChange(v, group.current);
        }}
        onCommit={(v) => {
          onChange(v, group.current);
          group.current = undefined;
        }}
        className="min-w-0 flex-1"
      />
      <NumberField
        label=""
        value={value}
        min={min}
        max={max}
        step={step}
        onCommit={onChange}
        className="w-14 shrink-0"
      />
    </div>
  );
}

/** A colour: a kit token or any CSS colour. */
function ColourField({
  value,
  colors,
  onChange,
}: {
  value: string | undefined;
  colors: Record<string, string>;
  onChange: (value: string, group?: string) => void;
}) {
  const names = Object.keys(colors);
  const isToken = value !== undefined && value in colors;
  const hex = isToken ? (colors[value] ?? "#ffffff") : (value ?? "#ffffff");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  return (
    <div className="flex items-center gap-2">
      <input
        type="color"
        aria-label="Colour"
        value={/^#[0-9a-f]{6}$/i.test(hex) ? hex : "#ffffff"}
        onChange={(e) => {
          const v = e.target.value;
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => onChange(v, "colour"), 120);
        }}
        className="size-6 shrink-0 cursor-pointer rounded-[var(--radius-small)] border border-line-2 bg-transparent p-0 [&::-webkit-color-swatch]:rounded-[3px] [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
      />
      {names.length > 0 ? (
        <Select
          size="sm"
          label="Colour token"
          value={isToken ? (value as string) : "__custom"}
          onChange={(v) => v !== "__custom" && onChange(v)}
          options={[
            { value: "__custom", label: isToken ? "Custom…" : (value ?? "Custom") },
            ...names.map((n) => ({ value: n, label: n, hint: colors[n] })),
          ]}
          className="min-w-0 flex-1"
        />
      ) : (
        <span className="font-mono text-xs text-muted">{value ?? "#ffffff"}</span>
      )}
    </div>
  );
}

/** Text that commits on blur or Enter. */
function TextField({
  value,
  placeholder,
  onCommit,
}: {
  value: string;
  placeholder?: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [prev, setPrev] = useState(value);
  if (prev !== value) {
    setPrev(value);
    setDraft(value);
  }
  return (
    <Input
      mono
      value={draft}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

/** The params of the selected layer (doc 08: numbers with sliders, colours, curves). */
export function LayerPanel({
  layer,
  index,
  colors,
  sounds,
  targets,
  patch,
}: {
  layer: JsonObject;
  index: number;
  colors: Record<string, string>;
  sounds: string[];
  /** Node names the sequence already targets, offered as choices. */
  targets: string[];
  patch: Patch;
}) {
  const type = String(layer.type ?? "") as LayerType;
  const set = (key: string, value: unknown, group?: string) =>
    patch(setFieldOps(layer, index, key, value), `Set ${key}`, group);
  const numberOf = (key: string, fallback: number) => {
    const v = Number(getField(layer, key));
    return Number.isFinite(v) ? v : fallback;
  };

  const renderField = (f: FieldSpec) => {
    const value = getField(layer, f.key);
    switch (f.kind) {
      case "number":
        return (
          <SliderField
            label={f.label}
            value={numberOf(f.key, f.def)}
            min={f.min}
            max={f.max}
            step={f.step}
            onChange={(v, g) => set(f.key, v, g)}
          />
        );
      case "pair": {
        const p = Array.isArray(value) ? (value as number[]) : [0, 0];
        return (
          <div className="grid grid-cols-2 gap-2">
            {[0, 1].map((k) => (
              <AxisField
                key={k}
                axis={k === 0 ? "x" : "y"}
                value={Number(p[k] ?? 0)}
                min={f.min}
                max={f.max}
                step={f.step}
                onCommit={(v) => set(f.key, k === 0 ? [v, p[1] ?? 0] : [p[0] ?? 0, v])}
              />
            ))}
          </div>
        );
      }
      case "color":
        return (
          <ColourField
            value={typeof value === "string" ? value : undefined}
            colors={colors}
            onChange={(v, g) => set(f.key, v, g)}
          />
        );
      case "select":
        return (
          <Select
            size="sm"
            label={f.label}
            value={typeof value === "string" ? value : (f.options[0] ?? "")}
            onChange={(v) => set(f.key, v)}
            options={f.options.map((o) => ({ value: o, label: o }))}
          />
        );
      case "sound":
        return sounds.length > 0 ? (
          <Select
            size="sm"
            label={f.label}
            value={typeof value === "string" && value ? value : "__none"}
            onChange={(v) => set(f.key, v === "__none" ? undefined : v)}
            options={[
              { value: "__none", label: "Pick a sound event" },
              ...sounds.map((s) => ({ value: s, label: s })),
            ]}
          />
        ) : (
          <TextField
            value={typeof value === "string" ? value : ""}
            placeholder="ui.tap"
            onCommit={(v) => set(f.key, v)}
          />
        );
      case "text":
        return (
          <TextField
            value={typeof value === "string" || typeof value === "number" ? String(value) : ""}
            onCommit={(v) => set(f.key, v)}
          />
        );
    }
  };

  return (
    <PropGrid>
      <PropLabel>Type</PropLabel>
      <Select
        size="sm"
        label="Layer type"
        value={type}
        onChange={(v) => set("type", v)}
        options={LAYER_TYPES.map((t) => ({ value: t, label: t }))}
      />
      <PropLabel own={typeof layer.label === "string"}>Label</PropLabel>
      <TextField
        value={typeof layer.label === "string" ? layer.label : ""}
        placeholder={type}
        onCommit={(v) => set("label", v)}
      />
      <PropLabel own={"t" in layer} title="Start, in ms">
        Starts at
      </PropLabel>
      <SliderField
        label="t"
        value={numberOf("t", 0)}
        min={0}
        max={2000}
        step={5}
        onChange={(v, g) => set("t", v, g)}
      />
      <PropLabel own={"duration" in layer} title="Length, in ms">
        Duration
      </PropLabel>
      <SliderField
        label="duration"
        value={numberOf("duration", 120)}
        min={0}
        max={2000}
        step={5}
        onChange={(v, g) => set("duration", v, g)}
      />
      {FIELDS[type]?.map((f) => (
        <Fragment key={f.key}>
          <PropLabel own={getField(layer, f.key) !== undefined} title={f.label}>
            {f.label}
          </PropLabel>
          {renderField(f)}
        </Fragment>
      ))}
      {TARGETED.has(type) ? (
        <>
          <PropLabel
            own={typeof layer.target === "string"}
            title="A bound node inside the object it plays on; empty = the object"
          >
            Target
          </PropLabel>
          <div className="flex min-w-0 gap-2">
            <TextField
              value={typeof layer.target === "string" ? layer.target : ""}
              placeholder="at"
              onCommit={(v) => set("target", v)}
            />
            {targets.length > 0 ? (
              <Select
                size="sm"
                label="Known targets"
                value="__pick"
                onChange={(v) => v !== "__pick" && set("target", v)}
                options={[
                  { value: "__pick", label: "Pick" },
                  ...targets.map((t) => ({ value: t, label: t })),
                ]}
              />
            ) : null}
          </div>
          <PropLabel own={typeof layer.ease === "string"}>Easing</PropLabel>
          <Select
            size="sm"
            label="Curve"
            value={typeof layer.ease === "string" ? layer.ease : "quadOut"}
            onChange={(v) => set("ease", v)}
            options={EASES.map((e) => ({ value: e, label: e }))}
          />
        </>
      ) : null}
    </PropGrid>
  );
}
