import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Board } from "@/areas/releases/board";
import { rpc } from "@/data/core";
import { useBoardOf, useDirection, useProjectId } from "@/data/project";
import { showInDock } from "@/dock/ask";
import { Button, EmptyState, Segmented, Skeleton } from "@/kit";
import { Hammer } from "@/kit/icons";
import { buildLabel, EFFORTS } from "./recipes";
import { DirectionsTop } from "./Top";

/** Where the board's items start out, in canvas units (it grows with what's put on it). */
const BOARD_W = 960;

/**
 * One recipe (`#/design/<direction>/<id>`), in its own Design tab: its board, the same board Mosim uses everywhere. Mosim
 * keeps three cards on it from the recipe (Show, Steps, How it's made); the user's clips, notes
 * and answers sit around them; the field at the bottom goes to the recipe's own session. Top
 * right: its effort, and one button that builds what's missing or refreshes older moments.
 */
export function RecipePage({ recipe }: { recipe: string }) {
  const project = useProjectId();
  const direction = useDirection();
  const key = `recipe:${recipe}`;
  const board = useBoardOf(key);
  const state = direction?.recipes.find((r) => r.info.key === recipe);
  const [busy, setBusy] = useState(false);

  // Opening the page puts the cards Mosim keeps on the board, when it has none.
  useEffect(() => {
    if (project) void rpc("recipe.open", { project, recipe }).catch(() => {});
  }, [project, recipe]);

  const label = state ? buildLabel(state) : null;
  const build = async () => {
    if (!project) return;
    setBusy(true);
    try {
      const record = await rpc("recipe.build", { project, recipe });
      showInDock(project, `session:${record.id}`, record);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const setEffort = (effort: string) =>
    project &&
    void rpc("recipe.effort", { project, recipe, effort }).catch((e: Error) =>
      toast.error(e.message),
    );

  return (
    <>
      <DirectionsTop
        actions={
          state ? (
            <>
              <Segmented<string>
                size="sm"
                label="Effort"
                value={state.info.recipe.effort.trim().toLowerCase()}
                onChange={setEffort}
                options={EFFORTS.map((e) => ({ value: e.value, label: e.label }))}
              />
              {label ? (
                <Button size="sm" icon={Hammer} loading={busy} onClick={() => void build()}>
                  {label}
                </Button>
              ) : null}
            </>
          ) : null
        }
      />
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {direction && !state ? (
          <EmptyState title="This recipe isn't here">
            It may have been renamed or removed.
          </EmptyState>
        ) : board ? (
          <Board
            boardKey={key}
            board={board}
            width={BOARD_W}
            label="Recipe board"
            liveOwner="recipe-board"
          />
        ) : (
          <Skeleton lines={6} className="p-8" />
        )}
      </div>
    </>
  );
}
