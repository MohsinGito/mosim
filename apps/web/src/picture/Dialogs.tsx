import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicOp } from "@/generated/PicOp";
import { Button, Dialog, Field, Input, NumberField, Slider, Switch } from "@/kit";
import { cn } from "@/lib/utils";
import type { PictureEngine } from "./engine/engine";

const MAX = 16384;

/** Canvas size: a new size, the picture kept at one of nine places (pad, cut or power of two). */
export function CanvasDialog({
  doc,
  open,
  onOpenChange,
  apply,
}: {
  doc: PicDoc;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  apply: (ops: PicOp[], label?: string) => void;
}) {
  const [w, setW] = useState(doc.width);
  const [h, setH] = useState(doc.height);
  const [anchor, setAnchor] = useState<[number, number]>([0.5, 0.5]);
  useEffect(() => {
    if (open) {
      setW(doc.width);
      setH(doc.height);
    }
  }, [open, doc.width, doc.height]);
  const pow2 = (v: number) => 2 ** Math.ceil(Math.log2(Math.max(1, v)));
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Canvas size"
      description="More room around the picture, or less. Layers keep their size."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              apply(
                [
                  {
                    op: "canvas",
                    width: w,
                    height: h,
                    dx: (w - doc.width) * anchor[0],
                    dy: (h - doc.height) * anchor[1],
                  },
                ],
                `Canvas ${w}×${h}`,
              );
              onOpenChange(false);
            }}
          >
            Apply
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-[1fr_auto] gap-4">
        <div className="grid gap-2">
          <NumberField label="Width" suffix="px" min={1} max={MAX} value={w} onCommit={setW} />
          <NumberField label="Height" suffix="px" min={1} max={MAX} value={h} onCommit={setH} />
          <div className="flex flex-wrap gap-1">
            <Button
              size="sm"
              onClick={() => {
                setW(doc.width + 32);
                setH(doc.height + 32);
              }}
            >
              Pad 16 px
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setW(pow2(doc.width));
                setH(pow2(doc.height));
              }}
            >
              Power of two
            </Button>
          </div>
        </div>
        <fieldset className="grid grid-cols-3 gap-1 self-start" aria-label="Keep the picture at">
          {[0, 0.5, 1].flatMap((ay) =>
            [0, 0.5, 1].map((ax) => (
              <button
                key={`${ax}-${ay}`}
                type="button"
                aria-label={`Anchor ${ax},${ay}`}
                aria-pressed={anchor[0] === ax && anchor[1] === ay}
                onClick={() => setAnchor([ax, ay])}
                className={cn(
                  "size-6 rounded-[var(--radius-small)] border border-line",
                  anchor[0] === ax && anchor[1] === ay
                    ? "bg-accent"
                    : "bg-surface-2 hover:bg-surface-3",
                )}
              />
            )),
          )}
        </fieldset>
      </div>
    </Dialog>
  );
}

