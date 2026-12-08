import { useEffect, useState } from "react";
import { useProjectId } from "@/data/project";
import type { CharacterEntry } from "@/generated/CharacterEntry";
import { AreaHeader, Badge, Button, IconButton, Segmented } from "@/kit";
import { Redo2, Undo2 } from "@/kit/icons";
import { useUndoTop } from "@/lib/history";
import { useApp } from "@/stores/app";
import { RequestsLabel, RequestsOnly } from "../shared/TaskAsks";
import { AnimateTab } from "./animate/AnimateTab";
import { BarSlot } from "./animate/slot";
import { saveAll, useSaving, useUnsaved } from "./drafts";
import { OutfitsTab } from "./outfits/OutfitsTab";
import { SceneTab } from "./scene/SceneTab";

type Tab = "scene" | "animate" | "outfits" | "requests";

/** Animate is `moves`; old rig routes (`body`, `scene/<step>`) open Scene. */
function tabOf(segment: string | undefined): Tab {
  if (segment === "moves" || segment === "animate") return "animate";
  if (segment === "outfits" || segment === "requests") return segment;
  return "scene";
}

/**
 * A rigged character (doc 19): one bar (Back, the character picker, its tabs, the open move's
 * transport in the middle, undo, save and more), then Scene (the pieces over the master, with
 * their joint dots), Animate (its moves, one workspace), Outfits and Requests (the plan's jobs
 * that name it). Bending, sway and the
 * stance are the agent's (and automatic); there is no separate rig screen.
 */
export function RigDetail({ entry }: { entry: CharacterEntry }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  const tab = tabOf(path[1]);
  const select = useApp((s) => s.select);
  // A move selects itself (and its range); the rest is about the character.
  useEffect(() => {
    if (tab === "animate") return;
    select({
      ref: `character:${entry.id}`,
      label: entry.id,
      detail: tab,
      // Every tab of a rigged character is the animation section's, Scene included.
      section: "animation",
      context:
        tab === "outfits"
          ? "the outfits"
          : tab === "requests"
            ? "the plan's requests for it"
            : "the scene (its pieces placed over the master painting, and their joints)",
    });
  }, [tab, entry.id, select]);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <AreaHeader
        className="pl-2.5"
        tabs={
          <span className="flex items-center gap-1">
            <Segmented<Tab>
              size="sm"
              label="Character view"
              value={tab}
              onChange={(t) => navigate("characters", [entry.id, t === "animate" ? "moves" : t])}
              options={[
                { value: "scene", label: "Scene" },
                { value: "animate", label: "Animate" },
                { value: "outfits", label: "Outfits" },
                {
                  value: "requests",
                  label: <RequestsLabel area="characters" mention={`character:${entry.id}`} />,
                },
              ]}
            />
          </span>
        }
        center={
          tab === "animate" ? <div ref={setSlot} className="flex items-center gap-2" /> : undefined
        }
        actions={<EditBar entry={entry} />}
      />
      <BarSlot.Provider value={tab === "animate" ? slot : null}>
        {tab === "scene" ? (
          <SceneTab id={entry.id} />
        ) : tab === "outfits" ? (
          <OutfitsTab id={entry.id} />
        ) : tab === "requests" ? (
          <RequestsOnly area="characters" art="figure" mention={`character:${entry.id}`} />
        ) : (
          <AnimateTab id={entry.id} />
        )}
      </BarSlot.Provider>
    </div>
  );
}

/**
 * Top right: undo and redo for the tab on screen, and Save while any of the character's files has
 * unsaved edits (nothing is written before; Mod+S saves too) or "Saved".
 */
function EditBar({ entry }: { entry: CharacterEntry }) {
  const id = entry.id;
  const project = useProjectId();
  const prefix = `${project}/${id}`;
  const unsaved = useUnsaved(prefix);
  const saving = useSaving();
  const top = useUndoTop();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "s")
        return;
      e.preventDefault();
      void saveAll(prefix);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prefix]);
  return (
    <div className="flex items-center gap-1">
      <IconButton
        icon={Undo2}
        label="Undo"
        shortcut="Mod+Z"
        disabled={!top.canUndo}
        onClick={top.undo}
      />
      <IconButton
        icon={Redo2}
        label="Redo"
        shortcut="Shift+Mod+Z"
        disabled={!top.canRedo}
        onClick={top.redo}
      />
      {unsaved || saving ? (
        <Button
          size="sm"
          variant="primary"
          className="ml-1"
          loading={saving}
          onClick={() => void saveAll(prefix)}
        >
          Save
        </Button>
      ) : (
        <Badge className="ml-1">Saved</Badge>
      )}
      <GameCopyBadge entry={entry} />
    </div>
  );
}
/** Where the game's copy stands: made from the moves as they are, catching up, or changed in the game. */
function GameCopyBadge({ entry }: { entry: CharacterEntry }) {
  if (!entry.registered) return null;
  const where = entry.shippedPath ?? "";
  switch (entry.gameCopy) {
    case "behind":
      return (
        <Badge tone="info" className="ml-1" title={`Updating ${where} with the latest moves`}>
          Updating game
        </Badge>
      );
    case "edited":
      return (
        <Badge
          tone="warn"
          className="ml-1"
          title={`${where} was changed in the game, so Mosim left it alone. Replace it from the More menu.`}
        >
          Changed in game
        </Badge>
      );
    default:
      return (
        <Badge tone="ok" className="ml-1" title={where}>
          In game
        </Badge>
      );
  }
}
