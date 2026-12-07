import type { ReactNode } from "react";
import type { LayerFilter } from "@/generated/LayerFilter";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicLayer } from "@/generated/PicLayer";
import type { PicOp } from "@/generated/PicOp";
import {
  Button,
  IconButton,
  InspectorSection,
  Menu,
  type MenuItem,
  NumberField,
  PropGrid,
  PropLabel,
  Select,
  SliderField,
  Switch,
} from "@/kit";
import { FlipHorizontalIcon, PlusIcon, TrashIcon } from "@/kit/icons";
import { filterDef, filterValues, pictureFilters } from "./filters";

const BLENDS = [
  { value: "normal", label: "Normal" },
  { value: "multiply", label: "Multiply" },
  { value: "screen", label: "Screen" },
  { value: "add", label: "Add" },
] as const;

const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * The active layer's settings: opacity and blend, where it sits, the flat-background cut (a
 * picture), its mask, and its live filters (sliders show at once and keep on release).
 */
export function Inspector({
  doc,
  layer: l,
  editable,
  hasSelection,
  apply,
  show,
  onMaskFromSelection,
  tool,
  children,
}: {
  /** The active tool's settings (brush size and such), above the layer's. */
  tool?: ReactNode;
  /** More sections for the layer (words, shape, design), after its opacity and blend. */
  children?: ReactNode;
  doc: PicDoc;
  layer: PicLayer | null;
  editable: boolean;
  hasSelection: boolean;
  apply: (ops: PicOp[], label?: string) => void;
  show: (ops: PicOp[] | null) => void;
  onMaskFromSelection: () => void;
}) {
  if (!l)
    return (
      <div className="min-h-0 flex-1 overflow-auto">
        {tool}
        <p className="p-3 text-xs text-faint">Pick a layer to change it.</p>
      </div>
    );
  const set = (path: string, value: unknown): PicOp => ({ op: "set", layer: l.id, path, value });
  const t = l.transform;
  const off = !editable || l.locked;
  const adjust = l.source.kind === "adjust";

  const addFilter = (id: string) => {
    const def = filterDef(id);
    if (!def) return;
    const ids = new Set(l.filters.map((f) => f.id));
    let n = l.filters.length + 1;
    while (ids.has(`f${n}`)) n++;
    const f: LayerFilter = { id: `f${n}`, filter: id, params: {}, off: false };
    apply([set("filters", [...l.filters, f])], `${def.name} on ${l.name}`);
  };
  const menu = (kind: "adjust" | "filter"): MenuItem[] =>
    pictureFilters()
      .filter((f) => f.kind === kind)
      .map((f) => ({ label: f.def.name, onSelect: () => addFilter(f.def.id) }));

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {tool}
      <InspectorSection title={l.name}>
        <PropGrid>
          <PropLabel>Opacity</PropLabel>
          <SliderField
            label="Opacity"
            value={Math.round(l.opacity * 100)}
            min={0}
            max={100}
            onChange={(v) => show([set("opacity", v / 100)])}
            onCommit={(v) => apply([set("opacity", v / 100)])}
          />
          <PropLabel>Blend</PropLabel>
          <Select
            label="Blend"
            size="sm"
            value={l.blend}
            options={BLENDS}
            onChange={(v) => apply([set("blend", v)])}
          />
        </PropGrid>
      </InspectorSection>

      {children}

      {adjust ? null : (
        <InspectorSection title="Place">
          <PropGrid>
            <PropLabel>Position</PropLabel>
            <div className="grid grid-cols-2 gap-1.5">
              <NumberField
                label="X"
                value={round(t.x)}
                onCommit={(v) => apply([set("transform.x", v)])}
              />
              <NumberField
                label="Y"
                value={round(t.y)}
                onCommit={(v) => apply([set("transform.y", v)])}
              />
            </div>
            <PropLabel>Size</PropLabel>
            <div className="grid grid-cols-2 gap-1.5">
              <NumberField
                label="W"
                suffix="px"
                min={1}
                value={Math.round(l.width * t.scaleX)}
                onCommit={(v) => {
                  const k = v / l.width / t.scaleX;
                  apply([
                    set("transform.scaleX", t.scaleX * k),
                    set("transform.scaleY", t.scaleY * k),
                  ]);
                }}
              />
              <NumberField
                label="H"
                suffix="px"
                min={1}
                value={Math.round(l.height * t.scaleY)}
                onCommit={(v) => {
                  const k = v / l.height / t.scaleY;
                  apply([
                    set("transform.scaleX", t.scaleX * k),
                    set("transform.scaleY", t.scaleY * k),
                  ]);
                }}
              />
            </div>
            <PropLabel>Turn</PropLabel>
            <div className="flex items-center gap-1">
              <NumberField
                label="°"
                value={round(t.rotate)}
                min={-180}
                max={180}
                onCommit={(v) => apply([set("transform.rotate", v)])}
              />
              <IconButton
                icon={FlipHorizontalIcon}
                label="Flip across"
                size="sm"
                active={t.flipX}
                disabled={off}
                onClick={() => apply([set("transform.flipX", !t.flipX)])}
              />
              <IconButton
                icon={FlipHorizontalIcon}
                className="[&_svg]:rotate-90"
                label="Flip upside down"
                size="sm"
                active={t.flipY}
                disabled={off}
                onClick={() => apply([set("transform.flipY", !t.flipY)])}
              />
            </div>
          </PropGrid>
          <div className="mt-2 flex gap-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={off}
              onClick={() => {
                const k = Math.min(doc.width / l.width, doc.height / l.height);
                apply(
                  [
                    set("transform", {
                      ...t,
                      x: doc.width / 2,
                      y: doc.height / 2,
                      scaleX: k,
                      scaleY: k,
                      rotate: 0,
                    }),
                  ],
                  `Fit ${l.name}`,
                );
              }}
            >
              Fit canvas
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={off}
              onClick={() =>
                apply(
                  [
                    set("transform", {
                      ...t,
                      scaleX: 1,
                      scaleY: 1,
                      rotate: 0,
                      flipX: false,
                      flipY: false,
                    }),
                  ],
                  `Reset ${l.name}`,
                )
              }
            >
              Actual size
            </Button>
          </div>
        </InspectorSection>
      )}

      {l.source.kind === "picture" ? (
        <BackgroundCut layer={l} off={off} apply={apply} show={show} />
      ) : null}

      <InspectorSection
        title="Mask"
        defaultOpen={Boolean(l.mask)}
        meta={l.mask ? null : <span className="text-2xs text-faint">none</span>}
      >
        <div className="grid gap-2">
          {l.mask ? (
            <span className="flex items-center gap-2 text-xs text-muted">
              <Switch
                label="Use the mask"
                checked={!l.mask.off}
                disabled={off}
                onChange={(on) => apply([set("mask.off", !on)])}
              />
              Use the mask
            </span>
          ) : (
            <p className="text-2xs text-faint">
              Rub out or bring back parts of this layer without losing them: the eraser and bring
              back paint on its mask.
            </p>
          )}
          <div className="flex flex-wrap gap-1">
            <Button
              size="sm"
              disabled={off || !hasSelection}
              title={hasSelection ? undefined : "Select something first"}
              onClick={onMaskFromSelection}
            >
              From selection
            </Button>
            {l.mask ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={off}
                onClick={() => apply([set("mask", null)], "Remove mask")}
              >
                Remove
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={off}
                onClick={() => apply([set("mask", { tiles: {}, off: false })])}
              >
                Add
              </Button>
            )}
          </div>
        </div>
      </InspectorSection>

      <InspectorSection
        title={adjust ? "Adjustments" : "Filters"}
        actions={
          editable && l.filters.length < 6 ? (
            <Menu
              trigger={<IconButton icon={PlusIcon} label="Add an adjustment or filter" size="sm" />}
              items={[...menu("adjust"), "separator", ...menu("filter")]}
            />
          ) : null
        }
      >
        {l.filters.length === 0 ? (
          <p className="text-2xs text-faint">None yet.</p>
        ) : (
          <div className="grid gap-3">
            {l.filters.map((f, i) => (
              <FilterRow
                key={f.id}
                filter={f}
                off={off}
                onToggle={(on) => apply([set(`filters.${i}.off`, !on)])}
                onRemove={() =>
                  apply(
                    [
                      set(
                        "filters",
                        l.filters.filter((x) => x.id !== f.id),
                      ),
                    ],
                    "Remove filter",
                  )
                }
                onShow={(vals) =>
                  show(Object.entries(vals).map(([k, v]) => set(`filters.${i}.params.${k}`, v)))
                }
                onCommit={(vals) =>
                  apply(Object.entries(vals).map(([k, v]) => set(`filters.${i}.params.${k}`, v)))
                }
              />
            ))}
          </div>
        )}
      </InspectorSection>
    </div>
  );
}

