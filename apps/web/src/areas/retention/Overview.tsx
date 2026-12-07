import {
  type Analysis,
  type FunnelPoint,
  type Leak,
  labelText,
  pct,
  pickTraces,
} from "@mosim/runtime/retention";
import { useProjectId } from "@/data/project";
import type { RetentionState } from "@/generated/RetentionState";
import { Button, Card, CardHead, Kpi, KpiStrip, Meter, Table, Td, Tr } from "@/kit";
import { Film, Sparkles } from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { inputOf, type useRetentionJob } from "./data";

type OpenJob = ReturnType<typeof useRetentionJob>;

/** The evidence a `fix` session gets for one leak (doc 22, Jobs). */
export function fixTask(leak: Leak, analysis: Analysis): string {
  const who =
    leak.types.length > 0
      ? ` Player types lost there: ${leak.types
          .slice(0, 3)
          .map((t) => `${t.name} (${pct(t.share)})`)
          .join(", ")}.`
      : "";
  const source =
    leak.source === "real"
      ? `measured from ${analysis.measured.players} ${analysis.measured.origin === "real" ? "real players" : "players' dev plays"}`
      : leak.source === "bots"
        ? `measured by ${analysis.botRuns} bot runs on the current build`
        : `simulated, ${labelText(analysis.label)}`;
  return `Fix this retention leak (${source}): ${leak.text}.${who} Change values first (config, economy, level data); change code only if no knob can. End with one line in player words of what should change.`;
}

const refOf = (leak: Leak) =>
  leak.kind === "step" || leak.kind === "level" ? `${leak.kind}:${leak.id}` : null;

const whoOf = (a: Analysis) => (a.measured.origin === "real" ? "players" : "of your plays");

/** One plain sentence on the top leak, from what measured it. */
function leakLine(leak: Leak, a: Analysis): string {
  if (leak.source === "real" && leak.share)
    return `${leak.lost} of ${leak.share.n} ${whoOf(a)} who got this far stopped here (${pct(leak.share.value)}). That's the biggest drop measured.`;
  if (leak.source === "bots") return `No bot got past it in ${a.botRuns} runs on this build.`;
  return `In the simulation, ${leak.lost} of every 100 players stop here (${labelText(a.label)}).`;
}

/** The headline: where most players quit, and the two things to do about it. */
function Headline({ analysis, openJob }: { analysis: Analysis; openJob: OpenJob }) {
  const navigate = useApp((s) => s.navigate);
  const leak = analysis.leaks[0];
  if (!leak) {
    const { measured } = analysis;
    const why =
      measured.players === 0
        ? "No plays yet. Play the game and this page fills in."
        : analysis.notEnough > 0
          ? "Some players stopped, but there aren't enough plays yet to say where most quit."
          : "The plays so far didn't lose anyone at a marked step.";
    return (
      <Card className="flex flex-wrap items-center gap-3 px-4 py-3.5">
        <div className="min-w-0 flex-1">
          <p className="text-md font-semibold">No drop measured yet</p>
          <p className="mt-0.5 text-sm text-muted">{why}</p>
        </div>
        <Button onClick={() => navigate("play")}>Play the game</Button>
        <Button onClick={() => navigate("retention", ["simulate"])}>Try a change</Button>
      </Card>
    );
  }
  const ref = refOf(leak);
  return (
    <Card className="flex flex-wrap items-center gap-3 border-[color-mix(in_srgb,var(--iris)_35%,var(--line))] bg-[color-mix(in_srgb,var(--iris)_7%,var(--surface))] px-4 py-3.5">
      <div className="min-w-0 flex-[1_1_24rem]">
        <p className="text-md font-semibold">
          Most players quit at <span className="text-warn">“{leak.label}”</span>
        </p>
        <p className="mt-0.5 text-sm text-muted">{leakLine(leak, analysis)}</p>
      </div>
      <Button onClick={() => navigate("retention", ["simulate"])}>Try a change first</Button>
      <Button
        variant="iris"
        icon={Sparkles}
        onClick={() =>
          openJob({
            job: "fix",
            title: `Fix leak: ${leak.label}`,
            task: fixTask(leak, analysis),
            ...(ref ? { targets: [ref] } : {}),
          })
        }
      >
        Ask the agent to fix this
      </Button>
    </Card>
  );
}

/** Four numbers people look for first; each says "not measured" until plays measure it. */
function Numbers({ state, analysis }: { state: RetentionState; analysis: Analysis }) {
  const { measured } = analysis;
  const day = (d: number) => measured.days.find((x) => x.day === d)?.share;
  const d1 = day(1);
  const d7 = day(7);
  const { traces } = pickTraces({ ...inputOf(state), origin: measured.origin });
  const sessions = traces.reduce((n, t) => n + t.sessions, 0);
  const ms = traces.reduce((n, t) => n + t.play_ms, 0);
  return (
    <KpiStrip>
      <Kpi
        label="Players"
        value={measured.players}
        hint={measured.origin === "real" ? "real players" : "your own plays"}
      />
      <Kpi
        label="Come back next day"
        value={d1 ? pct(d1.value) : undefined}
        hint={d1 ? `of ${d1.n} players · day 1` : "needs plays a day old"}
      />
      <Kpi
        label="Still playing after a week"
        value={d7 ? pct(d7.value) : undefined}
        hint={d7 ? `of ${d7.n} players · day 7` : "needs plays a week old"}
      />
      <Kpi
        label="Time per session"
        value={sessions > 0 ? Math.round(ms / sessions / 60_000) : undefined}
        unit="min"
        hint="pure play time, average"
      />
    </KpiStrip>
  );
}

