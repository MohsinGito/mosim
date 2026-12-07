import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useProjectId, useThumbs } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { FormatSize } from "@/generated/FormatSize";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicOp } from "@/generated/PicOp";
import type { PictureFormat } from "@/generated/PictureFormat";
import {
  Button,
  Dialog,
  EmptyState,
  IconButton,
  Input,
  Menu,
  type MenuItem,
  NumberField,
  PanelHead,
  Popover,
  SearchInput,
} from "@/kit";
import { AlertTriangle, CheckIcon, GlobeIcon, PlusIcon, TrashIcon } from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import {
  allVersions,
  axes,
  fileProblems,
  kb,
  layout,
  outside,
  sizesOf,
  type View,
  versionCount,
  versionName,
} from "./design";
import type { PictureEngine } from "./engine/engine";

/*
 * Design mode's own panels (plan `studio-content`, Phase 3): the design's sizes (artboards), the
 * row under the canvas that picks the size, version and language shown, the game render picker
 * and exporting every size of every version with the format's checks.
 */

type Apply = (ops: PicOp[], label?: string) => void;

/** Every picture format, as the engine lists them. */
export function useFormats(): PictureFormat[] {
  const q = useRpc("picture.formats", {}, { staleTime: Number.POSITIVE_INFINITY });
  return q.data ?? [];
}

export function useFormat(id: string | undefined): PictureFormat | null {
  const all = useFormats();
  return id ? (all.find((f) => f.id === id) ?? null) : null;
}

/** The format's rules for a size of the design (matched by id, else by exact size). */
export function ruleOf(
  format: PictureFormat | null,
  id: string | null,
  w: number,
  h: number,
): FormatSize | null {
  if (!format) return null;
  const main = format.sizes[0];
  if (id === null && main && main.width === w && main.height === h) return main;
  return (
    format.sizes.find((s) => s.id === id && s.width === w && s.height === h) ??
    format.sizes.find((s) => s.width === w && s.height === h) ??
    null
  );
}

const sizeLabel = (w: number, h: number) => (w === h ? `${w}²` : `${w}×${h}`);

/** The main canvas's name: its format size, else its pixels. */
export function mainName(doc: PicDoc, format: PictureFormat | null): string {
  return ruleOf(format, null, doc.width, doc.height)?.name ?? sizeLabel(doc.width, doc.height);
}

