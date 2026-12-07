import { rpc } from "@/data/core";
import type { AgentJob } from "@/generated/AgentJob";
import type { SessionRecord } from "@/generated/SessionRecord";
import { Badge } from "@/kit";
import { Sparkles } from "@/kit/icons";
import { useApp } from "@/stores/app";

/**
 * Starts a Build agent job on a target (doc 16): agents fill the target, fix a failed build (Mosim
 * rebuilds after each fix), optimize or write store text; they never sign or publish. Ask Mosim
 * runs these from its tags in Build; `note` is what the user typed with it.
 */
export function startBuildAgent(
  project: string,
  target: string,
  job: AgentJob,
  opts: { build?: string | undefined; note?: string | undefined } = {},
): Promise<SessionRecord> {
  return rpc("build.agent", {
    project,
    target,
    job,
    ...(opts.build ? { build: opts.build } : {}),
    ...(opts.note ? { note: opts.note } : {}),
  });
}

/**
 * Where an agent job lives now: "Ask Mosim › Write publish pipeline" opens the dock, whose tag
 * runs it. Build pages point there instead of having agent buttons of their own.
 */
export function AskMosimLink({ label }: { label: string }) {
  const toggleDock = useApp((s) => s.toggleDock);
  return (
    <button
      type="button"
      onClick={() => toggleDock(true)}
      className="inline-flex shrink-0 items-center gap-1 text-xs text-iris hover:underline"
    >
      <Sparkles className="size-3.5" />
      Ask Agent › {label}
    </button>
  );
}

/** Fields an agent filled that the user hasn't touched yet. */
export function AgentFilled({ fields }: { fields: string[] }) {
  if (fields.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
      <Sparkles className="size-3.5 text-iris" />
      Filled by an agent:
      {fields.map((f) => (
        <Badge key={f} tone="iris" mono>
          {f}
        </Badge>
      ))}
    </div>
  );
}
