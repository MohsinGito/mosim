import type { JsonObject } from "@mosim/runtime";
import { useState } from "react";
import { toast } from "sonner";
import { patchContent } from "@/areas/play/link";
import { clampInsets, detectInsets } from "@/areas/ui/slices";
import { Badge, Button, NumberField, Tooltip } from "@/kit";
import { Wand2 } from "@/kit/icons";
import { cn } from "@/lib/utils";
import type { PictureEngine } from "./engine/engine";
import { PictureEditor } from "./PictureEditor";

type Insets = [number, number, number, number];
const SIDES = ["Top", "Right", "Bottom", "Left"] as const;

const savedOf = (def: JsonObject | undefined): Insets => {
  const v = Array.isArray(def?.insets) ? (def.insets as number[]) : [];
  return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0];
};

/** The picture's pixels, drawn by the engine (to find where rows and columns stop changing). */
async function pixelsOf(engine: PictureEngine): Promise<ImageData> {
  const { blob } = await engine.ask<"export">({ t: "export", scale: 1, type: "image/png" });
  const bmp = await createImageBitmap(blob);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const x = c.getContext("2d", { willReadFrequently: true });
  if (!x) throw new Error("can't read the picture");
  x.drawImage(bmp, 0, 0);
  bmp.close();
  return x.getImageData(0, 0, c.width, c.height);
}

/**
 * The picture editor's 9-slice mode (plan `studio-content`, embedded in UI kit › Slices, doc 08):
 * the slice's picture with four guides to drag, Mosim's detected insets, and the picture
 * stretched to three sizes so a bad slice is obvious. Saves the theme's `slices` (or
 * `kit/slices.json` in a runtime game).
 */