/** The design's sizes: pick one to see and change it, add the format's others or your own. */
export function SizesPanel({
  doc,
  view,
  setView,
  apply,
  format,
  editable,
}: {
  doc: PicDoc;
  view: View;
  setView: (v: View) => void;
  apply: Apply;
  format: PictureFormat | null;
  editable: boolean;
}) {
  const [custom, setCustom] = useState<{ w: number; h: number; name: string } | null>(null);
  const sizes = sizesOf(doc, mainName(doc, format));
  const have = new Set(sizes.map((s) => `${s.width}x${s.height}`));
  const missing = (format?.sizes ?? []).filter((s) => !have.has(`${s.width}x${s.height}`));
  const freeId = (base: string) => {
    const ids = new Set(doc.boards.map((b) => b.id));
    let id = base.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 40) || "size";
    let n = 2;
    while (ids.has(id)) id = `${base}-${n++}`;
    return id;
  };
  const add = (id: string, name: string, width: number, height: number) => {
    apply(
      [{ op: "addBoard", board: { id: freeId(id), name, width, height, patches: {} } }],
      `Add size ${name}`,
    );
  };
  const items: (MenuItem | "separator")[] = [
    ...missing.map((s) => ({
      label: `${s.name} · ${sizeLabel(s.width, s.height)}`,
      onSelect: () => add(s.id, s.name, s.width, s.height),
    })),
    ...(missing.length ? ["separator" as const] : []),
    {
      label: "Your own size…",
      onSelect: () => setCustom({ w: doc.width, h: doc.height, name: "Custom" }),
    },
  ];
  return (
    <div className="flex min-h-0 flex-col">
      <PanelHead
        title="Sizes"
        actions={
          editable ? (
            <Menu
              trigger={<IconButton icon={PlusIcon} label="Add a size" size="sm" />}
              items={items}
            />
          ) : null
        }
      />
      <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {sizes.map((s) => {
          const shown = layout(doc, { ...view, board: s.id });
          const past = outside(shown);
          const rule = ruleOf(format, s.id, s.width, s.height);
          const patches = s.id
            ? Object.keys(doc.boards.find((b) => b.id === s.id)?.patches ?? {}).length
            : 0;
          return (
            <div
              key={s.id ?? "main"}
              className={cn(
                "group flex items-center gap-2 rounded-[var(--radius-small)] px-1.5 py-1 text-xs",
                view.board === s.id ? "bg-selected text-fg" : "text-muted hover:bg-surface-3",
              )}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                onClick={() => setView({ ...view, board: s.id })}
              >
                <Shape w={s.width} h={s.height} />
                <span className="grid min-w-0">
                  <span className="truncate text-fg">{s.name}</span>
                  <span className="truncate text-2xs text-faint">
                    {sizeLabel(s.width, s.height)}
                    {rule ? ` · ${rule.group}` : ""}
                    {patches ? ` · ${patches} set here` : ""}
                  </span>
                </span>
              </button>
              {past.length ? (
                <span title={`Past the edge: ${past.join(", ")}`}>
                  <AlertTriangle aria-label="Words past the edge" className="size-3.5 text-warn" />
                </span>
              ) : null}
              {s.id && editable ? (
                <IconButton
                  icon={TrashIcon}
                  label={`Delete ${s.name}`}
                  size="sm"
                  className="opacity-0 group-hover:opacity-100"
                  onClick={() => {
                    if (view.board === s.id) setView({ ...view, board: null });
                    apply([{ op: "removeBoard", board: s.id as string }]);
                  }}
                />
              ) : null}
            </div>
          );
        })}
      </div>
      <Dialog
        open={custom !== null}
        onOpenChange={(o) => !o && setCustom(null)}
        title="Add a size"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCustom(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!custom?.name.trim()}
              onClick={() => {
                if (!custom) return;
                add(custom.name.toLowerCase(), custom.name.trim(), custom.w, custom.h);
                setCustom(null);
              }}
            >
              Add
            </Button>
          </>
        }
      >
        {custom ? (
          <div className="grid gap-3">
            <Input
              aria-label="Name"
              value={custom.name}
              onChange={(e) => setCustom({ ...custom, name: e.target.value })}
            />
            <div className="grid grid-cols-2 gap-2">
              <NumberField
                label="W"
                suffix="px"
                min={1}
                max={16384}
                value={custom.w}
                onCommit={(w) => setCustom({ ...custom, w: Math.round(w) })}
              />
              <NumberField
                label="H"
                suffix="px"
                min={1}
                max={16384}
                value={custom.h}
                onCommit={(h) => setCustom({ ...custom, h: Math.round(h) })}
              />
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}

/** A size's shape, small. */
function Shape({ w, h }: { w: number; h: number }) {
  const k = 18 / Math.max(w, h);
  return (
    <span className="grid size-5 shrink-0 place-items-center">
      <span
        className="rounded-[2px] border border-line-2 bg-surface-3"
        style={{ width: Math.max(3, w * k), height: Math.max(3, h * k) }}
      />
    </span>
  );
}

/** The row under the canvas: the size shown, the version, the language. */
export function DesignBar({
  doc,
  view,
  setView,
  apply,
  format,
  editable,
}: {
  doc: PicDoc;
  view: View;
  setView: (v: View) => void;
  apply: Apply;
  format: PictureFormat | null;
  editable: boolean;
}) {
  const sizes = sizesOf(doc, mainName(doc, format));
  const versions = allVersions(doc);
  const total = versionCount(doc);
  const at = Math.max(
    0,
    versions.findIndex(
      (v) =>
        (v.lang ?? null) === (view.lang && view.lang !== doc.langs[0] ? view.lang : null) &&
        axes(doc).every(
          ({ layer }) => (v.picks[layer.id] ?? null) === (view.picks[layer.id] ?? null),
        ),
    ),
  );
  const step = (by: number) => {
    const v = versions[(at + by + versions.length) % versions.length];
    if (v) setView({ ...view, picks: v.picks, lang: v.lang });
  };
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-t border-line px-2 [&>*]:shrink-0">
      {sizes.map((s) => (
        <button
          key={s.id ?? "main"}
          type="button"
          title={`${s.name} · ${s.width}×${s.height}`}
          onClick={() => setView({ ...view, board: s.id })}
          className={cn(
            "h-6 rounded-[var(--radius-control)] px-2 text-xs",
            view.board === s.id ? "bg-selected text-fg" : "text-muted hover:bg-surface-3",
          )}
        >
          {s.name}
        </button>
      ))}
      <span className="flex-1" />
      {total > 1 ? (
        <span className="flex items-center gap-0.5 text-xs text-muted">
          <Button size="sm" variant="ghost" onClick={() => step(-1)} aria-label="Previous version">
            ‹
          </Button>
          <span className="tabular-nums">
            Version {at + 1} of {total}
          </span>
          <Button size="sm" variant="ghost" onClick={() => step(1)} aria-label="Next version">
            ›
          </Button>
        </span>
      ) : null}
      <Languages doc={doc} view={view} setView={setView} apply={apply} editable={editable} />
    </div>
  );
}

