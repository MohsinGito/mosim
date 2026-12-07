import { useState } from "react";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicLayer } from "@/generated/PicLayer";
import type { PicOp } from "@/generated/PicOp";
import { IconButton, Input, Menu, type MenuItem, PanelHead, TreeRow } from "@/kit";
import type { IconType } from "@/kit/icons";
import {
  BrushIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  GamepadIcon,
  ImageIcon,
  LockIcon,
  PlusIcon,
  RectangleIcon,
  SlidersIcon,
  Sparkles,
  TrashIcon,
  TypeIcon,
} from "@/kit/icons";
import { adjustLayer, newLayerId, paintLayer } from "./doc";
import { filterDef, pictureFilters } from "./filters";

const ICONS: Record<PicLayer["source"]["kind"], IconType> = {
  picture: ImageIcon,
  paint: BrushIcon,
  adjust: SlidersIcon,
  text: TypeIcon,
  shape: RectangleIcon,
  game: GamepadIcon,
};

/**
 * The picture's layers, top first: pick one, show or hide it, lock it, rename it (double-click),
 * drag it up or down; add a painted layer, an adjustment, a picture; copy or delete.
 */
export function LayersPanel({
  doc,
  active,
  editable,
  onActive,
  apply,
  onAddPicture,
  onAddText,
  onAddGame,
}: {
  onAddText?: () => void;
  onAddGame?: () => void;
  doc: PicDoc;
  active: string | null;
  editable: boolean;
  onActive: (id: string) => void;
  apply: (ops: PicOp[], label?: string) => void;
  onAddPicture: () => void;
}) {
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const top = [...doc.layers].reverse();
  const current = doc.layers.find((l) => l.id === active);

  const add = (l: PicLayer) => {
    const at = current ? doc.layers.indexOf(current) + 1 : doc.layers.length;
    apply([{ op: "addLayer", layer: l, index: at }]);
    onActive(l.id);
  };
  const adjustments: MenuItem[] = pictureFilters()
    .filter((f) => f.kind === "adjust")
    .map((f) => ({
      label: f.def.name,
      onSelect: () => {
        const l = adjustLayer(doc, f.def.name);
        l.filters = [{ id: "f1", filter: f.def.id, params: {}, off: false }];
        add(l);
      },
    }));

  return (
    <div className="flex min-h-0 flex-col">
      <PanelHead
        title="Layers"
        actions={
          editable ? (
            <>
              <Menu
                trigger={<IconButton icon={PlusIcon} label="Add a layer" size="sm" />}
                items={[
                  { label: "Paint layer", icon: BrushIcon, onSelect: () => add(paintLayer(doc)) },
                  { label: "Picture…", icon: ImageIcon, onSelect: onAddPicture },
                  ...(onAddText ? [{ label: "Text", icon: TypeIcon, onSelect: onAddText }] : []),
                  ...(onAddGame
                    ? [{ label: "From the game…", icon: GamepadIcon, onSelect: onAddGame }]
                    : []),
                  "separator",
                  ...adjustments,
                ]}
              />
              <IconButton
                icon={CopyIcon}
                label="Copy layer"
                size="sm"
                disabled={!current}
                onClick={() => {
                  if (!current) return;
                  const copy = { ...current, id: newLayerId(doc), name: `${current.name} copy` };
                  add(copy);
                }}
              />
              <IconButton
                icon={TrashIcon}
                label="Delete layer"
                size="sm"
                disabled={!current || doc.layers.length < 2}
                onClick={() => current && apply([{ op: "removeLayer", layer: current.id }])}
              />
            </>
          ) : null
        }
      />
      <div role="tree" aria-label="Layers" className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {top.map((l) => {
          const index = doc.layers.indexOf(l);
          const adjustName =
            l.source.kind === "adjust" && l.filters[0]
              ? filterDef(l.filters[0].filter)?.name
              : null;
          return (
            <TreeRow
              key={l.id}
              draggable={editable && !renaming}
              onDragStart={(e) => {
                setDragging(l.id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => {
                setDragging(null);
                setOver(null);
              }}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                setOver(index);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging && dragging !== l.id)
                  apply([{ op: "moveLayer", layer: dragging, index }], "Reorder layers");
                setDragging(null);
                setOver(null);
              }}
              className={over === index && dragging !== l.id ? "bg-surface-3" : ""}
              icon={ICONS[l.source.kind]}
              selected={l.id === active}
              muted={l.hidden}
              onClick={() => onActive(l.id)}
              onDoubleClick={() => editable && setRenaming({ id: l.id, name: l.name })}
              title={adjustName ?? l.name}
              name={
                renaming?.id === l.id ? (
                  <Input
                    aria-label="Layer name"
                    autoFocus
                    className="h-5 text-xs"
                    value={renaming.name}
                    onChange={(e) => setRenaming({ id: l.id, name: e.target.value })}
                    onFocus={(e) => e.target.select()}
                    onBlur={() => {
                      const n = renaming.name.trim();
                      if (n && n !== l.name)
                        apply([{ op: "set", layer: l.id, path: "name", value: n }]);
                      setRenaming(null);
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      if (e.key === "Escape") setRenaming(null);
                    }}
                  />
                ) : (
                  l.name
                )
              }
              badge={
                l.locked ? (
                  <LockIcon aria-label="Locked" className="size-3 shrink-0 text-faint" />
                ) : l.source.kind === "picture" && l.source.ai ? (
                  <Sparkles aria-label="Made with AI" className="size-3 shrink-0 text-faint" />
                ) : null
              }
              actions={
                editable ? (
                  <>
                    <IconButton
                      icon={LockIcon}
                      label={l.locked ? "Unlock" : "Lock"}
                      size="sm"
                      active={l.locked}
                      onClick={(e) => {
                        e.stopPropagation();
                        apply([{ op: "set", layer: l.id, path: "locked", value: !l.locked }]);
                      }}
                    />
                    <IconButton
                      icon={l.hidden ? EyeOffIcon : EyeIcon}
                      label={l.hidden ? "Show" : "Hide"}
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        apply([{ op: "set", layer: l.id, path: "hidden", value: !l.hidden }]);
                      }}
                    />
                  </>
                ) : null
              }
            />
          );
        })}
      </div>
    </div>
  );
}