/** How far new players get: the steps (or levels) as bars, the biggest drop picked out. */
function Funnel({ analysis, top }: { analysis: Analysis; top: string | null }) {
  const navigate = useApp((s) => s.navigate);
  const { measured } = analysis;
  const points: FunnelPoint[] = measured.steps.length > 0 ? measured.steps : measured.levels;
  const players = measured.players;
  return (
    <Card className="overflow-hidden p-0">
      <CardHead
        title="How far new players get"
        description={players > 0 ? `${players} ${whoOf(analysis)}` : "no plays yet"}
        actions={
          <Button size="sm" variant="ghost" onClick={() => navigate("retention", ["funnel"])}>
            Edit steps
          </Button>
        }
      />
      <ol className="grid gap-1 p-2.5">
        {points.map((p, i) => {
          const hot = top === `${p.kind}:${p.id}`;
          return (
            <li
              key={p.id}
              className={cn(
                "grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)_3rem_4.5rem] items-center gap-3 rounded-[var(--radius-control)] px-2 py-1.5 text-sm",
                hot && "bg-[color-mix(in_srgb,var(--warn)_9%,transparent)]",
              )}
            >
              <span className="truncate" title={p.label}>
                {p.label}
              </span>
              <span className="h-2.5 overflow-hidden rounded-full bg-surface-3">
                {players > 0 ? (
                  <span
                    className={cn("block h-full rounded-full", hot ? "bg-warn" : "bg-iris")}
                    style={{ width: `${Math.round(p.share.value * 100)}%` }}
                  />
                ) : null}
              </span>
              <span className="text-right font-semibold tabular-nums">
                {players > 0 ? pct(p.share.value) : <span className="text-faint">–</span>}
              </span>
              <span
                className={cn("text-right text-xs tabular-nums", hot ? "text-warn" : "text-faint")}
              >
                {players > 0 && i > 0 && p.lost > 0 ? `−${p.lost} players` : ""}
              </span>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

/** The newest replay that ends at the biggest drop (or any), as its last frames. */
function Replay({ state, top }: { state: RetentionState; top: string | null }) {
  const projectId = useProjectId() ?? "";
  const navigate = useApp((s) => s.navigate);
  const here = top ? state.strips.filter((s) => s.at === top) : [];
  const strip = (here.length > 0 ? here : state.strips).find((s) => s.frames.length > 0);
  return (
    <Card className="overflow-hidden p-0">
      <CardHead
        title="Watch players quit"
        description={here.length > 0 ? `${here.length} at the biggest drop` : undefined}
        actions={
          state.strips.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              icon={Film}
              onClick={() => navigate("retention", ["strips"], top ? { at: top } : {})}
            >
              All replays
            </Button>
          ) : null
        }
      />
      {strip ? (
        <button
          type="button"
          onClick={() => navigate("retention", ["strips"], strip.at ? { at: strip.at } : {})}
          className="grid w-full grid-cols-2 gap-1.5 p-2.5 text-left"
        >
          {strip.frames.slice(-4).map((f) => (
            <img
              key={f.file}
              src={fileUrl(projectId, f.file)}
              alt={`${Math.round((f.t - strip.t) / 1000)} s before quitting`}
              className="aspect-video w-full rounded-[var(--radius-control)] border border-line bg-surface-3 object-cover"
            />
          ))}
        </button>
      ) : (
        <p className="p-3.5 text-sm text-faint">
          No replays yet. Your plays and playtest builds record the last 30 seconds before a player
          quits.
        </p>
      )}
    </Card>
  );
}

/** Levels by lowest win rate first, from plays only. */
function Levels({ analysis }: { analysis: Analysis }) {
  const rates = analysis.measured.rates
    .filter((r) => r.attempts > 0)
    .sort((a, b) => a.pass.value - b.pass.value);
  if (rates.length === 0) return null;
  return (
    <Card className="overflow-hidden p-0">
      <CardHead title="Levels" description="lowest win rate first" />
      <Table
        head={[
          "Level",
          { label: "Win rate", width: "14rem" },
          { label: "Tries", num: true },
          { label: "Minutes per try", num: true },
          { label: "Players", num: true },
        ]}
      >
        {rates.map((r) => (
          <Tr key={r.id}>
            <Td fg>{r.label}</Td>
            <Td>
              <span className="flex items-center gap-2.5">
                <Meter value={r.pass.value} max={1} tone="iris" className="w-28" />
                <span className="tabular-nums">{pct(r.pass.value)}</span>
              </span>
            </Td>
            <Td num>{r.attempts}</Td>
            <Td num>{r.minutes != null ? r.minutes.toFixed(1) : "–"}</Td>
            <Td num>{r.players}</Td>
          </Tr>
        ))}
      </Table>
    </Card>
  );
}

/**
 * Retention's first page (doc 22): where most players quit and what to do about it, the numbers
 * people look for first, how far new players get, a replay of players quitting, and levels by win
 * rate. Everything is measured; what isn't says so.
 */
export function Overview({
  state,
  analysis,
  openJob,
}: {
  state: RetentionState;
  analysis: Analysis;
  openJob: OpenJob;
}) {
  const leak = analysis.leaks[0];
  const top = leak ? refOf(leak) : null;
  return (
    <div className="grid gap-4">
      <Headline analysis={analysis} openJob={openJob} />
      <Numbers state={state} analysis={analysis} />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Funnel analysis={analysis} top={top} />
        <Replay state={state} top={top} />
      </div>
      <Levels analysis={analysis} />
    </div>
  );
}
