import { analyze, compare, fingerprint, labelText } from "@mosim/runtime/retention";
import { useMemo } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId, useSessions } from "@/data/project";
import type { RetentionState } from "@/generated/RetentionState";
import { Badge, Button, Card } from "@/kit";
import { Check, History, Undo2 } from "@/kit/icons";
import { inputOf, useBaseline } from "./data";

/**
 * After a retention job (doc 22, cards not diffs): the simulation before and after with the same
 * plays and seeds, so the user keeps or undoes a result. When the job changed values the model
 * doesn't read (config, economy), it says so: only new plays can measure that change.
 */
export function BeforeAfter({ state }: { state: RetentionState }) {
  const projectId = useProjectId();
  const sessions = useSessions();
  const { baseline, clear } = useBaseline();
  const session = useMemo(
    () =>
      baseline
        ? (sessions ?? [])
            .filter((s) => s.section === "retention" && s.started >= baseline.since)
            .sort((a, b) => b.started - a.started)[0]
        : undefined,
    [sessions, baseline],
  );
  const result = useMemo(() => {
    if (!baseline || baseline.project !== projectId) return null;
    const now = Date.now();
    const before = analyze(inputOf(state, baseline.files), { now });
    const after = analyze(inputOf(state), { now });
    const same = JSON.stringify(baseline.files) === JSON.stringify(state.files);
    return { before, after, same, lines: compare(fingerprint(before), fingerprint(after)) };
  }, [baseline, projectId, state]);
  if (!baseline || !result) return null;
  const touched = session?.touched ?? [];
  if (result.same && touched.length === 0) return null;
  const topBefore = result.before.leaks[0]?.text;
  const topAfter = result.after.leaks[0]?.text;
  return (
    <Card className="grid gap-2 border-iris/40 px-3.5 py-2.5">
      <div className="flex items-center gap-3.5">
        <History className="size-4 shrink-0 text-iris" />
        <div className="grid min-w-0 gap-0.5">
          <span className="truncate font-semibold text-fg">Since “{baseline.title}”</span>
          <span className="truncate text-xs text-faint">
            The same plays and seeds, before and after the change
          </span>
        </div>
        {session ? <Badge tone="iris">{session.status}</Badge> : null}
        <span className="ml-auto flex shrink-0 gap-1.5">
          {session ? (
            <Button
              size="sm"
              variant="ghost"
              icon={Undo2}
              onClick={async () => {
                try {
                  await rpc("session.undo", { project: projectId ?? "", id: session.id });
                  clear();
                  toast.success("Put back as it was");
                } catch (e) {
                  toast.error((e as Error).message);
                }
              }}
            >
              Undo
            </Button>
          ) : null}
          <Button size="sm" variant="primary" icon={Check} onClick={clear}>
            Keep
          </Button>
        </span>
      </div>
      {result.same ? (
        <p className="pl-7.5 text-sm text-muted">
          The model's inputs didn't change ({touched.slice(0, 3).join(", ")}
          {touched.length > 3 ? ` +${touched.length - 3}` : ""}). Play the changed levels in Play:
          new plays measure the difference.
        </p>
      ) : (
        <ul className="grid gap-0.5 pl-7.5 text-sm text-muted tabular-nums">
          {result.lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
          {topBefore !== topAfter ? (
            <li>
              Top leak: {topAfter ?? "none"} (was {topBefore ?? "none"})
            </li>
          ) : null}
          <li className="text-faint">{labelText(result.after.label)}</li>
        </ul>
      )}
    </Card>
  );
}
