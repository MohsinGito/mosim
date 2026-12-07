import {
  type BodyFile,
  type BodyOutfit,
  colorHex,
  drawList,
  hexColor,
  type OutfitIssue,
  outfitFromParts,
  outfitIssues,
  Rig,
} from "@mosim/runtime/rig";
import { type DragEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { useDock } from "@/dock/store";
import {
  Badge,
  Button,
  confirmDelete,
  EmptyState,
  IconButton,
  Input,
  Section,
  Select,
  Tooltip,
} from "@/kit";
import { Pencil, Plus, Sparkles, Trash2, Upload, X } from "@/kit/icons";
import { cn, plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { Usages } from "../../shared/Usages";
import { useBodyKey, usePieceThumb } from "../animate/thumbs";
import { forgetImages } from "../rig/assets";
import { RigStage } from "../rig/RigStage";
import { cachedThumb, thumb } from "../rig/thumbs";
import { type BodyKit, readParts, useBody } from "../rig/useBody";

type Bounds = { x: number; y: number; width: number; height: number };

/**
 * Outfits (doc 19, A7): sets of pictures, pieces, dangles and tints that dress the body, shown as
 * a wardrobe of picture tiles. Click a tile to wear it, shift-click to wear several (later ones
 * win); Edit opens one outfit's settings in a panel on the right. Parts drawn into
 * `parts/<outfit>/` (by hand or by the art agent) are registered here, and every outfit is checked
 * against the body and the moves.
 */
export function OutfitsTab({ id }: { id: string }) {
  const kit = useBody(id);
  const { body, built } = kit;
  const bodyKey = useBodyKey(body);
  const project = useProjectId();
  const setDraft = useDock((s) => s.setDraft);
  const toggleDock = useApp((s) => s.toggleDock);
  const [worn, setWorn] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [dropOn, setDropOn] = useState<string | null>(null);
  const rig = useMemo(() => (built ? new Rig(built.rig) : null), [built]);
  useEffect(() => {
    rig?.wear(worn);
  }, [rig, worn]);
  const moves = useMemo(
    () => (kit.anim?.moves ?? []).map((m) => ({ ...(m.data as object), name: m.name })),
    [kit.anim?.moves],
  );
  const issues = useMemo(() => {
    if (!body || !built || !kit.imagesReady) return [] as OutfitIssue[];
    return outfitIssues(body, built, kit.bitmaps, moves as never);
  }, [body, built, kit.bitmaps, kit.imagesReady, moves]);

  if (!body || !built || !rig) {
    return (
      <EmptyState art="figure" title="No body yet" compact>
        Outfits dress a body. Set one up in Scene first.
      </EmptyState>
    );
  }
  const outfits = body.outfits ?? [];
  const set = (next: BodyOutfit[]) => kit.commit({ ...body, outfits: next } as BodyFile);
  const patch = (i: number, o: BodyOutfit) => set(outfits.map((x, k) => (k === i ? o : x)));
  const drawn = [...kit.outfitParts.keys()];
  const unregistered = drawn.filter((f) => !outfits.some((o) => o.name === f));
  const bounds: Bounds = {
    x: -built.height * 0.6,
    y: -built.height * 0.05,
    width: built.height * 1.2,
    height: built.height * 1.15,
  };

  const edit = (outfit: string) => {
    setEditing(outfit);
    setWorn((w) => (w.includes(outfit) ? w : [outfit]));
  };

  const wear = (outfit: string, add: boolean) =>
    setWorn((w) => {
      if (add) return w.includes(outfit) ? w.filter((x) => x !== outfit) : [...w, outfit];
      return w.length === 1 && w[0] === outfit ? [] : [outfit];
    });

  const register = (outfit: string) => {
    const paths = kit.outfitParts.get(outfit) ?? [];
    const files = new Map(
      paths.flatMap((p) => {
        const b = kit.bitmaps.get(p);
        return b ? [[p, b] as const] : [];
      }),
    );
    if (!files.size) {
      toast.error(`parts/${outfit}/ has no loaded PNGs yet`);
      return;
    }
    const r = outfitFromParts(body, outfit, files, {}, kit.bitmaps);
    kit.commit(r.body);
    edit(outfit);
    toast.success(r.notes[0] ?? `Outfit ${outfit} registered`, {
      description: r.notes.slice(1).join(" · ") || undefined,
    });
  };

  const upload = async (outfit: string, files: File[]) => {
    if (!project) return;
    const pngs = files.filter((f) => /\.png$/i.test(f.name));
    if (!pngs.length) return;
    try {
      forgetImages(`/characters/${id}/parts/${outfit}/`);
      await rpc("anim.parts.add", { project, id, outfit, files: await readParts(pngs) });
      toast.success(`${plural(pngs.length, "part")} added to ${outfit}`, {
        description: "Register picks them up: same names redraw pieces, new names add pieces.",
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  /** Drag-and-drop of PNG files onto an outfit (a tile, or the open editor). */
  const dropTarget = (outfit: string) => ({
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes("Files")) {
        e.preventDefault();
        setDropOn(outfit);
      }
    },
    onDragLeave: () => setDropOn(null),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setDropOn(null);
      void upload(outfit, [...e.dataTransfer.files]);
    },
  });

  const askToDraw = (outfit?: string) => {
    setDraft(
      outfit
        ? `Draw a ${outfit.replace(/_/g, " ")} outfit for ${id} that fits the body and every move`
        : `Draw a new outfit for ${id} that fits the body and every move`,
    );
    toggleDock(true);
  };

  const remove = async (i: number, o: BodyOutfit) => {
    if (
      !(await confirmDelete({
        title: `Remove outfit ${o.name}?`,
        description: "Its pieces are removed too.",
        action: "Remove",
      }))
    )
      return;
    kit.commit({
      ...body,
      outfits: outfits.filter((_, k) => k !== i),
      pieces: body.pieces.filter((p) => p.outfit !== o.name),
    });
    setWorn((w) => w.filter((x) => x !== o.name));
    setEditing(null);
  };

  const addOutfit = () => {
    if (!/^[a-z]/.test(name) || outfits.some((o) => o.name === name)) return;
    set([...outfits, { name }]);
    setName("");
    setAdding(false);
    edit(name);
  };

  const dangles = body.dangles ?? [];
  const open = outfits.findIndex((o) => o.name === editing);
  const openOutfit = outfits[open];
  const last = worn[worn.length - 1];

  return (
    <div className="flex min-h-0 flex-1">
      <div className="grid w-[340px] shrink-0 content-start gap-4 overflow-auto border-r border-line p-4">
        <Section
          title={`Outfits · ${outfits.length}`}
          actions={
            <Button size="sm" variant="ghost" icon={Sparkles} onClick={() => askToDraw()}>
              Ask the agent to draw one
            </Button>
          }
        >
          <div className="grid grid-cols-2 gap-2.5">
            {outfits.map((o) => (
              <OutfitTile
                key={o.name}
                kit={kit}
                bodyKey={bodyKey}
                bounds={bounds}
                outfit={o.name}
                worn={worn.includes(o.name)}
                issues={issues.filter((x) => x.outfit === o.name).length}
                dropping={dropOn === o.name}
                onClick={(add) => wear(o.name, add)}
                onEdit={() => edit(o.name)}
                drop={dropTarget(o.name)}
              />
            ))}
            {unregistered.map((f) => (
              <div
                key={f}
                className="grid content-center justify-items-center gap-1.5 rounded-[var(--radius-card)] border border-dashed border-line p-2 text-center"
                {...dragRef(`file:.mosim/characters/${kit.id}/parts/${f}`, `${f} parts`)}
              >
                <span className="font-mono text-sm text-fg">{f}</span>
                <span className="text-2xs text-faint">
                  {plural(kit.outfitParts.get(f)?.length ?? 0, "part")} drawn
                </span>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!kit.imagesReady}
                  onClick={() => register(f)}
                >
                  Register
                </Button>
              </div>
            ))}
            {adding ? (
              <div className="grid content-center gap-1.5 rounded-[var(--radius-card)] border border-dashed border-line p-2">
                <Input
                  autoFocus
                  value={name}
                  placeholder="knight"
                  aria-label="New outfit name"
                  onChange={(e) =>
                    setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addOutfit();
                    if (e.key === "Escape") {
                      setAdding(false);
                      setName("");
                    }
                  }}
                  className="font-mono"
                />
                <Button
                  size="sm"
                  icon={Plus}
                  disabled={!/^[a-z]/.test(name) || outfits.some((o) => o.name === name)}
                  onClick={addOutfit}
                >
                  Add
                </Button>
              </div>
            ) : (
              <button
                type="button"
                className="grid min-h-36 place-items-center rounded-[var(--radius-card)] border border-dashed border-line p-2 text-center text-faint hover:bg-surface hover:text-fg"
                onClick={() => setAdding(true)}
              >
                <span className="grid justify-items-center gap-1">
                  <Plus className="size-5" />
                  <span className="text-sm">New outfit</span>
                </span>
              </button>
            )}
          </div>
          <p className="mt-2 text-2xs text-faint">
            {outfits.length
              ? "Click to wear. Shift-click to wear several together."
              : "Only the base so far. Add an outfit to swap pieces (armor, a hat), or ask the agent to draw one."}
          </p>
        </Section>
        <Section title="Used by">
          <Usages refName={`character:${id}`} empty="No actor uses it yet." />
        </Section>
      </div>
      <div className="relative min-h-0 flex-1">
        <RigStage
          rig={rig}
          resolve={kit.resolve}
          pageSource={kit.pageSource}
          fitKey={id}
          bounds={bounds}
          tick={(dt) => {
            rig.pose();
            rig.update(dt, "step");
          }}
        />
        {last && !editing ? (
          <Button
            className="absolute top-2 right-2"
            size="sm"
            icon={Pencil}
            onClick={() => edit(last)}
          >
            Edit {last}
          </Button>
        ) : null}
        {outfits.length ? (
          <p className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-surface-2 px-3 py-1 text-xs text-muted">
            {worn.length ? `Wearing ${worn.join(" + ")}` : "Base look"}
          </p>
        ) : null}
      </div>
      {openOutfit ? (
        <OutfitPanel
          key={openOutfit.name}
          kit={kit}
          bodyKey={bodyKey}
          bounds={bounds}
          outfit={openOutfit}
          body={body}
          issues={issues.filter((x) => x.outfit === openOutfit.name)}
          partPaths={[...kit.partPaths, ...(kit.outfitParts.get(openOutfit.name) ?? [])]}
          drawn={kit.outfitParts.has(openOutfit.name)}
          dangles={dangles.map((d) => d.name)}
          dropping={dropOn === openOutfit.name}
          drop={dropTarget(openOutfit.name)}
          onClose={() => setEditing(null)}
          onRemove={() => void remove(open, openOutfit)}
          onChange={(next) => patch(open, next)}
          onRegister={() => register(openOutfit.name)}
          onPieces={(next) => kit.commit({ ...body, pieces: next })}
          onAsk={() => askToDraw(openOutfit.name)}
        />
      ) : null}
    </div>
  );
}

/** One outfit in the wardrobe: the body wearing it, its name and anything to fix. */
function OutfitTile({
  kit,
  bodyKey,
  bounds,
  outfit,
  worn,
  issues,
  dropping,
  onClick,
  onEdit,
  drop,
}: {
  kit: BodyKit;
  bodyKey: string;
  bounds: Bounds;
  outfit: string;
  worn: boolean;
  issues: number;
  dropping: boolean;
  onClick: (add: boolean) => void;
  onEdit: () => void;
  drop: Drop;
}) {
  const src = useOutfitThumb(kit, bodyKey, outfit, bounds);
  return (
    <div
      className={cn(
        "group relative grid gap-1.5 rounded-[var(--radius-card)] p-2",
        worn ? "bg-selected ring-1 ring-accent" : "bg-surface hover:bg-surface-2",
        dropping && "ring-1 ring-accent",
      )}
      {...drop}
    >
      <button
        type="button"
        aria-pressed={worn}
        aria-label={`Wear ${outfit}`}
        className="grid aspect-[330/352] place-items-center overflow-hidden rounded-[var(--radius-control)] bg-surface-2"
        onClick={(e) => onClick(e.shiftKey || e.metaKey || e.ctrlKey)}
        onDoubleClick={onEdit}
        {...dragRef(`outfit:${kit.id}/${outfit}`, outfit)}
      >
        {src ? (
          <img src={src} alt="" className="size-full object-contain" draggable={false} />
        ) : null}
      </button>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-sm text-fg">{outfit}</span>
        {issues ? (
          <Badge tone="warn">{issues} to fix</Badge>
        ) : worn ? (
          <span className="text-2xs text-accent">wearing</span>
        ) : null}
      </div>
      <IconButton
        icon={Pencil}
        size="sm"
        label={`Edit ${outfit}`}
        className="absolute top-3 right-3 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        onClick={onEdit}
      />
    </div>
  );
}

/** A still of the body wearing one outfit, redrawn when the body or its pictures change. */
function useOutfitThumb(kit: BodyKit, bodyKey: string, outfit: string, bounds: Bounds) {
  const { built, resolve, pageSource } = kit;
  const key =
    built && kit.imagesReady ? `outfit/${kit.id}/${bodyKey}/${outfit}/${kit.version}` : null;
  const [url, setUrl] = useState<string | null>(() => (key ? cachedThumb(key) : null));
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key covers the body, outfit and pictures
  useEffect(() => {
    if (!key || !built) return;
    let live = true;
    thumb(key, {
      list: () => {
        const rig = new Rig(built.rig);
        rig.wear([outfit]);
        rig.pose();
        rig.update(0, "off");
        return drawList(rig, resolve);
      },
      page: async (p) => pageSource(p),
      bounds,
    }).then((u) => {
      if (live && u) setUrl(u);
    });
    return () => {
      live = false;
    };
  }, [key]);
  return url;
}

type Drop = {
  onDragOver: (e: DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: DragEvent) => void;
};

/**
 * One outfit's settings, on the right: who it is and whether it fits, then numbered steps
 * (pictures, added pieces, colours, moving bits). Steps with nothing to set say how to get some.
 */
function OutfitPanel({
  kit,
  bodyKey,
  bounds,
  outfit,
  body,
  issues,
  partPaths,
  drawn,
  dangles,
  dropping,
  drop,
  onClose,
  onRemove,
  onChange,
  onRegister,
  onPieces,
  onAsk,
}: {
  kit: BodyKit;
  bodyKey: string;
  bounds: Bounds;
  outfit: BodyOutfit;
  body: BodyFile;
  issues: OutfitIssue[];
  partPaths: string[];
  drawn: boolean;
  dangles: string[];
  dropping: boolean;
  drop: Drop;
  onClose: () => void;
  onRemove: () => void;
  onChange: (o: BodyOutfit) => void;
  onRegister: () => void;
  onPieces: (pieces: BodyFile["pieces"]) => void;
  onAsk: () => void;
}) {
  const src = useOutfitThumb(kit, bodyKey, outfit.name, bounds);
  const without = <K extends keyof BodyOutfit>(o: BodyOutfit, key: K): BodyOutfit => {
    const { [key]: _drop, ...rest } = o;
    return rest as BodyOutfit;
  };
  const setMap = (key: "looks" | "masks" | "tints", map: Record<string, string>) =>
    onChange(Object.keys(map).length ? { ...outfit, [key]: map } : without(outfit, key));
  const own = body.pieces.filter((p) => p.outfit === outfit.name);
  const base = body.pieces.filter((p) => !p.outfit);
  const masked = base.filter((p) => p.tint || outfit.masks?.[p.name]);
  const swaps = base.flatMap((p) => {
    const options = [
      ...new Set([
        p.image,
        ...Object.values(p.looks ?? {}),
        ...partPaths.filter((x) => x.includes(`/${p.name}`) && !x.includes("--tint")),
      ]),
    ];
    return options.length > 1 ? [{ piece: p, options }] : [];
  });
  let n = 0;
  return (
    <aside
      className={cn(
        "flex w-[360px] shrink-0 flex-col border-l border-line bg-bg-2",
        dropping && "ring-1 ring-accent ring-inset",
      )}
      {...drop}
    >
      <header className="flex items-center gap-3 border-b border-line p-3">
        <div className="size-14 shrink-0 overflow-hidden rounded-[var(--radius-control)] bg-surface-2">
          {src ? <img src={src} alt="" className="size-full object-contain" /> : null}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-mono text-md font-semibold text-fg">{outfit.name}</h3>
          {issues.length ? (
            <p className="text-xs text-warn">{plural(issues.length, "thing")} to fix</p>
          ) : kit.imagesReady ? (
            <p className="text-xs text-ok">Fits the body and every move</p>
          ) : null}
        </div>
        <Button size="sm" variant="outline" icon={X} onClick={onClose}>
          Close
        </Button>
      </header>

      <div className="grid min-h-0 flex-1 content-start gap-3 overflow-auto p-3">
        {issues.length ? (
          <ul className="grid gap-1 rounded-[var(--radius-card)] bg-[color-mix(in_srgb,var(--warn)_10%,transparent)] p-3">
            {issues.slice(0, 6).map((x) => (
              <li key={`${x.code}-${x.target}`} className="text-xs text-warn">
                {x.message}
              </li>
            ))}
          </ul>
        ) : null}

        {drawn ? (
          <div className="flex items-center gap-3 rounded-[var(--radius-card)] bg-selected p-3">
            <Sparkles className="size-4 shrink-0 text-accent" />
            <p className="min-w-0 flex-1 text-xs text-fg">
              New drawings are waiting for this outfit.
            </p>
            <Button size="sm" variant="primary" onClick={onRegister}>
              Use them
            </Button>
          </div>
        ) : null}

        <Step n={++n} title="Pictures" hint="Pick how each body part looks in this outfit.">
          {swaps.length ? (
            <div className="grid gap-2">
              {swaps.map(({ piece, options }) => {
                const chosen = outfit.looks?.[piece.name] ?? piece.image;
                return (
                  <div key={piece.name} className="grid gap-1">
                    <span className="text-2xs text-muted">{words(piece.name)}</span>
                    <div className="flex flex-wrap gap-1.5">
                      {options.map((o) => (
                        <PictureChoice
                          key={o}
                          kit={kit}
                          path={o}
                          on={o === chosen}
                          label={o === piece.image ? "Base" : o.replace(/^parts\//, "")}
                          onPick={() => {
                            const looks = { ...(outfit.looks ?? {}) };
                            if (o === piece.image) delete looks[piece.name];
                            else looks[piece.name] = o;
                            setMap("looks", looks);
                          }}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-faint">
              No other pictures yet. Drop PNGs on this panel, or ask the agent to draw them.
            </p>
          )}
        </Step>

        {own.length ? (
          <Step n={++n} title="Added pieces" hint="New things this outfit adds, like a hat.">
            <div className="grid gap-1.5">
              {own.map((p) => (
                <div key={p.name} className="flex items-center gap-2">
                  <PictureChoice kit={kit} path={p.image} label={p.name} />
                  <span className="min-w-0 flex-1 truncate text-xs text-fg">{words(p.name)}</span>
                  <Select
                    size="sm"
                    label={`${p.name} joint`}
                    value={p.joint}
                    onChange={(joint) =>
                      onPieces(body.pieces.map((x) => (x.name === p.name ? { ...x, joint } : x)))
                    }
                    options={body.joints.map((j) => ({ value: j.name, label: `on ${j.name}` }))}
                  />
                  <IconButton
                    icon={Trash2}
                    size="sm"
                    label={`Remove ${p.name}`}
                    onClick={async () => {
                      if (!(await confirmDelete({ title: `Remove ${p.name}?`, action: "Remove" })))
                        return;
                      onPieces(body.pieces.filter((x) => x.name !== p.name));
                    }}
                  />
                </div>
              ))}
            </div>
          </Step>
        ) : null}

        <Step n={++n} title="Colours" hint="Recolour parts without new drawings.">
          {masked.length ? (
            <div className="grid grid-cols-2 gap-1.5">
              {[{ name: "*" }, ...masked].map((p) => {
                const hex = outfit.tints?.[p.name];
                const rgba = hex ? hexColor(hex) : null;
                return (
                  <div
                    key={p.name}
                    className="flex items-center gap-2 rounded-[var(--radius-control)] bg-surface p-1.5"
                  >
                    <Input
                      type="color"
                      aria-label={`Colour for ${p.name}`}
                      value={rgba ? colorHex([rgba[0], rgba[1], rgba[2], 1]) : "#ffffff"}
                      className="h-7 w-7 shrink-0 rounded-full p-0.5"
                      onChange={(e) =>
                        setMap("tints", { ...outfit.tints, [p.name]: e.target.value })
                      }
                    />
                    <span className="min-w-0 flex-1 truncate text-xs text-fg">
                      {p.name === "*" ? "Everything" : words(p.name)}
                    </span>
                    {hex ? (
                      <IconButton
                        icon={X}
                        size="sm"
                        label={`Clear colour for ${p.name}`}
                        onClick={() => {
                          const tints = { ...outfit.tints };
                          delete tints[p.name];
                          setMap("tints", tints);
                        }}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-faint">
              No parts can be recoloured yet. A part needs a colour mask (piece--tint.png) first.
            </p>
          )}
        </Step>

        {dangles.length ? (
          <Step
            n={++n}
            title="Moving bits"
            hint="Hair, capes and tails that only show in this outfit."
          >
            <div className="flex flex-wrap gap-1.5">
              {dangles.map((d) => {
                const on = Boolean(outfit.dangles?.includes(d));
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    className={cn(
                      "rounded-full px-3 py-1 text-xs",
                      on
                        ? "bg-selected text-fg ring-1 ring-accent"
                        : "bg-surface text-muted hover:text-fg",
                    )}
                    onClick={() => {
                      const list = on
                        ? (outfit.dangles ?? []).filter((x) => x !== d)
                        : [...(outfit.dangles ?? []), d];
                      onChange(
                        list.length ? { ...outfit, dangles: list } : without(outfit, "dangles"),
                      );
                    }}
                  >
                    {words(d)}
                  </button>
                );
              })}
            </div>
          </Step>
        ) : null}
      </div>

      <footer className="grid gap-2 border-t border-line p-3">
        <Button icon={Sparkles} onClick={onAsk}>
          Ask the agent to change it
        </Button>
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 text-2xs text-faint">
            <Upload className="size-3" /> Drop PNGs here to add parts
          </span>
          <Button size="sm" variant="ghost" icon={Trash2} onClick={onRemove}>
            Remove outfit
          </Button>
        </div>
      </footer>
    </aside>
  );
}

/** A numbered step card. */
function Step({
  n,
  title,
  hint,
  children,
}: {
  n: number;
  title: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-2.5 rounded-[var(--radius-card)] bg-surface p-3">
      <div className="flex items-start gap-2.5">
        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-selected text-2xs font-semibold text-accent">
          {n}
        </span>
        <div className="grid">
          <h4 className="text-sm font-semibold text-fg">{title}</h4>
          <p className="text-2xs text-faint">{hint}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

/** A picture to pick (or just show, without `onPick`). */
function PictureChoice({
  kit,
  path,
  label,
  on,
  onPick,
}: {
  kit: BodyKit;
  path: string;
  label: string;
  on?: boolean;
  onPick?: () => void;
}) {
  const src = usePieceThumb(kit, path);
  const art = src ? <img src={src} alt="" className="size-full object-contain" /> : null;
  const box = "grid size-12 place-items-center overflow-hidden rounded-[var(--radius-control)] p-1";
  if (!onPick) return <span className={cn(box, "size-9 bg-surface-2")}>{art}</span>;
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={on}
        className={cn(
          box,
          on ? "bg-selected ring-1 ring-accent" : "bg-surface-2 hover:bg-surface-3",
        )}
        onClick={onPick}
      >
        {art}
      </button>
    </Tooltip>
  );
}

/** A part name as words ("left_arm" → "left arm"). */
function words(name: string): string {
  return name.replace(/[_-]+/g, " ");
}
