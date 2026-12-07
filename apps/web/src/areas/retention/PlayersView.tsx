import {
  type Calibration,
  calibrate,
  type PlayerNumber,
  type PlayerType,
  playerType,
  type Row,
} from "@mosim/runtime/retention";
import { useState } from "react";
import { dragRef } from "@/data/attach";
import { useProjectId } from "@/data/project";
import type { RetentionState } from "@/generated/RetentionState";
import { Badge, Button, Card, EmptyState, NumberField, Section, Slider } from "@/kit";
import { Sparkles } from "@/kit/icons";
import {
  addStarters,
  inputOf,
  keepCalibration,
  round2,
  setPlayerField,
  setRowField,
  type useRetentionJob,
} from "./data";

/** The numbers the fast model plays by, with what each means (schema words). */
const FIELDS: {
  key: PlayerNumber;
  label: string;
  says: string;
  min: number;
  max: number;
  step: number;
}[] = [
  {
    key: "skill",
    label: "Skill",
    says: "Starting skill, on the level difficulty scale",
    min: 0,
    max: 1,
    step: 0.05,
  },
  {
    key: "learns",
    label: "Learns",
    says: "Share of the gap to full skill closed per try",
    min: 0,
    max: 0.5,
    step: 0.01,
  },
  {
    key: "patience",
    label: "Patience",
    says: "Fails in a row before leaving the session",
    min: 1,
    max: 20,
    step: 1,
  },
  {
    key: "sessionMinutes",
    label: "Session minutes",
    says: "Time budget per session",
    min: 1,
    max: 120,
    step: 1,
  },
  {
    key: "boredom",
    label: "Boredom",
    says: "How fast they leave while nothing new happens",
    min: 0,
    max: 1,
    step: 0.05,
  },
  {
    key: "returnDrive",
    label: "Comes back",
    says: "Chance of returning the next day",
    min: 0,
    max: 1,
    step: 0.05,
  },
];

