import { useRef, useState } from "react";
import { Button, EmptyState, Spinner } from "@/kit";
import { Plus } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { MoveWorkspace, NewMoveDialog } from "../moves/MovesTab";
import { useBody } from "../rig/useBody";
import { CharacterPanel } from "./Studio";
import { useBodyKey } from "./thumbs";

/**
 * Animate (doc 19): one workspace for a rigged character's moves, in docked panels. The
 * moves (and joints) on the left, then the stage, the inspector and, under both,
 * the timeline. The rig comes from Scene's pieces; until it is ready this points there. Route:
 * `[id, "moves", name?]`.
 */
export function AnimateTab({ id }: { id: string }) {
  const kit = useBody(id);
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  const [creating, setCreating] = useState(false);
  const bodyKey = useBodyKey(kit.body);
  const { anim, body, built, template } = kit;
  const ready = Boolean(body && body.pieces.length > 0 && built);
  const moves = anim?.moves ?? [];
  // The open move stays in mind, so coming back to Animate shows the same one.
  const lastMove = useRef<string | null>(null);
  if (path[1] === "moves" && path[2]) lastMove.current = path[2];
  // A remembered move that was since deleted falls back to the first one.
  const kept = moves.some((m) => m.name === lastMove.current) ? lastMove.current : null;
  const name = path[2] ?? kept ?? moves[0]?.name ?? null;
  const entry = moves.find((m) => m.name === name) ?? null;

  if (!anim || !template)
    return (
      <div className="grid flex-1 place-items-center">
        <Spinner />
      </div>
    );

  const editRig = () => navigate("characters", [id, "scene"]);
  if (!ready)
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-bg">
        <EmptyState
          art="figure"
          title="Build the scene first"
          action={
            <Button variant="primary" onClick={editRig}>
              Open Scene
            </Button>
          }
        >
          Once the character's pieces are in place in Scene, come back here to make its moves.
        </EmptyState>
      </div>
    );

  const side = (extra: {
    joint?: string | null;
    onJoint?: (name: string | null) => void;
    keyed?: Set<string>;
  }) => (
    <CharacterPanel
      kit={kit}
      moves={moves}
      move={name}
      onMove={(n) => navigate("characters", [id, "moves", n])}
      onNewMove={() => setCreating(true)}
      {...extra}
    />
  );

  return (
    <div className="relative flex min-h-0 flex-1 bg-bg">
      {entry ? (
        <MoveWorkspace key={`${id}/${entry.name}`} kit={kit} entry={entry} side={side} />
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1">
          {side({})}
          <section className="flex flex-1 flex-col">
            <EmptyState
              art="figure"
              title="No moves yet"
              action={
                <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>
                  New move
                </Button>
              }
            >
              Pick a ready-made move (idle, run, slash, hit…) to start in one click, or start blank
              and pose it yourself.
            </EmptyState>
          </section>
        </div>
      )}
      <NewMoveDialog
        open={creating}
        kit={kit}
        bodyKey={bodyKey}
        taken={moves.map((m) => m.name)}
        onClose={() => setCreating(false)}
        onCreated={(n) => {
          setCreating(false);
          navigate("characters", [id, "moves", n]);
        }}
      />
    </div>
  );
}
