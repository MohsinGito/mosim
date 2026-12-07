import { useEffect, useMemo, useState } from "react";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicLayer } from "@/generated/PicLayer";
import type { PicOp } from "@/generated/PicOp";
import type { Pin } from "@/generated/Pin";
import {
  Button,
  IconButton,
  Input,
  InspectorSection,
  NumberField,
  PropGrid,
  PropLabel,
  Segmented,
  Select,
  SliderField,
  Switch,
  Textarea,
} from "@/kit";
import { PlusIcon, TrashIcon } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { autoPin, boardOf, onlyHere, type View } from "./design";
import { SHAPE_NAMES } from "./doc";

/*
 * The design-mode parts of the picture editor's inspector (plan `studio-content`, Phase 3): a
 * text layer's words and look, a shape's, a game render's, how a layer follows the design's
 * other sizes, and its versions. Every change goes through `apply` (which sends it where it
 * belongs for the view: the layer, the picked version, the language or the size alone).
 */

type Apply = (ops: PicOp[], label?: string) => void;
type Show = (ops: PicOp[] | null) => void;
type TextSrc = Extract<PicLayer["source"], { kind: "text" }>;
type ShapeSrc = Extract<PicLayer["source"], { kind: "shape" }>;

const set = (l: PicLayer, path: string, value: unknown): PicOp => ({
  op: "set",
  layer: l.id,
  path,
  value,
});

/** A colour swatch with its hex value; `onClear` offers none. */
export function ColorField({
  label,
  value,
  onChange,
  onClear,
  disabled,
}: {
  label: string;
  value: string | undefined;
  onChange: (hex: string) => void;
  onClear?: (() => void) | undefined;
  disabled?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <input
        type="color"
        aria-label={label}
        value={value ?? "#000000"}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          "size-6 shrink-0 cursor-pointer rounded-[var(--radius-small)] border border-line-2 p-0",
          !value && "opacity-40",
        )}
      />
      <span className="flex-1 truncate font-mono text-2xs text-muted">{value ?? "none"}</span>
      {onClear && value ? (
        <Button size="sm" variant="ghost" disabled={disabled} onClick={onClear}>
          None
        </Button>
      ) : null}
    </div>
  );
}

/** The game's fonts (font files in the project), for text. */
export function useGameFonts(): { value: string; label: string }[] {
  const project = useProjectId();
  const assets = useRpc("index.assets", project ? { project } : null);
  return useMemo(
    () =>
      (assets.data ?? [])
        .filter((a) => a.kind === "font" && !a.path.startsWith(".mosim/"))
        .map((a) => ({
          value: a.path,
          label: `${(a.path.split("/").pop() ?? a.path).replace(/\.[^.]+$/, "")} (game)`,
        })),
    [assets.data],
  );
}

const SYSTEM_FONTS = [
  { value: "Inter Variable", label: "Inter" },
  { value: "Georgia", label: "Georgia" },
  { value: "Impact", label: "Impact" },
  { value: "Courier New", label: "Courier" },
  { value: "Arial Black", label: "Arial Black" },
];

const WEIGHTS = [
  { value: "400", label: "Regular" },
  { value: "600", label: "Semibold" },
  { value: "700", label: "Bold" },
  { value: "800", label: "Heavy" },
  { value: "900", label: "Black" },
];

