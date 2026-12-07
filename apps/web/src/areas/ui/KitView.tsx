import { fontStack, type JsonObject } from "@mosim/runtime";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useKit, useProject, useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import { Badge, Card, EmptyState, Popover, PopoverClose, Skeleton, Slider, Tabs } from "@/kit";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { NineSlice } from "@/picture/NineSlice";
import { RefTiles } from "../play/Bottom";
import { FolderTile } from "../shared/FolderTiles";

/** Sets one token (`["text", "title", "size"]`); lint and thumbnails follow. */
async function setToken(project: string | null, path: string[], value: unknown) {
  if (!project) return;
  try {
    await rpc("kit.set", { project, path, value: value as never });
  } catch (e) {
    toast.error((e as Error).message);
  }
}

/** A size slider that previews while dragging and writes the token once, on release. */
function SizeSlider({
  project,
  style,
  field,
  value,
  draft,
  onDraft,
}: {
  project: string | null;
  style: string;
  field: "size" | "min";
  value: number;
  /** The value while dragging (the row's sample follows it), else null. */
  draft: number | null;
  onDraft: (v: number | null) => void;
}) {
  const setDraft = onDraft;
  return (
    <div className="flex w-36 items-center gap-2">
      <Slider
        label={`${style} ${field}`}
        value={draft ?? value}
        min={8}
        max={96}
        step={1}
        tone={field === "min" ? "iris" : "accent"}
        onChange={setDraft}
        onCommit={(v) => {
          setDraft(null);
          if (v !== value) void setToken(project, ["text", style, field], v);
        }}
      />
      <span className="w-12 text-right font-mono text-2xs text-muted">
        {field === "min" ? "≥" : ""}
        {draft ?? value}
      </span>
    </div>
  );
}

/** Relative luminance (0 dark … 1 light) of `#rgb`/`#rrggbb[aa]`, or undefined for other forms. */
function luminance(hex: string | undefined): number | undefined {
  const m = hex?.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i)?.[1];
  if (!m) return undefined;
  const full = m.length === 3 ? [...m].map((c) => c + c).join("") : m.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Dark text can't be read on the dark editor: it shows on the kit's own colour that reads best
 * behind it (the game puts it on something light too), else none.
 */
function backdropFor(text: string | undefined, colors: Record<string, string>): string | undefined {
  const l = luminance(text);
  if (l === undefined || l > 0.18) return undefined;
  let best: [string, number] | undefined;
  for (const hex of Object.values(colors)) {
    if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) continue;
    const ratio = ((luminance(hex) ?? 0) + 0.05) / (l + 0.05);
    if (!best || ratio > best[1]) best = [hex, ratio];
  }
  return best && best[1] >= 3 ? best[0] : undefined;
}

/** What a `from` ref's kind reads as in a colour's use line. */
const USE_KINDS: Record<string, [string, string]> = {
  ui: ["screen", "screens"],
  style: ["text style", "text styles"],
  actor: ["actor", "actors"],
  component: ["kit piece", "kit pieces"],
  scene: ["scene", "scenes"],
  code: ["code file", "code files"],
};

/** Use kinds shown as Content tiles; a click opens them in the Scene view. */
const TILE_KINDS = new Set(["ui", "actor", "scene"]);

const usesLabel = (kind: string, n: number) => {
  const names = USE_KINDS[kind] ?? [kind, kind];
  return `${n} ${n === 1 ? names[0] : names[1]}`;
};

/**
 * One colour: its swatch opens the picker; the rest opens every place it's used, from the index
 * (grouped by kind, each with its file and line).
 */