export function NineSlice({
  project,
  name,
  file,
  own = false,
  def,
  image,
  url,
  onClose,
}: {
  project: string;
  name: string;
  /**
   * The file the slice is in: its own `<id>.slice.json` (`own`), the game's `theme.json` (under
   * `slices`) or `kit/slices.json`.
   */
  file: string;
  /** The file holds this one slice. */
  own?: boolean;
  def: JsonObject | undefined;
  /** The slice's picture, project-relative. */
  image: string | null;
  /** The same picture's URL (for the stretched previews). */
  url: string | null;
  onClose: () => void;
}) {
  const saved = savedOf(def);
  const [insets, setInsets] = useState<Insets>(saved);
  const [size, setSize] = useState<[number, number] | null>(null);
  const [busy, setBusy] = useState(false);
  // What was just saved, until the file comes back as `def` (so Save hides at once).
  const [justSaved, setJustSaved] = useState<Insets | null>(null);
  const [w, h] = size ?? [1, 1];
  const was = justSaved ?? saved;
  const changed = insets.some((v, i) => v !== was[i]);
  const set = (i: number, v: number) => {
    const next = [...insets] as Insets;
    next[i] = v;
    setInsets(clampInsets(next, w, h));
  };

  const save = async () => {
    setBusy(true);
    const sent = [...insets] as Insets;
    // Hide Save at once; it comes back if the write fails.
    setJustSaved(sent);
    try {
      await patchContent(
        project,
        file,
        [
          {
            op: "add",
            path: own
              ? "/insets"
              : `${file.startsWith("/") ? "/slices" : ""}/${name.replace(/~/g, "~0").replace(/\//g, "~1")}/insets`,
            value: sent,
          },
        ],
        `Slice ${name}`,
      );
      toast.success(`Saved ${name} insets`);
    } catch (e) {
      setJustSaved(null);
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const detect = async (engine: PictureEngine) => {
    try {
      const px = await pixelsOf(engine);
      setInsets(clampInsets(detectInsets(px.data, px.width, px.height), px.width, px.height));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  /** One guide, dragged in the picture's pixels (its box is the guide's parent). */
  const guide = (side: number, px: number) => {
    const [t, r, b, l] = insets;
    const vertical = side === 1 || side === 3;
    const pos = side === 0 ? t : side === 1 ? w - r : side === 2 ? h - b : l;
    const move = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const box = e.currentTarget.parentElement?.getBoundingClientRect();
      if (!box) return;
      const x = ((e.clientX - box.left) / box.width) * w;
      const y = ((e.clientY - box.top) / box.height) * h;
      set(side, Math.round(side === 0 ? y : side === 1 ? w - x : side === 2 ? h - y : x));
    };
    const grab = 9 * px;
    return (
      <div
        key={side}
        role="slider"
        aria-label={`${SIDES[side]} inset`}
        aria-valuenow={insets[side]}
        tabIndex={0}
        onPointerDown={(e) => {
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={move}
        onKeyDown={(e) => {
          const d =
            e.key === "ArrowUp" || e.key === "ArrowLeft"
              ? -1
              : e.key === "ArrowDown" || e.key === "ArrowRight"
                ? 1
                : 0;
          if (!d) return;
          e.stopPropagation();
          set(side, (insets[side] ?? 0) + (side === 1 || side === 2 ? -d : d));
        }}
        className="group absolute z-10 outline-none"
        style={
          vertical
            ? {
                left: pos - grab / 2,
                top: -20 * px,
                bottom: -20 * px,
                width: grab,
                cursor: "ew-resize",
              }
            : {
                top: pos - grab / 2,
                left: -20 * px,
                right: -20 * px,
                height: grab,
                cursor: "ns-resize",
              }
        }
      >
        <span
          className={cn(
            "pointer-events-none absolute bg-accent/70 group-hover:bg-accent group-focus-visible:bg-accent",
            vertical ? "inset-y-0 left-1/2" : "inset-x-0 top-1/2",
          )}
          style={vertical ? { width: px } : { height: px }}
        />
        <span
          className={cn(
            "pointer-events-none absolute rounded-[var(--radius-small)] bg-accent px-1 font-mono text-2xs leading-4 text-bg",
            vertical
              ? "left-1/2 top-0 -translate-x-1/2 -translate-y-full"
              : "left-0 top-1/2 -translate-x-full -translate-y-1/2",
          )}
          style={{ scale: String(px), transformOrigin: vertical ? "50% 100%" : "100% 50%" }}
        >
          {insets[side]}
        </span>
      </div>
    );
  };

  const border = (k: number) => insets.map((v) => `${Math.max(1, v * k)}px`).join(" ");

  if (!image) {
    return (
      <div className="dot-grid grid flex-1 place-items-center rounded-[var(--radius-card)] border border-line bg-bg">
        <span className="text-sm text-faint">This slice has no image.</span>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3">
      <div className="grid min-w-0 shrink-0 gap-0.5">
        <span className="truncate font-mono text-md text-fg">{name}</span>
        <span className="truncate text-xs text-muted">
          Drag the guides so corners sit outside them; the middle stretches. Pinch or ⌘-scroll to
          zoom.
        </span>
      </div>
      <div className="flex min-h-0 flex-1 overflow-hidden rounded-[var(--radius-card)] border border-line">
        <PictureEditor
          project={project}
          image={image}
          editable={false}
          onMeasured={setSize}
          marks={(px) => (
            <>
              <div
                className="pointer-events-none absolute border border-dashed border-accent/50 bg-accent/10"
                style={{
                  top: insets[0],
                  right: insets[1],
                  bottom: insets[2],
                  left: insets[3],
                  borderWidth: px,
                }}
              />
              {[0, 1, 2, 3].map((side) => guide(side, px))}
            </>
          )}
          embed={{
            tools: [],
            bar: ({ engine }) => (
              <>
                {SIDES.map((s, i) => (
                  <NumberField
                    key={s}
                    label={s}
                    value={insets[i] ?? 0}
                    min={0}
                    onCommit={(v) => set(i, v)}
                    className="w-24"
                  />
                ))}
                {size ? (
                  <Badge mono>
                    {size[0]}×{size[1]}
                  </Badge>
                ) : null}
                <Tooltip content="Finds where rows and columns stop changing">
                  <Button size="sm" icon={Wand2} onClick={() => void detect(engine)}>
                    Detect
                  </Button>
                </Tooltip>
                <span className="mx-0.5 h-5 w-px bg-line" />
                <Button variant="ghost" size="sm" onClick={onClose}>
                  {changed ? "Cancel" : "Close"}
                </Button>
                {changed ? (
                  <Button variant="primary" size="sm" loading={busy} onClick={() => void save()}>
                    Save insets
                  </Button>
                ) : null}
              </>
            ),
            side: (
              <aside className="flex w-56 shrink-0 flex-col gap-3 overflow-auto border-l border-line bg-surface p-3">
                <span className="text-xs font-medium text-muted">Stretched</span>
                {url
                  ? (
                      [
                        ["Small", 80, 56],
                        ["Wide", 180, 64],
                        ["Tall", 100, 160],
                      ] as const
                    ).map(([label, pw, ph]) => (
                      <div key={label} className="grid gap-1">
                        <span className="text-2xs text-faint">
                          {label} · {pw}×{ph}
                        </span>
                        <div className="checker grid place-items-center rounded-[var(--radius-control)] border border-line p-3">
                          <div
                            style={{
                              width: pw,
                              height: ph,
                              borderStyle: "solid",
                              borderWidth: border(0.5),
                              borderImage: `url("${url}") ${insets.join(" ")} fill / ${border(0.5)} ${def?.fill === "tile" ? "round" : "stretch"}`,
                            }}
                          />
                        </div>
                      </div>
                    ))
                  : null}
              </aside>
            ),
          }}
        />
      </div>
    </div>
  );
}