/** A text layer: its words (in the shown language), font and look. */
export function TextSection({
  layer: l,
  doc,
  view,
  off,
  apply,
  show,
}: {
  layer: PicLayer;
  doc: PicDoc;
  view: View;
  off: boolean;
  apply: Apply;
  show: Show;
}) {
  const s = l.source as TextSrc;
  const fonts = useGameFonts();
  const [words, setWords] = useState(s.text);
  useEffect(() => setWords(s.text), [s.text]);
  const lang = view.lang ?? doc.langs[0];
  const options = [...SYSTEM_FONTS, ...fonts];
  if (!options.some((f) => f.value === s.font)) options.push({ value: s.font, label: s.font });
  const commit = () => {
    if (words !== s.text) apply([set(l, "source.text", words)], `Words of ${l.name}`);
  };
  const src = (path: string, value: unknown, label?: string) =>
    apply([set(l, `source.${path}`, value)], label ?? `Look of ${l.name}`);
  return (
    <InspectorSection title={doc.langs.length > 1 && lang ? `Text · ${lang}` : "Text"}>
      <div className="grid gap-2">
        <Textarea
          aria-label="Words"
          rows={3}
          value={words}
          disabled={off}
          onChange={(e) => setWords(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) commit();
          }}
        />
        <PropGrid>
          <PropLabel>Font</PropLabel>
          <Select
            label="Font"
            size="sm"
            value={s.font}
            options={options}
            onChange={(v) => src("font", v)}
          />
          <PropLabel>Weight</PropLabel>
          <Select
            label="Weight"
            size="sm"
            value={String(s.weight)}
            options={
              WEIGHTS.some((w) => w.value === String(s.weight))
                ? WEIGHTS
                : [...WEIGHTS, { value: String(s.weight), label: String(s.weight) }]
            }
            onChange={(v) => src("weight", Number(v))}
          />
          <PropLabel>Size</PropLabel>
          <div className="flex items-center gap-2">
            <NumberField
              label="Size"
              suffix="px"
              min={1}
              max={4000}
              value={Math.round(s.size)}
              onCommit={(v) => src("size", v)}
              className="w-24"
            />
            <span className="flex items-center gap-1.5 text-2xs text-muted">
              <Switch
                label="Shrink to fit the box"
                checked={s.fit}
                disabled={off}
                onChange={(v) => src("fit", v)}
              />
              Fit box
            </span>
          </div>
          <PropLabel>Color</PropLabel>
          <ColorField
            label="Color"
            value={s.color}
            disabled={off}
            onChange={(v) => src("color", v)}
          />
          <PropLabel>Fade to</PropLabel>
          <ColorField
            label="Fade to"
            value={s.gradient}
            disabled={off}
            onChange={(v) => src("gradient", v)}
            onClear={() => src("gradient", null)}
          />
          <PropLabel>Line up</PropLabel>
          <Segmented
            size="sm"
            label="Line up"
            value={s.align}
            options={[
              { value: "left", label: "Left" },
              { value: "center", label: "Middle" },
              { value: "right", label: "Right" },
            ]}
            onChange={(v) => src("align", v)}
          />
          <PropLabel>Lines</PropLabel>
          <SliderField
            label="Line height"
            value={Math.round(s.lineHeight * 100)}
            min={50}
            max={300}
            onChange={(v) => show([set(l, "source.lineHeight", v / 100)])}
            onCommit={(v) => src("lineHeight", v / 100)}
          />
          <PropLabel>Letters</PropLabel>
          <SliderField
            label="Letter spacing"
            value={Math.round(s.spacing)}
            min={-20}
            max={100}
            onChange={(v) => show([set(l, "source.spacing", v)])}
            onCommit={(v) => src("spacing", v)}
          />
          <PropLabel>Bend</PropLabel>
          <SliderField
            label="Bend"
            value={Math.round(s.curve)}
            min={-100}
            max={100}
            onChange={(v) => show([set(l, "source.curve", v)])}
            onCommit={(v) => src("curve", v)}
          />
          <PropLabel>Outline</PropLabel>
          {s.outline ? (
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">
              <ColorField
                label="Outline color"
                value={s.outline.color}
                disabled={off}
                onChange={(v) => src("outline.color", v)}
                onClear={() => src("outline", null)}
              />
              <NumberField
                label="W"
                suffix="px"
                min={0}
                max={500}
                value={s.outline.width}
                onCommit={(v) => src("outline.width", v)}
                className="w-20"
              />
            </div>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={off}
              onClick={() =>
                src("outline", { color: "#000000", width: Math.max(1, Math.round(s.size / 16)) })
              }
            >
              Add outline
            </Button>
          )}
          <PropLabel>Shadow</PropLabel>
          {s.shadow ? (
            <div className="grid gap-1.5">
              <ColorField
                label="Shadow color"
                value={s.shadow.color}
                disabled={off}
                onChange={(v) => src("shadow.color", v)}
                onClear={() => src("shadow", null)}
              />
              <div className="grid grid-cols-3 gap-1.5">
                <NumberField
                  label="X"
                  value={Math.round(s.shadow.x)}
                  onCommit={(v) => src("shadow.x", v)}
                />
                <NumberField
                  label="Y"
                  value={Math.round(s.shadow.y)}
                  onCommit={(v) => src("shadow.y", v)}
                />
                <NumberField
                  label="Soft"
                  min={0}
                  value={Math.round(s.shadow.blur)}
                  onCommit={(v) => src("shadow.blur", v)}
                />
              </div>
            </div>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={off}
              onClick={() =>
                src("shadow", {
                  color: "#000000",
                  x: 0,
                  y: Math.round(s.size * 0.06),
                  blur: Math.round(s.size * 0.18),
                })
              }
            >
              Add shadow
            </Button>
          )}
        </PropGrid>
      </div>
    </InspectorSection>
  );
}

