import { useEffect, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { Release } from "@/generated/Release";
import { Button, Card, Section, Status, Textarea } from "@/kit";
import { Check, Circle, CircleCheck, Gamepad2, Gauge, Send, SquarePen } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { usePlay } from "@/stores/play";
import { shipVersion, versionLabel, whatsNew } from "./model";
import { PanelHeader, showPlanner } from "./Panels";

/**
 * The Ship node opened (doc 23): exit lines (ticked), play it,
 * the notes, then Ship: the version is set and Build opens with the notes filled in. The user
 * signs and publishes there.
 */
export function ShipPanel({
  release,
  releases,
  onClose,
}: {
  release: Release;
  releases: Release[];
  onClose: () => void;
}) {
  const navigate = useApp((s) => s.navigate);
  const projectId = useProjectId();
  const [busy, setBusy] = useState<string | null>(null);
  const next = releases
    .slice(releases.findIndex((r) => r.id === release.id) + 1)
    .find((r) => r.status !== "shipped");
  const open = release.tasks.filter((t) => t.status !== "done").length;

  const act = async (name: string, f: () => Promise<unknown>) => {
    setBusy(name);
    try {
      await f();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const ship = () =>
    act("ship", async () => {
      if (!projectId) return;
      await rpc("release.update", {
        project: projectId,
        id: release.id,
        patch: { version: shipVersion(release.version), status: "shipping" },
      });
      navigate("build");
    });
  const markShipped = () =>
    act("shipped", async () => {
      if (!projectId) return;
      await rpc("release.ship", { project: projectId, id: release.id });
      toast.success(`${versionLabel(release)} shipped`);
    });
  const startNext = () =>
    act("next", async () => {
      if (!projectId || !next) return;
      const planner = await rpc("release.plan", { project: projectId, id: next.id });
      navigate("releases", [next.id], { node: "release" });
      showPlanner(projectId, next.id, planner);
    });

  const done = release.status === "shipped";
  return (
    <>
      <PanelHeader
        eyebrow={
          <>
            <span className="font-mono">{versionLabel(release)}</span>
            <Status word={release.status} />
          </>
        }
        title={done ? "Shipped" : "Ship"}
        onClose={onClose}
      >
        {open > 0 && !done ? (
          <p className="text-sm text-warn">
            {open} task{open === 1 ? "" : "s"} open. You can still ship; they stay on the Board.
          </p>
        ) : null}
      </PanelHeader>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-6 overflow-auto px-5 py-5">
        <ExitLines release={release} />
        <Section title="Play it">
          <div className="flex flex-wrap gap-2">
            <Button icon={Gamepad2} onClick={() => navigate("play")}>
              Play
            </Button>
            <Button
              variant="ghost"
              icon={Gauge}
              onClick={() => {
                usePlay.getState().setSide("scenarios");
                navigate("play", ["game"]);
              }}
            >
              Scenarios
            </Button>
            <Button
              variant="ghost"
              icon={SquarePen}
              onClick={() => {
                usePlay.getState().setSide("settings");
                navigate("play", ["game"]);
              }}
            >
              Settings
            </Button>
          </div>
        </Section>
        <Notes release={release} />
        <Section
          title={release.status === "shipped" ? "Shipped" : "Ship"}
          description={
            release.status === "shipped"
              ? `${versionLabel(release)} shipped${release.shipped ? ` on ${release.shipped}` : ""}.`
              : release.kind === "content"
                ? "A content release changes configs and content only; no new build or store review."
                : `Sets the version to ${shipVersion(release.version)} and opens Build with the notes filled in. You sign and publish there.`
          }
        >
          <div className="flex flex-wrap items-center gap-2">
            {release.status !== "shipped" && release.kind === "client" ? (
              <Button
                variant="primary"
                icon={Send}
                loading={busy === "ship"}
                onClick={() => void ship()}
              >
                Ship {versionLabel({ version: shipVersion(release.version) })}
              </Button>
            ) : null}
            {release.status !== "shipped" ? (
              <Button
                variant={release.kind === "content" ? "primary" : "ghost"}
                icon={Check}
                loading={busy === "shipped"}
                onClick={() => void markShipped()}
              >
                Mark shipped
              </Button>
            ) : null}
            {release.status === "shipped" && next ? (
              <Button variant="iris" loading={busy === "next"} onClick={() => void startNext()}>
                Start {versionLabel(next)}
              </Button>
            ) : null}
          </div>
        </Section>
      </div>
    </>
  );
}

function ExitLines({ release }: { release: Release }) {
  const projectId = useProjectId();
  const tick = async (n: number, done: boolean) => {
    if (!projectId) return;
    try {
      await rpc("release.exit.tick", {
        project: projectId,
        id: release.id,
        item: n,
        done,
        evidence: "",
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Section title="Exit lines" description="What must be true to ship. Tick each one when it is.">
      {release.exit.length === 0 ? (
        <p className="text-sm text-faint">
          No exit lines. The release plan writes them; Plan again to add some.
        </p>
      ) : (
        <Card className="grid divide-y divide-line">
          {release.exit.map((e, i) => {
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines are numbered by position
              <div key={`${i}-${e.text}`} className="flex gap-2.5 px-3 py-2.5">
                <button
                  type="button"
                  aria-label={e.done ? "Untick" : "Tick"}
                  onClick={() => void tick(i + 1, !e.done)}
                  className="mt-0.5 shrink-0"
                >
                  {e.done ? (
                    <CircleCheck className="size-4 text-ok" />
                  ) : (
                    <Circle className="size-4 text-faint hover:text-muted" />
                  )}
                </button>
                <div className="grid min-w-0 gap-0.5">
                  <span className={cn("text-base", e.done ? "text-muted" : "text-fg")}>
                    {e.text}
                  </span>
                  <span className="font-mono text-xs text-faint">
                    {e.doneWhen ? `done when: ${e.doneWhen}` : "ticked by you"}
                    {" · "}
                    {e.evidence ? `evidence: ${e.evidence}` : "not measured"}
                  </span>
                </div>
              </div>
            );
          })}
        </Card>
      )}
    </Section>
  );
}

/** "What's new", drafted from the release's features; the user edits it. */
function Notes({ release }: { release: Release }) {
  const projectId = useProjectId();
  const draft = release.notes || whatsNew(release);
  const [text, setText] = useState(draft);
  useEffect(() => setText(draft), [draft]);
  const save = async () => {
    if (!projectId) return;
    try {
      await rpc("release.update", { project: projectId, id: release.id, patch: { notes: text } });
      toast.success("Notes saved");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Section
      title="What's new"
      description={
        release.notes ? "Saved in the release." : "Drafted from the done features. Edit and save."
      }
      actions={
        text !== release.notes ? (
          <Button size="sm" variant="ghost" onClick={() => void save()}>
            Save
          </Button>
        ) : null
      }
    >
      <Textarea
        rows={5}
        value={text}
        placeholder="Nothing is done yet; the notes fill in as features finish."
        onChange={(e) => setText(e.target.value)}
      />
    </Section>
  );
}