function ColorCard({
  project,
  name,
  hex,
  onOpen,
}: {
  project: string | null;
  name: string;
  hex: string;
  /** Go to a use (`ui:shop`, `style:title`); undefined for kinds with nowhere to go. */
  onOpen: (ref: string) => void;
}) {
  const uses = useRpc("index.uses", project ? { project, ref: `color:${name}` } : null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  // kind → item name → where (file:line), deduped.
  const groups = new Map<string, Map<string, Set<string>>>();
  for (const u of uses.data ?? []) {
    const code = u.source === "code" || !u.fromRef;
    const kind = code ? "code" : (u.fromRef?.split(":")[0] ?? "");
    const item = code ? u.path : (u.fromRef?.slice(u.fromRef.indexOf(":") + 1) ?? "");
    const at = `${u.path}${u.line ? `:${u.line}` : ""}`;
    if (!groups.has(kind)) groups.set(kind, new Map());
    const items = groups.get(kind);
    if (!items?.has(item)) items?.set(item, new Set());
    items?.get(item)?.add(at);
  }
  const summary = !uses.data
    ? "…"
    : groups.size === 0
      ? "Not used"
      : [...groups].map(([kind, items]) => usesLabel(kind, items.size)).join(" · ");
  return (
    <Card {...dragRef(`color:${name}`, name)} className="flex items-center gap-3 p-2">
      <label
        className="relative size-9 shrink-0 cursor-pointer overflow-hidden rounded-[var(--radius-control)] border border-line-2"
        style={{ background: hex }}
        title={`Change ${name}`}
      >
        <input
          type="color"
          aria-label={`Colour ${name}`}
          defaultValue={/^#[0-9a-f]{6}$/i.test(hex) ? hex : "#000000"}
          onBlur={(e) =>
            e.target.value.toLowerCase() !== hex.toLowerCase() &&
            void setToken(project, ["color", name], e.target.value.toUpperCase())
          }
          className="absolute inset-0 cursor-pointer opacity-0"
        />
      </label>
      <Popover
        open={open}
        onOpenChange={setOpen}
        className="w-[440px]"
        trigger={
          <button
            type="button"
            title="Where it's used"
            className="-m-1 grid min-w-0 flex-1 rounded-[var(--radius-control)] p-1 text-left hover:bg-surface-3 focus-visible:outline-1 focus-visible:outline-accent"
          >
            <span className="truncate text-sm text-fg">{name}</span>
            <span className="font-mono text-2xs text-faint">{hex}</span>
            <span className="truncate text-2xs text-muted">{summary}</span>
          </button>
        }
      >
        <div className="grid gap-3">
          <div className="flex items-center gap-2">
            <span
              className="size-5 shrink-0 rounded-full border border-line-2"
              style={{ background: hex }}
            />
            <span className="truncate text-sm font-medium text-fg">{name}</span>
            <span className="ml-auto font-mono text-2xs text-faint">{hex}</span>
          </div>
          {!uses.data ? (
            <Skeleton lines={2} className="p-0" />
          ) : groups.size === 0 ? (
            <p className="text-xs text-faint">Nothing uses this colour.</p>
          ) : (
            [...groups].map(([kind, items]) => (
              <div key={kind} className="grid gap-1">
                <span className="text-2xs font-medium tracking-wide text-muted uppercase">
                  {usesLabel(kind, items.size)}
                </span>
                {TILE_KINDS.has(kind) ? (
                  <RefTiles
                    refs={[...items.keys()].map((item) => `${kind}:${item}`)}
                    onOpen={(ref) => {
                      close();
                      onOpen(ref);
                    }}
                  />
                ) : kind === "style" ? (
                  <div className="flex flex-wrap gap-1.5">
                    {[...items.keys()].map((item) => (
                      <PopoverClose key={item} asChild>
                        <button
                          type="button"
                          onClick={() => onOpen(`style:${item}`)}
                          className="rounded-[var(--radius-control)] border border-line bg-surface px-2 py-1 font-mono text-xs text-muted hover:border-line-2 hover:text-fg"
                        >
                          {item}
                        </button>
                      </PopoverClose>
                    ))}
                  </div>
                ) : (
                  [...items].map(([item, at]) => (
                    <div key={item} className="grid min-w-0 px-1.5 py-1">
                      {kind === "code" ? null : (
                        <span className="truncate text-xs text-fg">{item}</span>
                      )}
                      {[...at].map((where) => (
                        <span
                          key={where}
                          className="truncate font-mono text-2xs text-faint"
                          title={where}
                        >
                          {where}
                        </span>
                      ))}
                    </div>
                  ))
                )}
              </div>
            ))
          )}
        </div>
      </Popover>
    </Card>
  );
}

/**
 * One text style: a sample in its font and colour, and its size and smallest-size sliders. The
 * sample follows a slider while it drags (at the smallest size while that one drags).
 */
function TextStyleRow({
  project,
  name,
  style: s,
  fonts,
  colors,
}: {
  project: string | null;
  name: string;
  style: JsonObject;
  fonts: Record<string, string>;
  colors: Record<string, string>;
}) {
  const [size, setSize] = useState<number | null>(null);
  const [min, setMin] = useState<number | null>(null);
  const font = typeof s.font === "string" ? fonts[s.font] : undefined;
  const color = typeof s.color === "string" ? (colors[s.color] ?? s.color) : undefined;
  const stroke = Number(s.stroke) || 0;
  const strokeColor =
    typeof s.strokeColor === "string" ? (colors[s.strokeColor] ?? s.strokeColor) : colors.outline;
  const backdrop = backdropFor(color, colors);
  const savedSize = Number(s.size) || 16;
  const savedMin = Number(s.min ?? s.size) || 16;
  const shown = min ?? size ?? savedSize;
  return (
    <div {...dragRef(`style:${name}`, name)} className="flex items-center gap-4 px-4 py-3">
      <span className="w-24 font-mono text-sm text-muted">{name}</span>
      <div className="grid min-w-0 flex-1 justify-items-start gap-0.5">
        <span
          className="inline-block max-w-full truncate rounded-[var(--radius-small)] leading-normal transition-[font-size] duration-75"
          style={{
            fontSize: shown * 0.75,
            fontFamily: fontStack(font, "var(--font-ui)"),
            color,
            ...(backdrop ? { background: backdrop, padding: "0 8px" } : {}),
            ...(stroke && strokeColor
              ? { WebkitTextStroke: `${stroke * 0.75}px ${strokeColor}`, paintOrder: "stroke fill" }
              : {}),
          }}
        >
          The candle warms the frost
        </span>
        {min !== null ? (
          <span className="text-2xs text-iris">Smallest it gets on a small screen</span>
        ) : size !== null ? (
          <span className="text-2xs text-accent">Normal size</span>
        ) : null}
      </div>
      <SizeSlider
        project={project}
        style={name}
        field="size"
        value={savedSize}
        draft={size}
        onDraft={setSize}
      />
      <SizeSlider
        project={project}
        style={name}
        field="min"
        value={savedMin}
        draft={min}
        onDraft={setMin}
      />
      <span className="w-28 truncate text-right text-xs text-faint">
        {font ?? String(s.font ?? "")}
      </span>
    </div>
  );
}

type SliceFile = { file: string; folder: string };

/** Font files the kit names (`kit/fonts.json` `{ family, file }`), loaded so previews use them. */
function useKitFonts(
  projectId: string | null,
  files: Record<string, string>,
  fonts: Record<string, string>,
) {
  const key = JSON.stringify([projectId, files]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the files
  useEffect(() => {
    if (!projectId) return;
    for (const [name, file] of Object.entries(files)) {
      const family = fonts[name];
      if (!family) continue;
      void new FontFace(family, `url(${fileUrl(projectId, file)})`)
        .load()
        .then((f) => document.fonts.add(f))
        .catch(() => {});
    }
  }, [key]);
}

/** The kit as data: text styles, colours, fonts, slices (doc 02, Kit), with live controls. */
export function KitView({
  onOpenRef,
  start,
}: {
  /** Opens a screen, actor or scene (the host closes the kit). */
  onOpenRef?: (ref: string) => void;
  /** The tab (and slice) it opens on. */
  start?: KitStart | undefined;
} = {}) {
  const project = useProject();
  const projectId = useProjectId();
  const [editing, setEditing] = useState<string | null>(start?.slice ?? null);
  const [tab, setTab] = useState<"text" | "colours" | "fonts" | "slices">(
    start?.slice ? "slices" : (start?.tab ?? "text"),
  );
  const kit = useKit() as JsonObject | undefined;
  const text = (kit?.text ?? {}) as Record<string, JsonObject>;
  const colors = (kit?.color ?? {}) as Record<string, string>;
  const fonts = (kit?.font ?? {}) as Record<string, string>;
  const fontFiles = (kit?.$fontFiles ?? {}) as Record<string, string>;
  useKitFonts(projectId, fontFiles, fonts);
  const sliceDefs = Object.entries((kit?.slices ?? {}) as Record<string, JsonObject>).filter(
    ([k]) => !k.startsWith("$"),
  );
  // Slices kept one per file sit in folders (`kit/slices/<folder>/`); the rest in one list.
  const sliceFiles = (kit?.$sliceFiles ?? {}) as Record<string, SliceFile>;
  const folders = new Map<string, [string, JsonObject][]>();
  for (const entry of sliceDefs) {
    const folder = sliceFiles[entry[0]]?.folder ?? "";
    folders.set(folder, [...(folders.get(folder) ?? []), entry]);
  }
  const grouped = [...folders.entries()].sort(([a], [b]) =>
    a === "" ? 1 : b === "" ? -1 : a.localeCompare(b),
  );
  const count = (n: number) => <Badge>{n}</Badge>;
  /** A slice's picture, project-relative. */
  const sliceImage = (def: JsonObject | undefined) =>
    typeof def?.image === "string" && project?.config.assets.images
      ? `${project.config.assets.images}/${def.image}`
      : null;
  const sliceUrl = (def: JsonObject | undefined) => {
    const image = sliceImage(def);
    return image && projectId ? fileUrl(projectId, image) : null;
  };
  const editingDef = sliceDefs.find(([n]) => n === editing)?.[1];
  const editingFile = editing ? sliceFiles[editing] : undefined;
  if (!kit || Object.keys(kit).every((k) => k.startsWith("$"))) {
    return (
      <EmptyState art="screens" title="No kit yet">
        The game's colours, text styles, fonts and slices go in a{" "}
        <code className="font-mono">kit</code> folder. Ask the dock to make one.
      </EmptyState>
    );
  }
  return (
    <div className="flex h-[min(680px,72vh)] min-h-0 flex-col">
      <Tabs
        value={tab}
        onChange={setTab}
        className="shrink-0 border-b border-line px-6"
        tabs={[
          { value: "text", label: "Text styles", badge: count(Object.keys(text).length) },
          { value: "colours", label: "Colours", badge: count(Object.keys(colors).length) },
          { value: "fonts", label: "Fonts", badge: count(Object.keys(fonts).length) },
          { value: "slices", label: "Slices", badge: count(sliceDefs.length) },
        ]}
      />
      <div className="min-h-0 flex-1 overflow-auto p-6">
        {tab === "text" ? (
          <Card className="grid divide-y divide-line">
            <div className="flex items-center gap-4 px-4 py-2 text-2xs font-medium tracking-wide text-faint uppercase">
              <span className="w-24">Style</span>
              <span className="min-w-0 flex-1">Preview</span>
              <span className="w-36">Size</span>
              <span className="w-36" title="Text shrinks to fit small screens, never below this">
                Smallest
              </span>
              <span className="w-28 text-right">Font</span>
            </div>
            {Object.entries(text).map(([name, s]) => (
              <TextStyleRow
                key={name}
                project={projectId}
                name={name}
                style={s}
                fonts={fonts}
                colors={colors}
              />
            ))}
          </Card>
        ) : null}
        {tab === "colours" ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2">
            {Object.entries(colors).map(([name, hex]) => (
              <ColorCard
                key={name}
                project={projectId}
                name={name}
                hex={hex}
                onOpen={(ref) => (ref.startsWith("style:") ? setTab("text") : onOpenRef?.(ref))}
              />
            ))}
          </div>
        ) : null}
        {tab === "fonts" ? (
          <Card className="grid divide-y divide-line">
            {Object.entries(fonts).map(([name, family]) => (
              <div key={name} className="flex items-center gap-4 px-4 py-3">
                <span className="w-24 font-mono text-sm text-muted">{name}</span>
                <span
                  className="min-w-0 flex-1 truncate text-xl text-fg"
                  style={{ fontFamily: fontStack(family, "var(--font-ui)") }}
                >
                  The candle warms the frost
                </span>
                <span className="w-40 truncate text-right text-xs text-faint">
                  {fontFiles[name] ? fontFiles[name].split("/").pop() : family}
                </span>
              </div>
            ))}
          </Card>
        ) : null}
        {tab === "slices" && editing && projectId ? (
          <div className="grid h-full min-h-0 grid-cols-[200px_minmax(0,1fr)] gap-5">
            <div className="-ml-2 grid min-h-0 content-start gap-0.5 overflow-auto pl-2">
              {grouped.map(([folder, list]) => (
                <div key={folder} className="grid gap-0.5">
                  {grouped.length > 1 ? (
                    <span className="px-2 pt-2 pb-1 text-2xs font-medium tracking-wide text-faint uppercase">
                      {folder || "Other"}
                    </span>
                  ) : null}
                  {list.map(([name, def]) => {
                    const url = sliceUrl(def);
                    return (
                      <button
                        key={name}
                        type="button"
                        onClick={() => setEditing(name)}
                        aria-pressed={name === editing}
                        className={cn(
                          "flex min-w-0 items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-muted hover:bg-surface-2 hover:text-fg",
                          name === editing && "bg-selected text-fg hover:bg-selected-2",
                        )}
                      >
                        <span className="grid size-7 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-small)] border border-line bg-bg">
                          {url ? (
                            <img
                              src={url}
                              alt=""
                              className="max-h-full max-w-full object-contain"
                            />
                          ) : null}
                        </span>
                        <span className="truncate font-mono text-xs">{name}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            <NineSlice
              key={editing}
              project={projectId}
              name={editing}
              file={
                editingFile?.file ??
                (typeof kit.$slices === "string" ? kit.$slices : "kit/slices.json")
              }
              own={!!editingFile}
              def={editingDef}
              image={sliceImage(editingDef)}
              url={sliceUrl(editingDef)}
              onClose={() => setEditing(null)}
            />
          </div>
        ) : tab === "slices" ? (
          <div className="grid gap-6">
            {grouped.map(([folder, list]) => (
              <section key={folder} className="grid gap-2">
                {grouped.length > 1 ? (
                  <h3 className="text-sm font-medium text-muted capitalize">{folder || "Other"}</h3>
                ) : null}
                <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
                  {list.map(([name, def]) => (
                    <SliceCard
                      key={name}
                      name={name}
                      def={def}
                      url={sliceUrl(def)}
                      onOpen={() => setEditing(name)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** A slice drawn stretched (so a bad slice shows), with its name; click to edit its insets. */
function SliceCard({
  name,
  def,
  url,
  double = false,
  onOpen,
}: {
  name: string;
  def: JsonObject;
  url: string | null;
  /** Opens on a double-click (a tile in the content browser), else on a click. */
  double?: boolean;
  onOpen: () => void;
}) {
  const insets = Array.isArray(def.insets) ? (def.insets as number[]) : [0, 0, 0, 0];
  const border = insets.map((i) => `${Math.max(4, i / 2)}px`).join(" ");
  return (
    <button
      type="button"
      {...dragRef(`slice:${name}`, name)}
      title={`${name} · ${double ? "double-click" : "click"} to edit`}
      {...(double ? { onDoubleClick: onOpen } : { onClick: onOpen })}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-3 text-left transition-colors hover:border-line-2 hover:bg-surface-2 focus-visible:outline-1 focus-visible:outline-accent"
    >
      <div className="checker grid h-24 place-items-center overflow-hidden rounded-[var(--radius-control)] px-2">
        {url ? (
          insets.some((i) => i > 0) ? (
            <div
              className="box-border h-16 w-full max-w-32"
              style={{
                borderStyle: "solid",
                borderWidth: border,
                borderImage: `url("${url}") ${insets.join(" ")} fill / ${border} stretch`,
              }}
            />
          ) : (
            <img src={url} alt="" className="max-h-20 max-w-full object-contain" />
          )
        ) : (
          <span className="text-xs text-faint">no image</span>
        )}
      </div>
      <span className="truncate font-mono text-xs text-fg">{name}</span>
    </button>
  );
}

/** Where the kit opens: a tab, and a slice to edit. */
export type KitStart = {
  tab?: "text" | "colours" | "fonts" | "slices" | undefined;
  slice?: string | undefined;
};

/** The kit's slices with the folder each is arranged in (`""`: not in one) and its picture. */
export function useKitSlices(): {
  name: string;
  def: JsonObject;
  folder: string;
  url: string | null;
}[] {
  const project = useProject();
  const projectId = useProjectId();
  const kit = useKit() as JsonObject | undefined;
  const files = (kit?.$sliceFiles ?? {}) as Record<string, SliceFile>;
  return Object.entries((kit?.slices ?? {}) as Record<string, JsonObject>)
    .filter(([k]) => !k.startsWith("$"))
    .map(([name, def]) => {
      const image =
        typeof def.image === "string" && project?.config.assets.images
          ? `${project.config.assets.images}/${def.image}`
          : null;
      return {
        name,
        def,
        folder: files[name]?.folder ?? "",
        url: image && projectId ? fileUrl(projectId, image) : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Kits › Slices in the content browser: the slice folders, then the slices of the open one as
 * stretched pictures; double-click edits one.
 */
export function SliceShelf({
  at,
  onGo,
  onOpen,
}: {
  /** The folder inside Slices (`[]`: Slices itself). */
  at: readonly string[];
  onGo: (at: string[]) => void;
  onOpen: (slice: string) => void;
}) {
  const slices = useKitSlices();
  const here = at.join("/");
  const folders = new Map<string, number>();
  for (const s of slices) {
    if (!s.folder || (here && !s.folder.startsWith(`${here}/`))) continue;
    const rest = here ? s.folder.slice(here.length + 1) : s.folder;
    const name = rest.split("/")[0];
    if (name) folders.set(name, (folders.get(name) ?? 0) + 1);
  }
  const items = slices.filter((s) => s.folder === here);
  if (folders.size === 0 && items.length === 0)
    return (
      <EmptyState compact art="screens" title="No slices yet">
        A slice is a picture that stretches without warping its corners: panels, buttons, frames.
      </EmptyState>
    );
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(var(--tile,132px),1fr))] gap-3">
      {[...folders].map(([name, count]) => (
        <FolderTile key={name} folder={{ name, count }} large onOpen={() => onGo([...at, name])} />
      ))}
      {items.map((s) => (
        <SliceCard
          key={s.name}
          name={s.name}
          def={s.def}
          url={s.url}
          double
          onOpen={() => onOpen(s.name)}
        />
      ))}
    </div>
  );
}