/** A shape layer: what shape, its fill and line. */
export function ShapeSection({
  layer: l,
  off,
  apply,
  show,
}: {
  layer: PicLayer;
  off: boolean;
  apply: Apply;
  show: Show;
}) {
  const s = l.source as ShapeSrc;
  const src = (path: string, value: unknown) =>
    apply([set(l, `source.${path}`, value)], `Look of ${l.name}`);
  const line = s.shape === "line" || s.shape === "arrow";
  return (
    <InspectorSection title="Shape">
      <PropGrid>
        <PropLabel>Shape</PropLabel>
        <Select
          label="Shape"
          size="sm"
          value={s.shape}
          options={(Object.keys(SHAPE_NAMES) as ShapeSrc["shape"][]).map((k) => ({
            value: k,
            label: SHAPE_NAMES[k],
          }))}
          onChange={(v) => src("shape", v)}
        />
        {line ? null : (
          <>
            <PropLabel>Fill</PropLabel>
            <ColorField
              label="Fill"
              value={s.fill}
              disabled={off}
              onChange={(v) => src("fill", v)}
              onClear={() => src("fill", null)}
            />
            <PropLabel>Fade to</PropLabel>
            <ColorField
              label="Fade to"
              value={s.gradient}
              disabled={off || !s.fill}
              onChange={(v) => src("gradient", v)}
              onClear={() => src("gradient", null)}
            />
          </>
        )}
        <PropLabel>Line</PropLabel>
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">
          <ColorField
            label="Line color"
            value={s.stroke}
            disabled={off}
            onChange={(v) => {
              const ops = [set(l, "source.stroke", v)];
              if (!s.strokeWidth) ops.push(set(l, "source.strokeWidth", 4));
              apply(ops, `Look of ${l.name}`);
            }}
            onClear={line ? undefined : () => src("stroke", null)}
          />
          <NumberField
            label="W"
            suffix="px"
            min={0}
            max={1000}
            value={s.strokeWidth}
            onCommit={(v) => src("strokeWidth", v)}
            className="w-20"
          />
        </div>
        {s.shape === "rect" ? (
          <>
            <PropLabel>Corners</PropLabel>
            <SliderField
              label="Corners"
              value={Math.round(s.radius)}
              min={0}
              max={Math.round(Math.min(l.width, l.height) / 2)}
              onChange={(v) => show([set(l, "source.radius", v)])}
              onCommit={(v) => src("radius", v)}
            />
          </>
        ) : null}
        {s.shape === "polygon" || s.shape === "star" ? (
          <>
            <PropLabel>{s.shape === "star" ? "Points" : "Corners"}</PropLabel>
            <NumberField
              label={s.shape === "star" ? "Points" : "Corners"}
              min={3}
              max={64}
              value={s.sides}
              onCommit={(v) => src("sides", Math.round(v))}
              className="w-20"
            />
          </>
        ) : null}
        {s.shape === "star" ? (
          <>
            <PropLabel>Inner</PropLabel>
            <SliderField
              label="Inner points"
              value={Math.round(s.inner * 100)}
              min={5}
              max={100}
              onChange={(v) => show([set(l, "source.inner", v / 100)])}
              onCommit={(v) => src("inner", v / 100)}
            />
          </>
        ) : null}
      </PropGrid>
    </InspectorSection>
  );
}

