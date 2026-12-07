import { type Row, shareText, splitResults } from "@mosim/runtime/retention";
import { useMemo, useState } from "react";
import { useProjectId } from "@/data/project";
import type { RetentionState } from "@/generated/RetentionState";
import { Badge, Button, Card, CardHead, EmptyState, Input, Select, Table, Td, Tr } from "@/kit";
import { useApp } from "@/stores/app";
import { inputOf, splitTest } from "./data";

/** Pick a config with presets and two of its values (or its own values, `base`) to test. */
function NewTest({ state }: { state: RetentionState }) {
  const projectId = useProjectId() ?? "";
  const configs = Object.entries(state.presets).flatMap(([id, names]) =>
    names && names.length > 0 ? [{ id, names }] : [],
  );
  const [config, setConfig] = useState(configs[0]?.id ?? "");
  const names = ["base", ...(configs.find((c) => c.id === config)?.names ?? [])];
  const [a, setA] = useState("base");
  const [b, setB] = useState(names[1] ?? "");
  const [id, setId] = useState("");
  const testId = id || `${config}-${b}`.replace(/[^a-z0-9-]/g, "-");
  const variantOptions = names.map((n) => ({
    value: n,
    label: n === "base" ? "base (the file's values)" : n,
  }));
  return (
    <Card className="overflow-hidden p-0">
      <CardHead title="New test" description="Two presets of one config, on real players" />
      <div className="flex flex-wrap items-center gap-2 px-3.5 pt-3 text-sm">
        <Select
          label="Config"
          size="sm"
          value={config}
          onChange={(c) => {
            setConfig(c);
            setA("base");
            setB(configs.find((x) => x.id === c)?.names[0] ?? "");
          }}
          options={configs.map((c) => ({ value: c.id, label: c.id }))}
        />
        <Select label="Variant A" size="sm" value={a} onChange={setA} options={variantOptions} />
        <span className="text-faint">vs</span>
        <Select label="Variant B" size="sm" value={b} onChange={setB} options={variantOptions} />
        <Input
          value={id}
          onChange={(e) => setId(e.target.value)}
          placeholder={testId}
          aria-label="Test id"
          className="w-44 font-mono"
        />
        <Button
          size="sm"
          variant="primary"
          disabled={!config || !b || a === b}
          onClick={() =>
            void splitTest(
              projectId,
              { action: "start", id: testId, config, variants: [a, b] },
              "Test started: the next builds put players in a variant",
            )
          }
        >
          Start test
        </Button>
      </div>
      <p className="px-3.5 pt-2 pb-3 text-xs text-faint">
        Players are put in a variant by a stable hash; the runtime applies that preset. Builds made
        from now on carry the test.
      </p>
    </Card>
  );
}

/**
 * Tests (doc 22): split tests of config presets with real players. Each variant's funnel and day-1
 * return as ranges; a winner only when the ranges stop overlapping. The user applies the winner.
 */
export function TestsView({ state }: { state: RetentionState }) {
  const projectId = useProjectId() ?? "";
  const navigate = useApp((s) => s.navigate);
  const results = useMemo(
    () => splitResults(inputOf(state), state.tests as Row[], Date.now()),
    [state],
  );
  const canTest = Object.values(state.presets).some((n) => n && n.length > 0);
  return (
    <div className="grid gap-4">
      {results.length === 0 ? (
        <EmptyState
          art="compass"
          title="Pick a knob and two values to test with real players"
          action={
            canTest ? undefined : (
              <Button variant="primary" onClick={() => navigate("play", ["game"])}>
                Add a preset in Configs
              </Button>
            )
          }
        >
          A split test compares presets of one config (or a preset against the file's own values) on
          real players from playtest builds, and names a winner only when the ranges no longer
          overlap.
        </EmptyState>
      ) : (
        results.map((r) => (
          <Card key={r.id} className="overflow-hidden p-0">
            <CardHead
              title={r.id}
              badge={
                <>
                  <Badge tone={r.status === "running" ? "accent" : "neutral"}>{r.status}</Badge>
                  {r.winner ? <Badge tone="ok">winner: {r.winner}</Badge> : null}
                </>
              }
              description={<span className="font-mono">config:{r.config}</span>}
              actions={
                <>
                  {r.status === "running" ? (
                    <Button
                      size="sm"
                      onClick={() => void splitTest(projectId, { action: "stop", id: r.id })}
                    >
                      Stop
                    </Button>
                  ) : null}
                  {r.winner && r.status !== "applied" ? (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() =>
                        void splitTest(
                          projectId,
                          { action: "apply", id: r.id, variant: r.winner ?? "" },
                          `${r.winner} applied to ${r.config}`,
                        )
                      }
                    >
                      Apply {r.winner}
                    </Button>
                  ) : null}
                  {r.status !== "running" ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void splitTest(projectId, { action: "remove", id: r.id })}
                    >
                      Remove
                    </Button>
                  ) : null}
                </>
              }
            />
            <p className="px-3.5 pt-2.5 text-sm text-muted">{r.says}</p>
            <div className="overflow-x-auto p-1.5">
              <Table
                head={[
                  "Variant",
                  { label: "Players", num: true },
                  ...(r.variants[0]?.points.map((p) => ({ label: p.label, num: true })) ?? []),
                  { label: "Day 1", num: true },
                ]}
              >
                {r.variants.map((v) => (
                  <Tr key={v.name}>
                    <Td fg>{v.name}</Td>
                    <Td num>{v.players}</Td>
                    {v.points.map((p) => (
                      <Td key={p.id} num>
                        {v.players > 0 ? shareText(p.share) : "not measured"}
                      </Td>
                    ))}
                    <Td num>{v.d1 ? shareText(v.d1) : "not measured"}</Td>
                  </Tr>
                ))}
              </Table>
            </div>
          </Card>
        ))
      )}
      {canTest ? <NewTest state={state} /> : null}
    </div>
  );
}
