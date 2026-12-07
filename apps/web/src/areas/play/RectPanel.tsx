import type { JsonObject, Rect } from "@mosim/runtime";
import { ANCHOR_PRESETS, anchorOf } from "@mosim/runtime";
import { type ReactNode, useEffect, useState } from "react";
import { InspectorSection, NumberField, Popover, Switch, Tooltip } from "@/kit";
import { ChevronDown, ChevronRight } from "@/kit/icons";
import { cn } from "@/lib/utils";
import {
  anchorJson,
  COLS,
  pivotOf,
  presetAt,
  presetOf,
  type Quad,
  ROWS,
  reanchor,
  repivot,
  type Vec2,
} from "./anchors";

/*
 * The Rect panel, laid out like Unity's RectTransform: the anchor preset button beside Pos X/Y (or
 * Left/Top/Right/Bottom on a stretched axis) and Width/Height, then Anchors Min/Max and Pivot.
 * Changing anchors or the pivot keeps the node where it is; R (raw edit mode) turns that off.
 * The preset popup takes Shift (also set the pivot) and Alt (also set the position).
 */

const ROW_NAME = { top: "top", center: "middle", bottom: "bottom", stretch: "stretch" } as const;
const COL_NAME = { left: "left", center: "center", right: "right", stretch: "stretch" } as const;

const nums = (v: unknown, n: number, fallback: number[]): number[] =>
  Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number")
    ? (v as number[])
    : fallback;

/** The row and column a preset sits in (for the button's captions). */
function cellOf(preset: string | undefined): { row?: string; col?: string } {
  if (!preset) return {};
  for (const row of ROWS)
    for (const col of COLS)
      if (presetAt(row, col) === preset) return { row: ROW_NAME[row], col: COL_NAME[col] };
  return {};
}

/**
 * One preset's picture: the parent frame, the anchors (a point, a bar, or the whole frame), the
 * child box, and the pivot dot. With `position` the box sits where Alt would put it.
 */
function PresetArt({
  q,
  pivot,
  showPivot,
  position,
  size = 28,
}: {
  q: Quad;
  /** The pivot the box would use (0..1). */
  pivot: Vec2;
  showPivot: boolean;
  position: boolean;
  size?: number;
}) {
  const [x0, y0, x1, y1] = q;
  const sx = x1 !== x0;
  const sy = y1 !== y0;
  const pad = 4;
  const inner = size - pad * 2;
  const box = Math.round(inner * 0.36);
  // Where the child box sits, in frame pixels.
  const place = (lo: number, hi: number, stretch: boolean, p: number) => {
    if (!position) return { at: (inner - box) / 2, len: box };
    if (stretch) return { at: lo * inner, len: (hi - lo) * inner };
    return { at: Math.min(inner - box, Math.max(0, lo * inner - p * box)), len: box };
  };
  const bx = place(x0, x1, sx, pivot[0]);
  const by = place(y0, y1, sy, pivot[1]);
  return (
    <span aria-hidden className="relative block shrink-0" style={{ width: size, height: size }}>
      <span
        className="absolute rounded-[2px] border border-line-2"
        style={{ left: pad, top: pad, width: inner, height: inner }}
      />
      <span
        className="absolute rounded-[1px] border border-muted/60 bg-muted/25"
        style={{ left: pad + bx.at, top: pad + by.at, width: bx.len, height: by.len }}
      />
      {/* Anchors: a stretched axis is a bar across the frame, a point is a small mark. */}
      {sx && sy ? (
        <span
          className="absolute rounded-[2px] border border-accent"
          style={{ left: pad, top: pad, width: inner, height: inner }}
        />
      ) : (
        <span
          className="absolute rounded-[1px] bg-accent"
          style={{
            left: pad + x0 * inner - (sx ? 0 : 2),
            top: pad + y0 * inner - (sy ? 0 : 2),
            width: sx ? (x1 - x0) * inner : 4,
            height: sy ? (y1 - y0) * inner : 4,
            ...(sx ? { height: 2, top: pad + y0 * inner - 1 } : {}),
            ...(sy ? { width: 2, left: pad + x0 * inner - 1 } : {}),
          }}
        />
      )}
      {showPivot ? (
        <span
          className="absolute size-1.5 rounded-full bg-iris ring-1 ring-bg"
          style={{
            left: pad + bx.at + pivot[0] * bx.len - 3,
            top: pad + by.at + pivot[1] * by.len - 3,
          }}
        />
      ) : null}
    </span>
  );
}