/** The design's languages: pick the one shown, add or remove one. */
function Languages({
  doc,
  view,
  setView,
  apply,
  editable,
}: {
  doc: PicDoc;
  view: View;
  setView: (v: View) => void;
  apply: Apply;
  editable: boolean;
}) {
  const [code, setCode] = useState("");
  const langs = doc.langs;
  const shown = view.lang ?? langs[0] ?? null;
  const valid = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(code) && !langs.includes(code);
  const addLang = () => {
    if (!valid) return;
    const next = langs.length ? [...langs, code] : ["en", ...(code === "en" ? [] : [code])];
    apply([{ op: "settings", langs: next }], `Add ${code}`);
    setView({ ...view, lang: code === next[0] ? null : code });
    setCode("");
  };
  return (
    <Popover
      align="end"
      trigger={
        <Button size="sm" variant="ghost" icon={GlobeIcon}>
          {shown ? shown.toUpperCase() : "Languages"}
        </Button>
      }
      className="w-56 p-2"
    >
      <div className="grid gap-1">
        {langs.map((l, i) => (
          <div
            key={l}
            className={cn(
              "group flex h-7 items-center gap-1 rounded-[var(--radius-small)] px-1.5 text-xs",
              l === shown ? "bg-selected text-fg" : "text-muted hover:bg-surface-3",
            )}
          >
            <button
              type="button"
              className="flex-1 text-left"
              onClick={() => setView({ ...view, lang: i === 0 ? null : l })}
            >
              {l.toUpperCase()}
              {i === 0 ? <span className="ml-1 text-2xs text-faint">main</span> : null}
            </button>
            {i > 0 && editable ? (
              <IconButton
                icon={TrashIcon}
                label={`Remove ${l}`}
                size="sm"
                className="opacity-0 group-hover:opacity-100"
                onClick={() => {
                  apply([{ op: "settings", langs: langs.filter((x) => x !== l) }], `Remove ${l}`);
                  if (view.lang === l) setView({ ...view, lang: null });
                }}
              />
            ) : null}
          </div>
        ))}
        {editable ? (
          <div className="flex items-center gap-1 pt-1">
            <Input
              aria-label="Language code"
              placeholder={langs.length ? "es, ja, pt-BR…" : "Add one: es, ja…"}
              className="h-6 flex-1 text-xs"
              value={code}
              onChange={(e) => setCode(e.target.value.trim())}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") addLang();
              }}
            />
            <IconButton
              icon={PlusIcon}
              label="Add language"
              size="sm"
              disabled={!valid}
              onClick={addLang}
            />
          </div>
        ) : null}
        <p className="pt-1 text-2xs text-faint">
          Words typed while a language is shown are that language's; the others keep theirs.
        </p>
      </div>
    </Popover>
  );
}

