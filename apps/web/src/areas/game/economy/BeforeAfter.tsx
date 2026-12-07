import { useMemo, useState } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { rpc } from "@/data/core";
import { useProjectId, useSessions } from "@/data/project";
import { Badge, Button } from "@/kit";
import { Check, Sparkles, Undo2 } from "@/kit/icons";
import { type EconomyData, type EconomyFiles, economyOf } from "./data";
import { fmt, levelSentence, minutesToLevel, playTime, type SimResult } from "./sim";

interface Baseline {
  project: string;
  /** When the job opened: the economy session that changes things starts after this. */
  since: number;
  title: string;
  files: Pick<EconomyFiles, "economyFiles" | "curveFiles">;
}

/** The economy as it was when an agent job opened (doc 17: the user approves a result). */
export const useBaseline = create<{
  baseline: Baseline | null;
  take: (b: Baseline) => void;
  clear: () => void;
}>((set) => ({
  baseline: null,
  take: (baseline) => set({ baseline }),
  clear: () => set({ baseline: null }),
}));

const same = (a: Baseline["files"], b: Baseline["files"]) =>
  JSON.stringify(a.economyFiles) === JSON.stringify(b.economyFiles) &&
  JSON.stringify(a.curveFiles) === JSON.stringify(b.curveFiles);

function lines(before: SimResult, after: SimResult, data: EconomyData): string[] {
  const out: string[] = [];
  const maxLevel = Math.max(...after.levels, ...before.levels, 1);
  for (const l of [10, 20, 30].filter((x) => x <= maxLevel)) {
    const a = minutesToLevel(before, l);
    const b = minutesToLevel(after, l);
    if (a !== b) {
      out.push(
        `Level ${l}: ${playTime(b, after).replace(" of play", "")} (was ${playTime(a, before).replace(" of play", "")})`,
      );
    }
  }
  const lastA = before.days[before.days.length - 1];
  const lastB = after.days[after.days.length - 1];
  for (const c of data.economy.currencies()) {
    const a = lastA?.balance[c.id] ?? 0;
    const b = lastB?.balance[c.id] ?? 0;
    if (Math.round(a) !== Math.round(b)) {
      out.push(
        `${typeof c.name === "string" ? c.name : c.id} on day ${after.settings.days}: ${fmt(b)} (was ${fmt(a)})`,
      );
    }
  }
  const beforeSinks = new Map(before.sinks.map((x) => [x.id, x]));
  for (const s of after.sinks) {
    const old = beforeSinks.get(s.id);
    if (old && old.first.day !== s.first.day) {
      out.push(
        `${s.name} first bought ${s.first.day ? `on day ${s.first.day}` : "never"} (was ${old.first.day ? `day ${old.first.day}` : "never"})`,
      );
    }
  }
  const wa = new Set(before.warnings.map((w) => w.message));
  const wb = new Set(after.warnings.map((w) => w.message));
  for (const m of wb) if (!wa.has(m)) out.push(`New: ${m}`);
  for (const m of wa) if (!wb.has(m)) out.push(`Fixed: ${m}`);
  return out.slice(0, 8);
}

/**
 * After an agent job changed the economy: the simulation before and after, so the user approves a
 * result ("level 20 now takes 2 h instead of 3"), not a diff. Keep, or undo the session.
 */
export function BeforeAfter({ data }: { data: EconomyData }) {
  const projectId = useProjectId();
  const sessions = useSessions();
  const { baseline, clear } = useBaseline();
  const [open, setOpen] = useState(false);
  const current = useMemo(
    () => ({ economyFiles: data.economyFiles, curveFiles: data.curveFiles }),
    [data.economyFiles, data.curveFiles],
  );
  const before = useMemo(
    () => (baseline && baseline.project === projectId ? economyOf(baseline.files) : null),
    [baseline, projectId],
  );
  const unchanged = useMemo(
    () => (baseline ? same(baseline.files, current) : true),
    [baseline, current],
  );
  if (!baseline || !before || baseline.project !== projectId || unchanged) {
    return null;
  }
  const session = (sessions ?? [])
    .filter((s) => s.section === "economy" && s.started >= baseline.since)
    .sort((a, b) => b.started - a.started)[0];
  const changes = lines(before.sim, data.sim, data);
  const maxLevel = Math.max(...data.sim.levels, 1);
  const lead =
    changes[0] ?? `The simulated player's first ${data.sim.settings.days} days look the same.`;
  return (
    <div className="grid gap-2 rounded-[var(--radius-card)] border border-iris/30 bg-iris/10 px-3 py-2.5">
      <div className="flex items-center gap-3">
        <Sparkles className="size-4 shrink-0 text-iris" />
        <p className="min-w-0 flex-1 text-sm">
          <span className="font-semibold text-fg">
            “{baseline.title}”: the agent changed the economy.
          </span>{" "}
          <span className="text-muted">{lead}</span>
        </p>
        {session ? <Badge tone="iris">{session.status}</Badge> : null}
        {changes.length > 1 ? (
          <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
            {open ? "Hide before / after" : "See before / after"}
          </Button>
        ) : null}
        {session ? (
          <Button
            size="sm"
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
      </div>
      {open ? (
        <ul className="grid gap-0.5 pl-7 text-sm text-muted">
          {changes.length > 0 ? (
            changes.map((l) => <li key={l}>{l}</li>)
          ) : (
            <li>{levelSentence(data.sim, maxLevel)}</li>
          )}
        </ul>
      ) : null}
    </div>
  );
}
