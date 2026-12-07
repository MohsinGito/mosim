import { useState } from "react";
import { useTabName } from "@/app/gameTabs";
import { CustomPage, pageName } from "@/areas/run/CustomPage";
import { useRetention, useRun } from "@/data/project";
import { AreaHeader, Button, Menu, type MenuItem, Select, Skeleton } from "@/kit";
import { ChevronDown } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { AgentView } from "./AgentView";
import { BeforeAfter } from "./BeforeAfter";
import { type Origin, useAnalysis, useRetentionJob } from "./data";
import { FunnelView } from "./FunnelView";
import { MarkPanel } from "./MarkPanel";
import { Overview } from "./Overview";
import { PlayersView } from "./PlayersView";
import { Setup } from "./Setup";
import { SimulateView } from "./SimulateView";
import { StripsView } from "./StripsView";
import { TestsView } from "./TestsView";

/** The pages behind "More", in the order people reach for them. */
const PAGES = [
  { id: "simulate", label: "Try a change" },
  { id: "players", label: "Player types" },
  { id: "strips", label: "Replays" },
  { id: "tests", label: "A/B tests" },
  { id: "funnel", label: "Steps and levels" },
  { id: "agent", label: "Agent help" },
] as const;

const MARK_TASK =
  "Mark this game for Retention: add retention.step(id) where a new player should get to and retention.level(id).start()/.fail()/.done() on every level attempt, list the ids with player words in .mosim/content/retention/steps.json and levels.json, and add a driver to each level. Behaviour must not change.";

/**
 * Retention (doc 22): one page that says where most players quit and what to do about it, with
 * the deeper tools (try a change, player types, replays, A/B tests, steps, agent help) and the
 * game's own pages behind "More". Every action is 0 tokens until the user asks an agent.
 */
export default function RetentionArea() {
  const state = useRetention();
  const route = useApp((s) => s.route);
  const navigate = useApp((s) => s.navigate);
  const [set, setSet] = useState<string | undefined>(undefined);
  const [origin, setOrigin] = useState<Origin>(undefined);
  const analysis = useAnalysis(state, set, undefined, origin);
  const openJob = useRetentionJob(state);
  const section = useRun()?.sections.find((s) => s.id === "retention");
  const custom = section?.views.filter((v) => v.page) ?? [];
  const at = route.path[0];
  const page = PAGES.find((p) => p.id === at);
  const own = custom.find((p) => p.id === at);
  const mark = () => openJob({ job: "mark", title: "Mark steps", task: MARK_TASK });
  const title = useTabName("retention", "Retention");

  const real = state?.traces.filter((t) => t.origin === "real").length ?? 0;
  const dev = (state?.traces.length ?? 0) - real;
  const items: (MenuItem | "separator")[] = [
    ...PAGES.map((p) => ({ label: p.label, onSelect: () => navigate("retention", [p.id]) })),
    ...(custom.length > 0 ? ["separator" as const] : []),
    ...custom.map((p) => ({
      id: p.id,
      label: pageName(p.id),
      onSelect: () => navigate("retention", [p.id]),
    })),
  ];
  const crumb = page?.label ?? (own ? pageName(own.id) : undefined);
  const header = (
    <AreaHeader
      title={
        crumb ? (
          <button
            type="button"
            className="hover:text-muted"
            onClick={() => navigate("retention", [])}
          >
            {title}
          </button>
        ) : (
          title
        )
      }
      crumb={crumb}
      actions={
        <>
          {!crumb && real > 0 && dev > 0 && analysis ? (
            <Select
              size="sm"
              label="Whose plays"
              value={analysis.measured.origin}
              onChange={(o) => setOrigin(o)}
              options={[
                { value: "real", label: `Real players (${real})` },
                { value: "dev", label: `My plays (${dev})` },
              ]}
            />
          ) : null}
          <Menu
            items={items}
            trigger={
              <Button size="sm">
                More
                <ChevronDown aria-hidden />
              </Button>
            }
          />
        </>
      }
    />
  );

  if (!state || !analysis) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <Skeleton lines={6} className="p-8" />
      </div>
    );
  }

  if (own && section) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <CustomPage section={section} path={own.path} />
      </div>
    );
  }

  // Nothing to measure with yet: no steps or levels, or plays that never reached one.
  const { measured } = analysis;
  const listed = measured.steps.length + measured.levels.length;
  const reached = [...measured.steps, ...measured.levels].some((p) => p.reached > 0);
  const setup = !page && (listed === 0 || (measured.players > 0 && !reached));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-5.5 py-4.5">
        <BeforeAfter state={state} />
        {page ? null : <MarkPanel state={state} />}
        {setup ? (
          <Setup plays={state.traces.length} real={state.real} onMark={mark} />
        ) : at === "funnel" ? (
          <FunnelView state={state} analysis={analysis} set={set} onMark={mark} />
        ) : at === "strips" ? (
          <StripsView state={state} />
        ) : at === "tests" ? (
          <TestsView state={state} />
        ) : at === "players" ? (
          <PlayersView state={state} openJob={openJob} />
        ) : at === "simulate" ? (
          <SimulateView state={state} analysis={analysis} set={set} onSet={setSet} />
        ) : at === "agent" ? (
          <AgentView state={state} />
        ) : (
          <Overview state={state} analysis={analysis} openJob={openJob} />
        )}
      </div>
    </div>
  );
}
