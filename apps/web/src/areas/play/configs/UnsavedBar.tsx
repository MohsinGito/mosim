import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { Button } from "@/kit";
import { Play } from "@/kit/icons";
import { type Session, useEdits } from "../link";
import { useScenariosState } from "../ScenarioTiles";
import { scenariosFor } from "../scenarios/model";
import { sideBySide, useTune, useTuning } from "./store";

/**
 * The inspector's foot while anything is changed and not saved (knobs changed in Configs or a
 * Scenario, a moment's effects): how many, old and new side by side, Reset and Save. One place
 * for all of them.
 */
export function UnsavedBar({ session }: { session: Session | undefined }) {
  const projectId = useProjectId();
  const { changes, save, reset } = useTuning(session);
  // Effect edits (and any other unsaved edit) wait in the project's drafts.
  const drafts = useEdits()?.unsaved ?? [];
  const run = useTune((s) => s.run);
  const taking = useTune((s) => s.taking);
  const list = useScenariosState()?.scenarios;
  // Where old and new show: the Scenarios the changed knobs name, best first.
  const where = useMemo(
    () =>
      scenariosFor(
        list ?? [],
        changes.map((c) => c.knob),
      ).map((s) => s.id),
    [list, changes],
  );
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const count = changes.length + drafts.length;
  // From Save until the files have the changes (the bar goes away), or Save failed.
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (count === 0) setSaving(false);
  }, [count]);
  if (count === 0) return null;
  const saveAll = async () => {
    setSaving(true);
    let ok = await save();
    if (projectId && drafts.length > 0)
      ok =
        (await rpc("edits.save", { project: projectId }).then(
          () => true,
          (e: Error) => {
            toast.error(e.message);
            return false;
          },
        )) && ok;
    if (!ok) setSaving(false);
  };
  const resetAll = async () => {
    reset();
    if (!projectId || drafts.length === 0) return;
    const out = await rpc("edits.reset", { project: projectId }).catch((e: Error) => {
      toast.error(e.message);
      return undefined;
    });
    if (out && out.skipped.length > 0)
      toast.warning("Some changes were left as they are: something else changed them since");
  };
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-t border-line bg-bg-2 px-2.5 py-2">
      <span
        className="min-w-0 flex-1 truncate text-xs text-muted"
        title={[...changes.map((c) => c.knob.name), ...drafts].join("\n")}
      >
        <span className="font-semibold text-fg">{count}</span> not saved
      </span>
      {run || changes.length === 0 ? null : (
        <Button
          size="sm"
          variant="ghost"
          icon={Play}
          loading={taking}
          title="Replay what you just did with the old values and the new, side by side"
          onClick={() =>
            projectId && void sideBySide(projectId, changes, () => sessionRef.current, where)
          }
        >
          Side by side
        </Button>
      )}
      <Button size="sm" variant="ghost" disabled={saving} onClick={() => void resetAll()}>
        Reset
      </Button>
      <Button size="sm" variant="primary" loading={saving} onClick={() => void saveAll()}>
        Save
      </Button>
    </div>
  );
}