function BackgroundCut({
  layer: l,
  off,
  apply,
  show,
}: {
  layer: PicLayer;
  off: boolean;
  apply: (ops: PicOp[], label?: string) => void;
  show: (ops: PicOp[] | null) => void;
}) {
  if (l.source.kind !== "picture") return null;
  const key = l.source.key;
  const set = (value: unknown): PicOp => ({ op: "set", layer: l.id, path: "source.key", value });
  return (
    <InspectorSection title="Background" defaultOpen={key !== undefined}>
      <div className="grid gap-2">
        <span className="flex items-center gap-2 text-xs text-muted">
          <Switch
            label="Remove the flat background"
            checked={key !== undefined}
            disabled={off}
            onChange={(on) =>
              apply([set(on ? 32 : null)], on ? "Remove background" : "Keep background")
            }
          />
          Remove the flat background
        </span>
        {key !== undefined ? (
          <SliderField
            label="Tolerance"
            value={key}
            min={2}
            max={120}
            onChange={(v) => show([set(v)])}
            onCommit={(v) => apply([set(v)])}
          />
        ) : (
          <p className="text-2xs text-faint">
            Clears the color of the corners from the edges in, so the same color inside stays.
          </p>
        )}
      </div>
    </InspectorSection>
  );
}

function rgbParams(hex: string): Record<string, number> {
  const n = Number.parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function FilterRow({
  filter: f,
  off,
  onToggle,
  onRemove,
  onShow,
  onCommit,
}: {
  filter: LayerFilter;
  off: boolean;
  onToggle: (on: boolean) => void;
  onRemove: () => void;
  onShow: (values: Record<string, number>) => void;
  onCommit: (values: Record<string, number>) => void;
}) {
  const def = filterDef(f.filter);
  if (!def)
    return <p className="text-2xs text-faint">{f.filter} isn't in this version of Mosim.</p>;
  const values = filterValues(def, f.params);
  const color = ["r", "g", "b"].every((k) => def.params.some((p) => p.id === k));
  const hex = color
    ? `#${["r", "g", "b"]
        .map((k) =>
          Math.round(values[def.params.findIndex((p) => p.id === k)] ?? 0)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")}`
    : null;
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center gap-2">
        <Switch label={`${def.name} on`} checked={!f.off} disabled={off} onChange={onToggle} />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-fg">{def.name}</span>
        <IconButton
          icon={TrashIcon}
          label={`Remove ${def.name}`}
          size="sm"
          disabled={off}
          onClick={onRemove}
        />
      </div>
      <PropGrid>
        {hex ? (
          <>
            <PropLabel>Color</PropLabel>
            <input
              type="color"
              aria-label="Color"
              disabled={off}
              value={hex}
              onChange={(e) => onShow(rgbParams(e.target.value))}
              onBlur={(e) => onCommit(rgbParams(e.target.value))}
              className="h-6 w-full cursor-pointer rounded-[var(--radius-control)] border border-line bg-surface-2"
            />
          </>
        ) : null}
        {def.params.map((p, i) =>
          hex && ["r", "g", "b"].includes(p.id) ? null : (
            <div key={p.id} className="contents">
              <PropLabel title={p.name}>{p.name}</PropLabel>
              <SliderField
                label={p.name}
                value={p.percent ? Math.round((values[i] ?? 0) * 100) : (values[i] ?? 0)}
                min={p.percent ? p.min * 100 : p.min}
                max={p.percent ? p.max * 100 : p.max}
                step={p.percent ? 1 : (p.step ?? 0.01)}
                onChange={(v) => onShow({ [p.id]: p.percent ? v / 100 : v })}
                onCommit={(v) => onCommit({ [p.id]: p.percent ? v / 100 : v })}
              />
            </div>
          ),
        )}
      </PropGrid>
    </div>
  );
}
