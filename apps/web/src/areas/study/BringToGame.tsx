import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { GameDetail } from "@/generated/GameDetail";
import type { GameXray } from "@/generated/GameXray";
import type { Pick } from "@/generated/Pick";
import type { Source } from "@/generated/Source";
import { Button, Segmented } from "@/kit";
import { Send } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { AREAS, areaName } from "./model";
import { NotMeasured } from "./parts";

const PICKS = [
  { value: "skip", label: "Skip", hint: "Leave it out" },
  { value: "idea", label: "Idea", hint: "Learn from it, make your own" },
  { value: "copy", label: "Copy", hint: "Take its exact numbers and art" },
] as const;

/**
 * Bring to my game: one row per area with Skip / Idea / Copy. Copied areas list the user's tweaks;
 * the list on the side shows what comes in, and Bring them in applies it (tools copy the exact
 * numbers and timings; ideas go to Design).
 */
export function BringToGame({
  game,
  detail,
  xray,
}: {
  game: Source;
  detail: GameDetail;
  xray: GameXray | undefined;
}) {
  const project = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const rows = AREAS.map((a) => ({
    ...a,
    row: detail.picks.find((p) => p.area === a.id),
    x: xray?.areas.find((y) => y.id === a.id),
  }));
  const coming = rows.filter((r) => r.row?.pick === "copy" || r.row?.pick === "idea");

  const pick = async (area: string, value: Pick) => {
    if (!project) return;
    try {
      const next = await rpc("intake.pick", { project, source: game.id, area, pick: value });
      client.setQueryData(["intake.game", { project, source: game.id }], next);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const bring = async () => {
    if (!project) return;
    setBusy(true);
    try {
      const out = await rpc("intake.bring", { project, source: game.id });
      for (const p of out.problems.slice(0, 3)) toast.error(p);
      const parts = [
        out.written.length ? `${out.written.length} files copied exactly` : "",
        out.ideas.length || out.waiting.length
          ? `${out.ideas.length + out.waiting.length} parts go to Design`
          : "",
      ].filter(Boolean);
      toast.success(parts.join(" · ") || "Nothing picked yet", {
        ...(out.ideas.length || out.waiting.length
          ? { action: { label: "Open Design", onClick: () => navigate("design", []) } }
          : {}),
      });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto grid w-full max-w-[1120px] gap-5 px-7 py-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="grid content-start gap-4">
        <header className="grid gap-1">
          <h2 className="text-lg font-semibold">What do you want from {game.name}?</h2>
          <p className="text-sm text-muted">
            Pick one for each part: skip it, take the idea, or copy it exactly. You can change it
            any time.
          </p>
        </header>
        <div className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface">
          {rows.map(({ id, name, row, x }) => (
            <div key={id} className="grid gap-1.5 border-b border-line px-4 py-3 last:border-b-0">
              <div className="flex items-center gap-3">
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <b className="text-sm">{name}</b>
                  <span className="truncate text-xs text-muted">
                    {x?.summary ?? x?.facts[0]?.text ?? <NotMeasured>not learned yet</NotMeasured>}
                  </span>
                </div>
                <Segmented<Pick>
                  size="sm"
                  label={`${name}: what to take`}
                  value={row?.pick ?? ("" as Pick)}
                  onChange={(v) => void pick(id, v)}
                  options={PICKS}
                />
              </div>
              {row?.pick === "copy" ? (
                <div className="grid gap-0.5 text-xs text-muted">
                  {row.files.length === 0 && row.moments === 0 ? (
                    <span className="text-faint">
                      Nothing mapped yet: Design brings it in with the study's numbers.
                    </span>
                  ) : null}
                  {row.files.map((f) => (
                    <span key={f}>→ {f}</span>
                  ))}
                  {row.moments ? <span>→ {row.moments} feel moments, timed exactly</span> : null}
                  {row.tweaks.map((t) => (
                    <span key={t} className="text-fg">
                      Tweak: {t}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </div>
      <aside className="grid content-start gap-3 self-start rounded-[var(--radius-card)] border border-line bg-surface p-4">
        <header className="flex items-center">
          <b className="flex-1 text-sm">Coming to your game</b>
          <span className="text-xs text-faint">{coming.length} parts</span>
        </header>
        {coming.length === 0 ? (
          <p className="text-sm text-faint">Nothing picked yet.</p>
        ) : (
          <ul className="grid gap-1.5 text-sm">
            {coming.map((r) => (
              <li key={r.id} className="flex items-center gap-2">
                <span className="flex-1">{areaName(r.id)}</span>
                <span className="text-xs text-muted">
                  {r.row?.pick === "copy" ? "Copy" : "Idea"}
                </span>
              </li>
            ))}
          </ul>
        )}
        <Button
          variant="primary"
          icon={Send}
          loading={busy}
          disabled={coming.length === 0}
          onClick={() => void bring()}
        >
          Bring them in
        </Button>
        <span className="text-center text-2xs text-faint">
          Copied numbers stay exactly the game's. Mosim checks them again after.
        </span>
      </aside>
    </div>
  );
}
