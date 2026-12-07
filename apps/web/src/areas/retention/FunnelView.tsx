import { type Analysis, type FunnelPoint, pct, shareText } from "@mosim/runtime/retention";
import { useState } from "react";
import { dragRef } from "@/data/attach";
import { useProjectId } from "@/data/project";
import { askMosim } from "@/dock/ask";
import type { RetentionState } from "@/generated/RetentionState";
import {
  Badge,
  Button,
  confirmDelete,
  EmptyState,
  IconButton,
  Input,
  NumberField,
  Segmented,
} from "@/kit";
import { Plus, RefreshCw, Sparkles, Trash2 } from "@/kit/icons";
import { BotsPanel } from "./BotsPanel";
import {
  addRow,
  clearPlays,
  newPlayer,
  type Origin,
  pullReal,
  removeRow,
  round2,
  setRowField,
  useAnalysis,
} from "./data";
import { Panel } from "./Panel";

function Bar({ value, sim }: { value: number | null; sim?: number | undefined }) {
  return (
    <div className="relative h-2 w-full overflow-hidden rounded-full bg-surface-3">
      {value !== null ? (
        <div className="h-full bg-accent" style={{ width: `${Math.round(value * 100)}%` }} />
      ) : null}
      {sim !== undefined ? (
        <div
          className="absolute top-0 h-full w-0.5 bg-iris"
          style={{ left: `${Math.min(99.5, Math.round(sim * 100))}%` }}
          title={`Simulated: ${pct(sim)}`}
        />
      ) : null}
    </div>
  );
}

function PointRow({
  point,
  players,
  sim,
}: {
  point: FunnelPoint;
  players: number;
  sim?: number | undefined;
}) {
  return (
    <div className="grid grid-cols-[minmax(10rem,1fr)_minmax(8rem,2fr)_auto] items-center gap-3 py-1 text-sm">
      <span className="truncate" title={point.id}>
        {point.label}
      </span>
      <Bar value={players > 0 ? point.share.value : null} sim={sim} />
      <span className="w-56 text-right text-muted tabular-nums">
        {players > 0
          ? `${point.reached} of ${players}${point.lost > 0 ? ` · ${point.lost} lost` : ""}`
          : "not measured"}
      </span>
    </div>
  );
}

function AddRow({
  placeholder,
  onAdd,
}: {
  placeholder: string;
  onAdd: (id: string, words: string) => void;
}) {
  const [id, setId] = useState("");
  const [words, setWords] = useState("");
  const ok = /^[a-z0-9][a-z0-9._-]*$/.test(id);
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ok) return;
        onAdd(id, words);
        setId("");
        setWords("");
      }}
    >
      <Input
        value={id}
        onChange={(e) => setId(e.target.value)}
        placeholder="id (first-kill)"
        className="w-40 font-mono"
        aria-label="id"
      />
      <Input
        value={words}
        onChange={(e) => setWords(e.target.value)}
        placeholder={placeholder}
        className="min-w-56 flex-1"
        aria-label="In player words"
      />
      <Button size="sm" icon={Plus} type="submit" disabled={!ok}>
        Add
      </Button>
    </form>
  );
}

/** Where real players come from: the game's adapter, read on demand. */
function RealSourceRow({ state }: { state: RetentionState }) {
  const projectId = useProjectId() ?? "";
  const [busy, setBusy] = useState(false);
  const { real } = state;
  if (!real.adapter) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm text-faint">
        <span>
          Real players: none yet. A playtest build records them; the game's{" "}
          <code className="font-mono">.mosim/adapters/retention.ts</code> (an{" "}
          <code className="font-mono">events(since)</code> export) reads them back from wherever the
          game sends them.
        </span>
        <Button
          size="sm"
          variant="iris"
          icon={Sparkles}
          onClick={() =>
            askMosim({
              section: "retention",
              job: "events",
              title: "Read real players",
              task: "Write .mosim/adapters/retention.ts exporting events({ since }) that reads playtest players' retention events (each with its player) from wherever this game sends them, and set the playtest build target's collect URL if the game has a collector.",
            })
          }
        >
          Ask the agent to write it
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Button
        size="sm"
        icon={RefreshCw}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void pullReal(projectId).finally(() => setBusy(false));
        }}
      >
        Read real players
      </Button>
      <span className="text-faint">
        {real.error
          ? `Last read failed: ${real.error}`
          : real.pulledAt
            ? `Last read ${new Date(real.pulledAt).toLocaleString()}: ${real.added} new events`
            : "Not read yet"}
      </span>
    </div>
  );
}

