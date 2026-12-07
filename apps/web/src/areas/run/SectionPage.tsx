import { useState } from "react";
import { useTabName } from "@/app/gameTabs";
import { useRun, useSections } from "@/data/project";
import { runJob } from "@/dock/ask";
import type { RunSection } from "@/generated/RunSection";
import { AreaHeader, Badge, Button, Card, EmptyState, Segmented, Skeleton } from "@/kit";
import { Sparkles } from "@/kit/icons";
import { ActionDialog, type ActionRequest } from "./ActionDialog";
import { CustomPage, pageName } from "./CustomPage";
import { JobButton } from "./JobButton";
import { ViewPage, WidgetCard } from "./ViewPage";

/**
 * A Run section (doc 09): its views as tabs along the top, plus the config the game reads
 * (Live ops).
 * `path` is the area's route below the section; `go` navigates within it.
 */
export function SectionPage({
  sectionId,
  path,
  go,
  configs = false,
}: {
  sectionId: string;
  path: string[];
  go: (path: string[]) => void;
  configs?: boolean;
}) {
  const run = useRun();
  const sections = useSections();
  const section = run?.sections.find((s) => s.id === sectionId);
  const title = useTabName(sectionId, section?.name ?? sectionId);
  const manifest = sections?.find((s) => s.id === sectionId);

  if (!run) return <Skeleton lines={6} className="p-8" />;
  if (!section) {
    return (
      <EmptyState art="signal" title={`No section ${sectionId}`}>
        It may have been removed.
      </EmptyState>
    );
  }
  const views = section.views;
  const configList = configs ? run.configs : [];
  const [page = views[0]?.id ?? "config", sub] = path;
  const jobs = manifest
    ? Object.entries(manifest.jobs).flatMap(([id, spec]) => (spec ? [[id, spec] as const] : []))
    : [];
  const setup = jobs.find(([id]) => id === "setup");
  const addView = jobs.find(([id]) => id === "create" || id === "view");
  const nothing = views.length === 0 && configList.length === 0;

  return (
    <>
      <AreaHeader
        title={title}
        tabs={
          nothing ? null : (
            <Segmented<string>
              value={page === "config" ? `config:${sub ?? configList[0]?.id}` : page}
              onChange={(t) => go(t.startsWith("config:") ? ["config", t.slice(7)] : [t])}
              options={[
                ...views.map((v) => ({
                  value: v.id,
                  label: v.problems.length ? (
                    <>
                      {viewName(v) ?? v.id}
                      <Badge tone="bad">{v.problems.length}</Badge>
                    </>
                  ) : (
                    (viewName(v) ?? v.id)
                  ),
                })),
                ...configList.map((c) => ({ value: `config:${c.id}`, label: c.title ?? c.id })),
              ]}
              label={`${title} view`}
            />
          )
        }
      />
      {!run.runtime && section.adapter.exists ? (
        <p className="border-b border-line bg-[color-mix(in_srgb,var(--warn)_10%,transparent)] px-4 py-2 text-sm text-warn">
          Install Node 22.15+ (or Bun) to run {section.adapter.path}; until then the views can't
          load their data.
        </p>
      ) : null}
      {nothing ? (
        <EmptyState
          art="signal"
          title={`${title} isn't set up yet`}
          action={
            setup ? (
              <JobButton
                section={section.id}
                job={setup[0]}
                title={`${setup[1].name} ${section.name.toLowerCase()}`}
              >
                {setup[1].name}
              </JobButton>
            ) : addView ? (
              <Button
                variant="iris"
                onClick={() =>
                  void runJob({
                    section: section.id,
                    job: addView[0],
                    title: addView[1].name,
                    task: "",
                    ask: "What should the first view show?",
                  })
                }
              >
                <Sparkles /> {addView[1].name}
              </Button>
            ) : undefined
          }
        >
          {section.description}
        </EmptyState>
      ) : (
        <div className="flex min-h-0 flex-1">
          {views.some((v) => v.id === page && (v.page || (v.spec && v.problems.length === 0))) ? (
            <Page page={page} sub={sub} section={section} configs={configList} />
          ) : (
            <div className="min-h-0 flex-1 overflow-auto bg-bg-2">
              <div className="mx-auto grid max-w-[1260px] px-7 pt-8 pb-16">
                <Page page={page} sub={sub} section={section} configs={configList} />
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** A view's name: its spec's title, or a page's file name in words. */
function viewName(v: RunSection["views"][number] | undefined): string | undefined {
  return v ? (v.spec?.title ?? (v.page ? pageName(v.id) : undefined)) : undefined;
}

function Page({
  page,
  sub,
  section,
  configs,
}: {
  page: string;
  sub: string | undefined;
  section: RunSection;
  configs: { id: string; path: string; title?: string }[];
}) {
  const [action, setAction] = useState<ActionRequest | null>(null);
  if (page === "config") {
    const config = configs.find((c) => c.id === sub) ?? configs[0];
    if (!config) return null;
    return (
      <div className="grid max-w-[900px] gap-4">
        <h2 className="text-lg font-semibold tracking-[-0.01em]">{config.title ?? config.id}</h2>
        <p className="text-sm text-muted">
          <code className="font-mono">{config.path}</code> ships with the game, which reads it at
          runtime. Edits are checked against its schema and can be undone.
        </p>
        <WidgetCard
          section={section}
          name={config.id}
          widget={{ type: "form", file: config.path }}
          refresh={0}
          nonce={0}
          onAction={setAction}
        />
        <ActionDialog request={action} onClose={() => setAction(null)} />
      </div>
    );
  }
  const entry = section.views.find((v) => v.id === page);
  if (!entry) return null;
  if (entry.page) return <CustomPage section={section} path={entry.path} />;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {entry.problems.length ? (
        <Card className="grid gap-1 border-[color-mix(in_srgb,var(--bad)_40%,transparent)]">
          <span className="text-sm font-medium text-bad">{entry.path} has problems</span>
          {entry.problems.map((p) => (
            <span key={p} className="text-xs text-muted">
              {p}
            </span>
          ))}
        </Card>
      ) : null}
      {entry.spec ? <ViewPage section={section} view={entry.spec} /> : null}
    </div>
  );
}