/** Resize: the whole picture to a new size, smooth or with hard pixels (pixel art). */
export function ResizeDialog({
  doc,
  open,
  onOpenChange,
  apply,
  asked,
}: {
  doc: PicDoc;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  apply: (ops: PicOp[], label?: string) => void;
  asked?: [number, number] | null | undefined;
}) {
  const [w, setW] = useState(doc.width);
  const [h, setH] = useState(doc.height);
  const [keep, setKeep] = useState(true);
  const [smooth, setSmooth] = useState(doc.smooth);
  useEffect(() => {
    if (open) {
      setW(doc.width);
      setH(doc.height);
      setSmooth(doc.smooth);
    }
  }, [open, doc.width, doc.height, doc.smooth]);
  const r = doc.width / doc.height;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Resize"
      description="Scales every layer. Layers keep their full pixels, so you can resize back."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              const ops: PicOp[] = [];
              if (w !== doc.width || h !== doc.height)
                ops.push({ op: "resize", width: w, height: h });
              if (smooth !== doc.smooth) ops.push({ op: "settings", smooth });
              if (ops.length) apply(ops, `Resize to ${w}×${h}`);
              onOpenChange(false);
            }}
          >
            Resize
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            label="Width"
            suffix="px"
            min={1}
            max={MAX}
            value={w}
            onCommit={(v) => {
              setW(v);
              if (keep) setH(Math.max(1, Math.round(v / r)));
            }}
          />
          <NumberField
            label="Height"
            suffix="px"
            min={1}
            max={MAX}
            value={h}
            onCommit={(v) => {
              setH(v);
              if (keep) setW(Math.max(1, Math.round(v * r)));
            }}
          />
        </div>
        <span className="flex items-center gap-2 text-xs text-muted">
          <Switch label="Keep the shape" checked={keep} onChange={setKeep} />
          Keep the shape
        </span>
        <span className="flex items-center gap-2 text-xs text-muted">
          <Switch label="Hard pixels" checked={!smooth} onChange={(on) => setSmooth(!on)} />
          Hard pixels (pixel art)
        </span>
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            onClick={() => {
              setW(Math.round(doc.width / 2));
              setH(Math.round(doc.height / 2));
            }}
          >
            Half
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setW(doc.width * 2);
              setH(doc.height * 2);
            }}
          >
            Double
          </Button>
          {asked ? (
            <Button
              size="sm"
              onClick={() => {
                setW(asked[0]);
                setH(asked[1]);
              }}
            >
              Asked {asked[0]}×{asked[1]}
            </Button>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

const FORMATS = [
  { type: "image/png", ext: "png", label: "PNG" },
  { type: "image/jpeg", ext: "jpg", label: "JPG" },
  { type: "image/webp", ext: "webp", label: "WebP" },
] as const;

function Chips<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: readonly { value: T; label: string }[];
  value: T[];
  onChange: (v: T[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])}
            className={cn(
              "h-6 rounded-[var(--radius-control)] border px-2 text-xs",
              on
                ? "border-accent/40 bg-selected text-fg"
                : "border-line text-muted hover:bg-surface-3",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Export: the picture in several formats and sizes at once, into Studio's exports. */
export function ExportDialog({
  doc,
  name,
  open,
  onOpenChange,
  engine,
  exportFiles,
}: {
  doc: PicDoc;
  name: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  engine: PictureEngine;
  exportFiles: (files: { name: string; blob: Blob }[]) => Promise<string[]>;
}) {
  const [types, setTypes] = useState<string[]>(["image/png"]);
  const [scales, setScales] = useState<number[]>([1]);
  const [quality, setQuality] = useState(0.9);
  const [base, setBase] = useState(name);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setBase(name);
  }, [open, name]);
  const fits = (s: number) => doc.width * s <= MAX && doc.height * s <= MAX;
  const count = types.length * scales.filter(fits).length;
  const stem =
    base
      .trim()
      .replace(/[^A-Za-z0-9_.-]+/g, "-")
      .replace(/^[-.]+/, "") || "picture";
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Export"
      description="Files go to Studio, in Exports."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!count}
            onClick={async () => {
              setBusy(true);
              try {
                const files: { name: string; blob: Blob }[] = [];
                for (const f of FORMATS) {
                  if (!types.includes(f.type)) continue;
                  for (const s of scales.filter(fits)) {
                    const { blob } = await engine.ask<"export">({
                      t: "export",
                      scale: s,
                      type: f.type,
                      ...(f.type === "image/png" ? {} : { quality }),
                    });
                    files.push({ name: `${stem}${s > 1 ? `@${s}x` : ""}.${f.ext}`, blob });
                  }
                }
                const out = await exportFiles(files);
                toast.success(`Exported ${out.length} file${out.length === 1 ? "" : "s"}`, {
                  description: "In Studio, under Exports.",
                });
                onOpenChange(false);
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Export {count || ""}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <Field label="Name">
          <Input value={base} onChange={(e) => setBase(e.target.value)} />
        </Field>
        <Field label="Formats">
          <Chips
            options={FORMATS.map((f) => ({ value: f.type as string, label: f.label }))}
            value={types}
            onChange={setTypes}
          />
        </Field>
        <Field label="Sizes">
          <Chips
            options={[1, 2, 3].map((s) => ({
              value: s,
              label: `@${s}x · ${doc.width * s}×${doc.height * s}`,
            }))}
            value={scales}
            onChange={setScales}
          />
        </Field>
        {types.some((t) => t !== "image/png") ? (
          <Field label={`Quality ${Math.round(quality * 100)}%`}>
            <Slider
              label="Quality"
              value={quality}
              min={0.4}
              max={1}
              step={0.01}
              onChange={setQuality}
            />
          </Field>
        ) : null}
      </div>
    </Dialog>
  );
}