function TypeCard({ type, raw }: { type: PlayerType; raw: Row }) {
  const projectId = useProjectId() ?? "";
  return (
    <Card className="grid gap-2 p-3" {...dragRef(`player:${type.id}`, type.name)}>
      <div className="flex items-baseline gap-2">
        <span className="font-medium">{type.name}</span>
        <span className="font-mono text-xs text-faint">{type.id}</span>
      </div>
      {type.says ? <p className="text-sm text-muted">{type.says}</p> : null}
      <div className="grid gap-2">
        {FIELDS.map((f) => {
          const set = typeof raw[f.key] === "number";
          return (
            <div
              key={f.key}
              className="grid grid-cols-[8rem_1fr_3.5rem] items-center gap-2 text-sm"
              title={f.says}
            >
              <span className={set ? "" : "text-faint"}>{f.label}</span>
              <Slider
                label={`${type.name} ${f.label}`}
                value={type[f.key]}
                min={f.min}
                max={f.max}
                step={f.step}
                onCommit={(v) => void setPlayerField(projectId, type.id, f.key, round2(v))}
              />
              <span className="text-right tabular-nums text-muted">{type[f.key]}</span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function CalibrationBadge({ state }: { state: RetentionState }) {
  const c = state.calibrated;
  if (c?.current) return <Badge tone="ok">calibrated on {c.players} players</Badge>;
  return (
    <>
      <Badge tone="warn">your numbers · not calibrated</Badge>
      <span className="text-sm text-muted">
        {c
          ? `Calibrated on ${c.players} players, then edited: calibrate again to fit them.`
          : "Real players from a playtest build calibrate these numbers."}
      </span>
    </>
  );
}

/**
 * Calibration (doc 22): fits the types' numbers and level difficulties to real players with a
 * plain numeric fit, shown as changes the user keeps or drops. 0 tokens.
 */
function CalibrateCard({ state }: { state: RetentionState }) {
  const projectId = useProjectId() ?? "";
  const [result, setResult] = useState<Calibration | null>(null);
  const real = state.traces.filter((t) => t.origin === "real").length;
  if (real === 0) return null;
  const proposal = result && "proposal" in result ? result.proposal : null;
  const unchanged =
    proposal?.types.every((t) => t.changes.length === 0) && proposal.levels.length === 0;
  return (
    <Card className="grid gap-2 p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">Calibrate on {real} real players</span>
        <span className="text-muted">
          Fits skill, patience, session length and return to what they did.
        </span>
        <Button
          size="sm"
          className="ml-auto"
          onClick={() => setResult(calibrate(inputOf(state), { now: Date.now() }))}
        >
          Calibrate (free)
        </Button>
      </div>
      {result && "missing" in result ? <p className="text-sm text-warn">{result.missing}</p> : null}
      {proposal ? (
        <div className="grid gap-2 text-sm">
          {unchanged ? (
            <p className="text-muted">The numbers already fit these players; nothing to change.</p>
          ) : (
            <ul className="grid gap-0.5">
              {proposal.types.flatMap((t) =>
                t.changes.map((c) => (
                  <li key={`${t.id}-${c.field}`}>
                    {t.name} {c.field}: {c.from} → <span className="text-accent">{c.to}</span>
                  </li>
                )),
              )}
              {proposal.levels.map((l) => (
                <li key={l.id}>
                  {l.label} difficulty: {l.from ?? "not set"} →{" "}
                  <span className="text-accent">{l.to}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-faint">
            Gap between simulated and measured shares: {proposal.error.before.toFixed(4)} →{" "}
            {proposal.error.after.toFixed(4)}.
          </p>
          <div className="flex gap-1.5">
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                void keepCalibration(projectId, proposal, state.files).then(() => setResult(null))
              }
            >
              Keep
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setResult(null)}>
              Drop
            </Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}

/**
 * Players (doc 22): player types as numbers, sets as mixes. They are the user's numbers until
 * real plays calibrate them, and the tab says so.
 */
export function PlayersView({
  state,
  openJob,
}: {
  state: RetentionState;
  openJob: ReturnType<typeof useRetentionJob>;
}) {
  const projectId = useProjectId() ?? "";
  const rows = state.files.players as Row[];
  const propose = () =>
    openJob({
      job: "players",
      title: "Propose player types",
      task: "Propose 2–4 player types for this game as .mosim/content/retention/players/<id>.json files and a set mixing them in sets.json, from the Direction and the docs. Numbers only, never personas.",
    });
  if (rows.length === 0) {
    return (
      <EmptyState
        art="figure"
        title="No player types yet"
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="primary" onClick={() => void addStarters(projectId, state.files)}>
              Start from Casual / Impatient / Grinder
            </Button>
            <Button variant="iris" icon={Sparkles} onClick={propose}>
              Propose types for this game
            </Button>
          </div>
        }
      >
        A player type is a few numbers: skill, patience, session length, boredom and how often they
        come back. Start from three plain files you edit, or ask the agent for types that fit this
        game.
      </EmptyState>
    );
  }
  const types = rows.map((r) => [playerType(r), r] as const);
  const sets = state.files.sets as Row[];
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <CalibrationBadge state={state} />
        <Button size="sm" variant="ghost" icon={Sparkles} className="ml-auto" onClick={propose}>
          Propose types
        </Button>
      </div>
      <CalibrateCard state={state} />
      <div className="grid gap-3 lg:grid-cols-2">
        {types.map(([t, raw]) => (
          <TypeCard key={t.id} type={t} raw={raw} />
        ))}
      </div>
      <Section
        title="Sets"
        description="Mixes of player types. The first set is the default; shares add up to 1."
      >
        {sets.length === 0 ? (
          <p className="text-sm text-faint">
            No sets: simulations mix every type equally.{" "}
            <Button size="sm" onClick={() => void addStarters(projectId, state.files)}>
              Add a set
            </Button>
          </p>
        ) : (
          sets.map((set, si) => {
            const mix = (set.mix ?? {}) as Record<string, number>;
            const total = Object.values(mix).reduce((a, b) => a + (Number(b) || 0), 0);
            return (
              <Card key={String(set.id)} className="grid gap-2 p-3">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{String(set.name ?? set.id)}</span>
                  {si === 0 ? <Badge>default</Badge> : null}
                  {Math.abs(total - 1) > 0.005 ? (
                    <Badge tone="bad">adds up to {total.toFixed(2)}</Badge>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-3">
                  {types.map(([t]) => (
                    <span key={t.id} className="flex items-center gap-1.5 text-sm">
                      {t.name}
                      <NumberField
                        label="share"
                        value={Number(mix[t.id] ?? 0)}
                        min={0}
                        max={1}
                        step={0.05}
                        className="w-28"
                        onCommit={(v) =>
                          void setRowField(projectId, "sets", si, ["mix", t.id], round2(v))
                        }
                      />
                    </span>
                  ))}
                </div>
              </Card>
            );
          })
        )}
      </Section>
    </div>
  );
}