/** A game render layer: which one, and that it stays live. */
export function GameSection({
  layer: l,
  off,
  onChange,
}: {
  layer: PicLayer;
  off: boolean;
  onChange: () => void;
}) {
  const shot = l.source.kind === "game" ? l.source.shot : "";
  const [id = shot, rest = ""] = shot.split("@");
  return (
    <InspectorSection title="From the game">
      <div className="grid gap-2 text-xs">
        <div className="grid gap-0.5">
          <span className="truncate text-fg">{id.replace("~", " · ")}</span>
          <span className="truncate font-mono text-2xs text-faint">{rest}</span>
        </div>
        <p className="text-2xs text-faint">
          The game's own render. When the game changes and it's made again, this layer shows the new
          one.
        </p>
        <Button size="sm" variant="outline" disabled={off} onClick={onChange}>
          Change…
        </Button>
      </div>
    </InspectorSection>
  );
}

const SIDES: { value: Pin["x"]; label: string }[] = [
  { value: "start", label: "Start" },
  { value: "center", label: "Middle" },
  { value: "end", label: "End" },
];

/** How a layer follows the design's other sizes; on another size, whether it's set by hand. */
export function LayoutSection({
  layer: l,
  doc,
  view,
  off,
  apply,
}: {
  layer: PicLayer;
  doc: PicDoc;
  view: View;
  off: boolean;
  apply: Apply;
}) {
  const main = doc.layers.find((x) => x.id === l.id) ?? l;
  const pin = main.pin ?? autoPin(main, doc.width, doc.height);
  const board = boardOf(doc, view.board);
  const here = onlyHere(doc, view, l.id);
  const setPin = (p: Pin | null) =>
    apply([{ op: "set", layer: l.id, path: "pin", value: p }], `Layout of ${l.name} across sizes`);
  return (
    <InspectorSection title="Across sizes">
      <PropGrid>
        {board ? (
          <>
            <PropLabel>Here</PropLabel>
            <div className="flex items-center gap-2">
              <Segmented
                size="sm"
                label="Layout on this size"
                value={here ? "here" : "auto"}
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "here", label: "Only here" },
                ]}
                onChange={(v) => {
                  if (off) return;
                  if (v === "auto")
                    apply(
                      [{ op: "setBoard", board: board.id, path: `patches.${l.id}`, value: null }],
                      `${l.name} back to auto on ${board.name}`,
                    );
                  else
                    apply(
                      [
                        {
                          op: "setBoard",
                          board: board.id,
                          path: `patches.${l.id}`,
                          value: { transform: l.transform },
                        },
                      ],
                      `${l.name} only here on ${board.name}`,
                    );
                }}
              />
            </div>
          </>
        ) : null}
        <PropLabel>Keeps to</PropLabel>
        <div className="grid gap-1.5">
          <Segmented
            size="sm"
            label="Across"
            value={pin.x}
            options={SIDES.map((s) => ({
              ...s,
              label: s.value === "start" ? "Left" : s.value === "end" ? "Right" : "Middle",
            }))}
            onChange={(x) => !off && setPin({ ...pin, x })}
          />
          <Segmented
            size="sm"
            label="Down"
            value={pin.y}
            options={SIDES.map((s) => ({
              ...s,
              label: s.value === "start" ? "Top" : s.value === "end" ? "Bottom" : "Middle",
            }))}
            onChange={(y) => !off && setPin({ ...pin, y })}
          />
        </div>
        <PropLabel>Size</PropLabel>
        <Segmented
          size="sm"
          label="Size across sizes"
          value={pin.scale}
          options={[
            { value: "fit", label: "Fit" },
            { value: "fill", label: "Cover" },
            { value: "keep", label: "Same px" },
          ]}
          onChange={(scale) => !off && setPin({ ...pin, scale })}
        />
        {main.pin ? (
          <>
            <span />
            <Button size="sm" variant="ghost" disabled={off} onClick={() => setPin(null)}>
              From where it sits
            </Button>
          </>
        ) : null}
      </PropGrid>
    </InspectorSection>
  );
}