/** The game's renders (UI gallery): actors, scenes and screens. Picks one as a layer. */
export function GamePicker({
  open,
  onOpenChange,
  onPick,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onPick: (shot: string, name: string, w: number, h: number) => void;
}) {
  const project = useProjectId();
  const thumbs = useThumbs();
  const [q, setQ] = useState("");
  useEffect(() => {
    if (open) setQ("");
  }, [open]);
  const shots = useMemo(() => {
    const keys = Object.keys(thumbs?.shots ?? {});
    const rank = (k: string) => (k.startsWith("actor~") ? 0 : k.startsWith("scene~") ? 1 : 2);
    return keys
      .filter((k) => k.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }, [thumbs, q]);
  const urlOf = (k: string) => {
    if (!project || !thumbs) return "";
    const url = fileUrl(project, `${thumbs.dir}/${k}.png`);
    return `${url}${url.includes("?") ? "&" : "?"}t=${thumbs.shots[k]}`;
  };
  const nameOf = (k: string) => {
    const [id = k] = k.split("@");
    return id.replace(/^(actor|scene)~/, "");
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add from the game"
      description="The game's own renders. They stay live: when the game changes, so does the layer."
      className="max-w-3xl"
    >
      {shots.length === 0 && !q ? (
        <EmptyState art="brush" title="No game renders yet">
          Open UI and let it render the game's screens, actors and scenes first.
        </EmptyState>
      ) : (
        <div className="grid gap-3">
          <SearchInput value={q} onChange={setQ} placeholder="Find an actor, scene or screen" />
          <div className="grid max-h-[60vh] grid-cols-4 gap-2 overflow-auto" data-scroll>
            {shots.map((k) => (
              <button
                key={k}
                type="button"
                title={k}
                className="grid gap-1 rounded-[var(--radius-control)] border border-line p-1.5 text-left hover:border-line-2 hover:bg-surface-3"
                onClick={() => {
                  const img = new Image();
                  img.onload = () => {
                    onPick(k, nameOf(k), img.naturalWidth || 1, img.naturalHeight || 1);
                    onOpenChange(false);
                  };
                  img.onerror = () => toast.error("That render couldn't be loaded");
                  img.src = urlOf(k);
                }}
              >
                <span className="grid aspect-square place-items-center overflow-hidden rounded-[var(--radius-small)] bg-bg-2">
                  <img
                    src={urlOf(k)}
                    alt=""
                    loading="lazy"
                    className="max-h-full max-w-full object-contain"
                    draggable={false}
                  />
                </span>
                <span className="truncate text-2xs text-muted">{nameOf(k)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </Dialog>
  );
}

const TYPES: Record<string, { mime: string; ext: string }> = {
  png: { mime: "image/png", ext: "png" },
  jpg: { mime: "image/jpeg", ext: "jpg" },
  webp: { mime: "image/webp", ext: "webp" },
};

interface Made {
  name: string;
  size: string;
  bytes: number;
  problems: string[];
}

/**
 * Exports every size of every version of the design: one file each, in the first file type the
 * size takes, checked against its rules (exact size, file type, file size).
 */
/**
 * Draws every size in `sizes` (default all) of every version of the design: one file each, in
 * the first file type the size takes, checked against its rules (exact size, file type, size).
 */
export async function designFiles(
  engine: PictureEngine,
  doc: PicDoc,
  format: PictureFormat | null,
  stem: string,
  sizes = sizesOf(doc, mainName(doc, format)),
  onEach?: (done: number) => void,
): Promise<{ files: { name: string; blob: Blob }[]; made: Made[] }> {
  const versions = allVersions(doc);
  const files: { name: string; blob: Blob }[] = [];
  const out: Made[] = [];
  for (const s of sizes) {
    const rule = ruleOf(format, s.id, s.width, s.height);
    const type = TYPES[rule?.types.find((t) => TYPES[t]) ?? "png"] ?? TYPES.png;
    if (!type) continue;
    const opaque = rule?.opaque || type.mime === "image/jpeg";
    for (const v of versions) {
      const shown = layout(doc, { ...v, board: s.id });
      const { blob } = await engine.ask<"export">({
        t: "exportDoc",
        doc: shown,
        scale: 1,
        type: type.mime,
        ...(type.mime === "image/png" ? {} : { quality: 0.92 }),
        ...(opaque && !doc.background ? { background: "#ffffff" } : {}),
      });
      const vn = versionName(doc, v);
      const file = `${stem}-${s.id ?? "main"}${vn ? `-${vn}` : ""}.${type.ext}`;
      files.push({ name: file, blob });
      out.push({
        name: file,
        size: s.name,
        bytes: blob.size,
        problems: rule
          ? fileProblems(rule, {
              width: shown.width,
              height: shown.height,
              type: type.ext,
              bytes: blob.size,
            })
          : [],
      });
      onEach?.(out.length);
    }
  }
  return { files, made: out };
}

export function DesignExport({
  doc,
  name,
  open,
  onOpenChange,
  engine,
  exportFiles,
  format,
}: {
  doc: PicDoc;
  name: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  engine: PictureEngine;
  exportFiles: (files: { name: string; blob: Blob }[]) => Promise<string[]>;
  format: PictureFormat | null;
}) {
  const sizes = sizesOf(doc, mainName(doc, format));
  const versions = allVersions(doc);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<{ done: number; of: number } | null>(null);
  const [made, setMade] = useState<Made[] | null>(null);
  const key = (id: string | null) => id ?? "main";
  // biome-ignore lint/correctness/useExhaustiveDependencies: start over each time it opens
  useEffect(() => {
    if (!open) return;
    setPicked(new Set(sizes.map((s) => key(s.id))));
    setMade(null);
  }, [open]);
  const chosen = sizes.filter((s) => picked.has(key(s.id)));
  const count = chosen.length * versions.length;
  const stem = name.replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^[-.]+/, "") || "design";
  const run = async () => {
    setBusy({ done: 0, of: count });
    try {
      const { files, made: out } = await designFiles(engine, doc, format, stem, chosen, (n) =>
        setBusy({ done: n, of: count }),
      );
      const written = await exportFiles(files);
      setMade(out);
      toast.success(`Exported ${written.length} file${written.length === 1 ? "" : "s"}`, {
        description: "In Studio, under Exports.",
      });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const failing = made?.filter((m) => m.problems.length) ?? [];
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Export every size"
      description={
        versions.length > 1
          ? `${versions.length} versions × the sizes you pick. Files go to Studio, in Exports.`
          : "Files go to Studio, in Exports."
      }
      footer={
        made ? (
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={Boolean(busy)}
              disabled={!count}
              onClick={() => void run()}
            >
              {busy ? `${busy.done} of ${busy.of}` : `Export ${count}`}
            </Button>
          </>
        )
      }
    >
      {made ? (
        <div className="grid gap-2">
          <p
            className={cn(
              "flex items-center gap-1.5 text-sm",
              failing.length ? "text-warn" : "text-fg",
            )}
          >
            {failing.length ? (
              <AlertTriangle aria-hidden className="size-4" />
            ) : (
              <CheckIcon aria-hidden className="size-4 text-ok" />
            )}
            {failing.length
              ? `${failing.length} of ${made.length} files don't fit their size's rules`
              : `All ${made.length} files fit their size's rules`}
          </p>
          <div className="grid max-h-72 gap-0.5 overflow-auto text-xs" data-scroll>
            {made.map((m) => (
              <div key={m.name} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 py-0.5">
                <span className="truncate font-mono text-2xs text-muted" title={m.name}>
                  {m.name}
                </span>
                <span className="text-right text-2xs text-faint tabular-nums">{kb(m.bytes)}</span>
                {m.problems.map((p) => (
                  <span key={p} className="col-span-2 text-2xs text-warn">
                    {m.size} {p}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="grid max-h-80 gap-0.5 overflow-auto" data-scroll>
          {sizes.map((s) => {
            const rule = ruleOf(format, s.id, s.width, s.height);
            const on = picked.has(key(s.id));
            return (
              <button
                key={key(s.id)}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  const next = new Set(picked);
                  if (on) next.delete(key(s.id));
                  else next.add(key(s.id));
                  setPicked(next);
                }}
                className={cn(
                  "flex items-center gap-2 rounded-[var(--radius-small)] px-2 py-1.5 text-left text-xs",
                  on ? "bg-selected text-fg" : "text-muted hover:bg-surface-3",
                )}
              >
                <span
                  className={cn(
                    "grid size-4 shrink-0 place-items-center rounded-[3px] border",
                    on ? "border-accent bg-accent text-white" : "border-line-2",
                  )}
                >
                  {on ? <CheckIcon aria-hidden className="size-3" /> : null}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {s.name}{" "}
                  <span className="text-faint">
                    · {s.width}×{s.height}
                  </span>
                </span>
                <span className="truncate text-2xs text-faint">
                  {rule
                    ? [
                        rule.group,
                        rule.types.join("/"),
                        rule.maxBytes !== null ? `max ${kb(rule.maxBytes)}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "your own size"}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </Dialog>
  );
}