/** Whether Shift and Alt are held while the popup is open. */
function useModifiers(active: boolean): { shift: boolean; alt: boolean } {
  const [mods, setMods] = useState({ shift: false, alt: false });
  useEffect(() => {
    if (!active) return;
    const on = (e: KeyboardEvent) => setMods({ shift: e.shiftKey, alt: e.altKey });
    const reset = () => setMods({ shift: false, alt: false });
    window.addEventListener("keydown", on);
    window.addEventListener("keyup", on);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", on);
      window.removeEventListener("keyup", on);
      window.removeEventListener("blur", reset);
    };
  }, [active]);
  return mods;
}

/** A small toggle in the popup's head that also lights up while its key is held. */
function ModToggle({
  on,
  keyName,
  label,
  onToggle,
}: {
  on: boolean;
  keyName: string;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-[var(--radius-small)] border px-1.5 text-2xs",
        on ? "border-accent/50 bg-accent/15 text-fg" : "border-line-2 text-muted hover:text-fg",
      )}
    >
      <span className="font-semibold">{keyName}</span>
      <span>{label}</span>
    </button>
  );
}

/** Unity's anchor preset button and its popup. */
function AnchorPresets({
  rect,
  onPick,
}: {
  rect: JsonObject;
  onPick: (preset: string, opts: { pivot: boolean; position: boolean }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [lock, setLock] = useState({ pivot: false, position: false });
  const mods = useModifiers(open);
  const q = anchorOf(rect) as Quad;
  const current = presetOf(q);
  const pivot = pivotOf(rect);
  const { row, col } = cellOf(current);
  const setPivot = lock.pivot || mods.shift;
  const setPosition = lock.position || mods.alt;

  const button = (
    <button
      type="button"
      aria-label={`Anchor presets (now ${current ?? "custom"})`}
      className="relative grid size-[52px] shrink-0 place-items-center rounded-[var(--radius-control)] border border-line-2 bg-bg-2 hover:border-accent/60 hover:bg-surface-2"
    >
      <span className="absolute top-0.5 left-0 w-full text-center text-[9px] leading-none text-faint">
        {current ? col : "custom"}
      </span>
      {current ? (
        <span className="absolute top-1/2 left-0.5 origin-center -translate-y-1/2 text-[9px] leading-none text-faint [writing-mode:vertical-rl] rotate-180">
          {row}
        </span>
      ) : null}
      <span className="mt-1.5">
        <PresetArt q={q} pivot={pivot} showPivot position size={30} />
      </span>
    </button>
  );

  return (
    <Popover open={open} onOpenChange={setOpen} trigger={button} className="w-auto p-2.5">
      <div className="grid gap-2">
        <div className="grid gap-1.5">
          <p className="text-xs font-semibold text-fg">Anchor Presets</p>
          <div className="flex flex-wrap items-center gap-1">
            <ModToggle
              on={setPivot}
              keyName="Shift"
              label="Also set pivot"
              onToggle={() => setLock((l) => ({ ...l, pivot: !l.pivot }))}
            />
            <ModToggle
              on={setPosition}
              keyName="Alt"
              label="Also set position"
              onToggle={() => setLock((l) => ({ ...l, position: !l.position }))}
            />
          </div>
        </div>
        <div className="grid grid-cols-[14px_repeat(4,44px)] gap-1">
          <span />
          {COLS.map((c) => (
            <span key={c} className="text-center text-2xs text-faint">
              {COL_NAME[c]}
            </span>
          ))}
          {ROWS.map((r) => (
            <div key={r} className="contents">
              <span className="grid place-items-center text-2xs text-faint">
                <span className="rotate-180 [writing-mode:vertical-rl]">{ROW_NAME[r]}</span>
              </span>
              {COLS.map((c) => {
                const preset = presetAt(r, c);
                const pq = (ANCHOR_PRESETS[preset] ?? [0.5, 0.5, 0.5, 0.5]) as Quad;
                const natural: Vec2 = [(pq[0] + pq[2]) / 2, (pq[1] + pq[3]) / 2];
                return (
                  <Tooltip key={preset} content={preset} side="top">
                    <button
                      type="button"
                      aria-label={`Anchor ${preset}`}
                      aria-pressed={current === preset}
                      onClick={(e) => {
                        onPick(preset, {
                          pivot: setPivot || e.shiftKey,
                          position: setPosition || e.altKey,
                        });
                        setOpen(false);
                      }}
                      className={cn(
                        "grid size-11 place-items-center rounded-[var(--radius-small)] border border-line bg-bg-2 hover:border-line-2 hover:bg-surface-3",
                        current === preset && "border-accent bg-accent/15 hover:border-accent",
                      )}
                    >
                      <PresetArt
                        q={pq}
                        pivot={setPivot ? natural : pivot}
                        showPivot={setPivot}
                        position={setPosition}
                        size={34}
                      />
                    </button>
                  </Tooltip>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </Popover>
  );
}

/** A number with its caption above it (Unity's Pos X / Width cells). */
function Cell({
  caption,
  value,
  onCommit,
  step = 1,
  min,
  max,
}: {
  caption: string;
  value: number;
  onCommit: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
}) {
  return (
    <div className="grid min-w-0 gap-0.5">
      <span className="truncate text-2xs text-faint">{caption}</span>
      <NumberField
        label={caption}
        labelClassName="sr-only"
        value={Math.round(value * 1000) / 1000}
        step={step}
        {...(min !== undefined ? { min } : {})}
        {...(max !== undefined ? { max } : {})}
        onCommit={onCommit}
      />
    </div>
  );
}

/** A label and two X/Y numbers (Anchors Min/Max, Pivot). */
function XY({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: Vec2;
  onCommit: (v: Vec2) => void;
}) {
  return (
    <div className="grid grid-cols-[60px_minmax(0,1fr)_minmax(0,1fr)] items-center gap-1.5">
      <span className="truncate text-xs text-muted">{label}</span>
      {[0, 1].map((i) => (
        <NumberField
          key={i}
          label={i ? "Y" : "X"}
          labelClassName={i ? "text-axis-y" : "text-axis-x"}
          step={0.01}
          min={0}
          max={1}
          value={Math.round((value[i] as number) * 1000) / 1000}
          onCommit={(v) => {
            const next: Vec2 = [...value];
            next[i] = v;
            onCommit(next);
          }}
        />
      ))}
    </div>
  );
}

export function RectPanel({
  rect,
  live,
  parent,
  onChange,
  extra,
}: {
  /** The node's `rect` as written. */
  rect: JsonObject;
  /** Its laid-out rect and its parent's, in design pixels (to keep it in place). */
  live: Rect | undefined;
  parent: Rect | undefined;
  /** The whole new rect, as one undo step. */
  onChange: (next: JsonObject, label: string) => void;
  /** Rows under the Rect fields (safe area). */
  extra?: ReactNode;
}) {
  const [raw, setRaw] = useState(false);
  const [anchorsOpen, setAnchorsOpen] = useState(false);
  const q = anchorOf(rect) as Quad;
  const [x0, y0, x1, y1] = q;
  const sx = x1 !== x0;
  const sy = y1 !== y0;
  const offset = nums(rect.offset, 2, [0, 0]);
  const size = nums(rect.size, 2, [Math.round(live?.w ?? 0), Math.round(live?.h ?? 0)]);
  const inset = nums(rect.inset, 4, [0, 0, 0, 0]);
  const put = (key: string, arr: number[], i: number, v: number, label: string) => {
    const next = [...arr];
    next[i] = v;
    onChange({ ...rect, [key]: next }, label);
  };
  // Unity's grid: row 1 is Pos X | Pos Y (Left | Top when stretched), row 2 Width | Height
  // (Right | Bottom when stretched). inset is [t, r, b, l].
  const xa = sx
    ? {
        caption: "Left",
        value: inset[3] ?? 0,
        set: (v: number) => put("inset", inset, 3, v, "Left"),
      }
    : {
        caption: "Pos X",
        value: offset[0] ?? 0,
        set: (v: number) => put("offset", offset, 0, v, "Move"),
      };
  const ya = sy
    ? { caption: "Top", value: inset[0] ?? 0, set: (v: number) => put("inset", inset, 0, v, "Top") }
    : {
        caption: "Pos Y",
        value: offset[1] ?? 0,
        set: (v: number) => put("offset", offset, 1, v, "Move"),
      };
  const xb = sx
    ? {
        caption: "Right",
        value: inset[1] ?? 0,
        set: (v: number) => put("inset", inset, 1, v, "Right"),
      }
    : {
        caption: "Width",
        value: size[0] ?? 0,
        set: (v: number) => put("size", size, 0, v, "Width"),
        min: 0,
      };
  const yb = sy
    ? {
        caption: "Bottom",
        value: inset[2] ?? 0,
        set: (v: number) => put("inset", inset, 2, v, "Bottom"),
      }
    : {
        caption: "Height",
        value: size[1] ?? 0,
        set: (v: number) => put("size", size, 1, v, "Height"),
        min: 0,
      };

  const setAnchors = (next: Quad, label: string) =>
    onChange(
      raw ? { ...rect, anchor: anchorJson(next) } : reanchor(rect, next, live, parent),
      label,
    );

  return (
    <InspectorSection
      title="Rect"
      actions={
        <Tooltip
          content={
            raw
              ? "Raw edit mode on: changing anchors or pivot keeps the numbers, so the node moves"
              : "Raw edit mode: change anchors or pivot without keeping the node in place"
          }
        >
          <button
            type="button"
            aria-pressed={raw}
            aria-label="Raw edit mode"
            onClick={() => setRaw(!raw)}
            className={cn(
              "grid size-5 place-items-center rounded-[var(--radius-small)] border text-2xs font-semibold",
              raw
                ? "border-accent/50 bg-accent/15 text-fg"
                : "border-line-2 text-faint hover:text-fg",
            )}
          >
            R
          </button>
        </Tooltip>
      }
    >
      <div className="grid gap-2.5">
        <div className="flex items-start gap-2">
          <AnchorPresets
            rect={rect}
            onPick={(preset, opts) =>
              onChange(reanchor(rect, preset, live, parent, opts), `Anchor ${preset}`)
            }
          />
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-x-1.5 gap-y-1">
            <Cell caption={xa.caption} value={xa.value} onCommit={xa.set} />
            <Cell caption={ya.caption} value={ya.value} onCommit={ya.set} />
            <Cell
              caption={xb.caption}
              value={xb.value}
              onCommit={xb.set}
              {...("min" in xb ? { min: xb.min } : {})}
            />
            <Cell
              caption={yb.caption}
              value={yb.value}
              onCommit={yb.set}
              {...("min" in yb ? { min: yb.min } : {})}
            />
          </div>
        </div>

        <div className="grid gap-1.5">
          <button
            type="button"
            aria-expanded={anchorsOpen}
            onClick={() => setAnchorsOpen(!anchorsOpen)}
            className="flex w-fit items-center gap-1 text-xs text-muted hover:text-fg"
          >
            {anchorsOpen ? (
              <ChevronDown aria-hidden className="size-3 text-faint" />
            ) : (
              <ChevronRight aria-hidden className="size-3 text-faint" />
            )}
            Anchors
          </button>
          {anchorsOpen ? (
            <div className="grid gap-1.5 pl-4">
              <XY
                label="Min"
                value={[x0, y0]}
                onCommit={([x, y]) => setAnchors([x, y, x1, y1], "Anchor min")}
              />
              <XY
                label="Max"
                value={[x1, y1]}
                onCommit={([x, y]) => setAnchors([x0, y0, x, y], "Anchor max")}
              />
            </div>
          ) : null}
          <XY
            label="Pivot"
            value={pivotOf(rect)}
            onCommit={(v) => onChange(repivot(rect, v, live, raw), "Pivot")}
          />
        </div>
        {extra}
      </div>
    </InspectorSection>
  );
}

/** The safe-area row the Inspector passes in as `extra`. */
export function SafeAreaRow({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="grid grid-cols-[60px_minmax(0,1fr)] items-center gap-1.5">
      <span className="truncate text-xs text-muted">Safe area</span>
      <Switch label="Keep inside the safe area" checked={on} onChange={onChange} />
    </div>
  );
}