/**
 * Steps and levels (doc 22, Funnel): steps and levels as the plays measured them (real players when there are any,
 * else your dev plays), with the simulated reach beside them when there is a simulation, and the
 * bot runs. "New player" makes the next page load a new one.
 */
export function FunnelView({
  state,
  analysis: base,
  set,
  onMark,
}: {
  state: RetentionState;
  analysis: Analysis;
  set?: string | undefined;
  /** Asks the agent to mark steps and levels in the game. */
  onMark: () => void;
}) {
  const projectId = useProjectId() ?? "";
  const realCount = state.traces.filter((t) => t.origin === "real").length;
  const devCount = state.traces.length - realCount;
  const [picked, setPicked] = useState<Origin>(undefined);
  const own = useAnalysis(picked ? state : undefined, set, undefined, picked);
  const analysis = (picked && own) || base;
  const { measured, sim } = analysis;
  const players = measured.players;
  const whose = measured.origin === "real" ? "real players" : "dev plays";
  const simReach = (levelId: string) => {
    const i = sim?.spec.levels.findIndex((l) => l.id === levelId) ?? -1;
    return i >= 0 ? sim?.all.reach[i]?.mid : undefined;
  };
  const simStep = (stepId: string) => {
    const s = sim?.spec.steps.find((x) => x.id === stepId);
    return s ? sim?.all.reach[s.level]?.mid : undefined;
  };
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">
          {players === 0
            ? measured.origin === "real"
              ? "No real players yet."
              : "No plays yet: play the game in Play and the funnel fills in."
            : `${players} player${players === 1 ? "" : "s"} from ${whose}.`}
        </span>
        <span className="flex items-center gap-1 text-faint">
          <span className="inline-block h-2 w-3 rounded-[var(--radius-small)] bg-accent" /> real
          {sim ? (
            <>
              <span className="ml-2 inline-block h-2 w-0.5 bg-iris" /> simulated
            </>
          ) : null}
        </span>
        {realCount > 0 && devCount > 0 ? (
          <Segmented
            size="sm"
            label="Whose plays"
            value={measured.origin}
            onChange={(o) => setPicked(o)}
            options={[
              { value: "real", label: `Real players (${realCount})` },
              { value: "dev", label: `Your plays (${devCount})` },
            ]}
          />
        ) : null}
        <span className="ml-auto flex gap-1.5">
          <Button size="sm" variant="iris" icon={Sparkles} onClick={onMark}>
            Ask the agent to mark steps
          </Button>
          <Button size="sm" onClick={() => void newPlayer(projectId)}>
            New player
          </Button>
          {players > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                const real = measured.origin === "real";
                const yes = await confirmDelete({
                  title: real ? "Clear real players?" : "Clear plays?",
                  action: "Clear",
                });
                if (yes) void clearPlays(projectId, real ? "real" : "plays");
              }}
            >
              {measured.origin === "real" ? "Clear real players" : "Clear plays"}
            </Button>
          ) : null}
        </span>
      </div>
      <RealSourceRow state={state} />

      <Panel
        title="First session"
        description="The steps a new player passes through, in order. The game marks them with retention.step(id)."
      >
        {measured.steps.length === 0 ? (
          <EmptyState compact title="No steps yet">
            Mark where a new player should get to: add the steps here in player words, then mark
            them in code (or ask the agent to).
          </EmptyState>
        ) : (
          <div>
            {measured.steps.map((p, i) => (
              <div
                key={p.id}
                className="group flex items-center gap-2"
                {...dragRef(`step:${p.id}`, p.label)}
              >
                <div className="min-w-0 flex-1">
                  <PointRow point={p} players={players} sim={simStep(p.id)} />
                </div>
                <IconButton
                  size="sm"
                  icon={Trash2}
                  label={`Remove ${p.id}`}
                  className="opacity-0 group-hover:opacity-100"
                  onClick={async () => {
                    const yes = await confirmDelete({ title: `Remove ${p.id}?`, action: "Remove" });
                    if (yes) void removeRow(projectId, "steps", i);
                  }}
                />
              </div>
            ))}
          </div>
        )}
        <AddRow
          placeholder="In player words: Beats the first enemy"
          onAdd={(id, says) =>
            void addRow(projectId, state.files, "steps", { id, ...(says ? { says } : {}) })
          }
        />
      </Panel>

      <Panel
        title="Levels"
        description="Levels in play order. Pass rates and minutes come from plays; until then difficulty and minutes are your guess."
      >
        {measured.levels.length === 0 ? (
          <EmptyState compact title="No levels yet">
            List the levels in play order; the game marks each attempt with
            retention.level(id).start() and .fail() or .done().
          </EmptyState>
        ) : (
          <div className="grid gap-1">
            {measured.levels.map((p, i) => {
              const rate = measured.rates.find((r) => r.id === p.id);
              const row = state.files.levels[i] as Record<string, unknown> | undefined;
              return (
                <div key={p.id} className="grid gap-0.5" {...dragRef(`level:${p.id}`, p.label)}>
                  <PointRow point={p} players={players} sim={simReach(p.id)} />
                  <div className="flex flex-wrap items-center gap-2 pl-1 text-xs text-faint">
                    <span>
                      Pass rate:{" "}
                      {rate && rate.attempts > 0
                        ? `${shareText(rate.pass)} of ${rate.attempts} attempts`
                        : "not measured"}
                    </span>
                    <span>
                      Minutes per attempt:{" "}
                      {rate?.minutes != null ? rate.minutes.toFixed(1) : "not measured"}
                    </span>
                    <span
                      className="ml-auto flex items-center gap-1"
                      title="Your difficulty guess, 0–1: used until plays measure the level"
                    >
                      <NumberField
                        label="guess"
                        value={typeof row?.difficulty === "number" ? row.difficulty : 0.5}
                        min={0}
                        max={1}
                        step={0.05}
                        className="w-28"
                        onCommit={(v) =>
                          void setRowField(projectId, "levels", i, ["difficulty"], round2(v))
                        }
                      />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <AddRow
          placeholder="Name: Forest 1"
          onAdd={(id, name) =>
            void addRow(projectId, state.files, "levels", { id, ...(name ? { name } : {}) })
          }
        />
      </Panel>

      {state.files.levels.length > 0 ? <BotsPanel state={state} analysis={analysis} /> : null}

      <Panel
        title="Returns"
        description="Players who came back, of those whose first play is old enough."
      >
        {measured.days.length === 0 ? (
          <p className="text-sm text-faint">
            Day 1 and day 7: not measured (no player's first play is a day old yet).
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {measured.days.map((d) => (
              <Badge key={d.day}>
                Day {d.day}: {shareText(d.share)} of {d.share.n}
              </Badge>
            ))}
          </div>
        )}
      </Panel>

      {measured.unlisted.steps.length + measured.unlisted.levels.length > 0 ? (
        <p className="text-sm text-warn">
          Marked in code but not listed:{" "}
          {[...measured.unlisted.steps, ...measured.unlisted.levels].join(", ")}. Add them above
          with words.
        </p>
      ) : null}
    </div>
  );
}