/** A layer's versions: pick the one shown, add one (a copy of the shown), rename, delete. */
export function VersionsSection({
  layer: l,
  doc,
  view,
  off,
  setView,
  apply,
}: {
  layer: PicLayer;
  doc: PicDoc;
  view: View;
  off: boolean;
  setView: (v: View) => void;
  apply: Apply;
}) {
  const main = doc.layers.find((x) => x.id === l.id) ?? l;
  const variants = main.variants;
  const pick = view.picks[l.id] ?? null;
  const [naming, setNaming] = useState<{ id: string | null; name: string } | null>(null);
  const choose = (id: string | null) => {
    const picks = { ...view.picks };
    if (id) picks[l.id] = id;
    else delete picks[l.id];
    setView({ ...view, picks });
  };
  const add = () => {
    const ids = new Set(variants.map((v) => v.id));
    let n = variants.length + 2;
    while (ids.has(`v${n}`)) n++;
    const id = `v${n}`;
    const cur = variants.find((v) => v.id === pick);
    apply(
      [
        {
          op: "set",
          layer: l.id,
          path: "variants",
          value: [...variants, { id, name: `${main.name} ${n}`, patch: cur?.patch ?? {} }],
        },
      ],
      `New version of ${main.name}`,
    );
    choose(id);
  };
  const rename = (id: string | null, name: string) => {
    const n = name.trim();
    if (!n) return;
    if (id === null) apply([{ op: "set", layer: l.id, path: "name", value: n }]);
    else
      apply([
        {
          op: "set",
          layer: l.id,
          path: "variants",
          value: variants.map((v) => (v.id === id ? { ...v, name: n } : v)),
        },
      ]);
  };
  const remove = (id: string) => {
    apply(
      [{ op: "set", layer: l.id, path: "variants", value: variants.filter((v) => v.id !== id) }],
      `Delete a version of ${main.name}`,
    );
    if (pick === id) choose(null);
  };
  const rows = [{ id: null as string | null, name: main.name }, ...variants];
  return (
    <InspectorSection
      title="Versions"
      actions={
        <IconButton
          icon={PlusIcon}
          label="Add a version of this layer"
          size="sm"
          disabled={off}
          onClick={add}
        />
      }
    >
      {variants.length === 0 ? (
        <p className="text-2xs text-faint">
          One version. Add another (a new headline, another background) and change it; every size
          gets each version.
        </p>
      ) : (
        <div className="grid gap-0.5">
          {rows.map((r, i) => (
            <div
              key={r.id ?? "base"}
              className={cn(
                "group flex h-7 items-center gap-1.5 rounded-[var(--radius-small)] px-1.5 text-xs",
                r.id === pick ? "bg-selected text-fg" : "text-muted hover:bg-surface-3",
              )}
            >
              <span className="w-4 shrink-0 text-2xs text-faint tabular-nums">{i + 1}</span>
              {naming && naming.id === r.id ? (
                <Input
                  aria-label="Version name"
                  autoFocus
                  className="h-5 flex-1 text-xs"
                  value={naming.name}
                  onChange={(e) => setNaming({ id: r.id, name: e.target.value })}
                  onBlur={() => {
                    rename(r.id, naming.name);
                    setNaming(null);
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setNaming(null);
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left"
                  onClick={() => choose(r.id)}
                  onDoubleClick={() => !off && setNaming({ id: r.id, name: r.name })}
                >
                  {r.name}
                </button>
              )}
              {r.id ? (
                <IconButton
                  icon={TrashIcon}
                  label="Delete this version"
                  size="sm"
                  disabled={off}
                  className="opacity-0 group-hover:opacity-100"
                  onClick={() => remove(r.id as string)}
                />
              ) : null}
            </div>
          ))}
        </div>
      )}
    </InspectorSection>
  );
}
