import { useState } from "react";
import { dragRef } from "@/data/attach";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { GameDetail } from "@/generated/GameDetail";
import type { Source } from "@/generated/Source";
import { Button, Segmented } from "@/kit";
import { ArrowLeft, ArrowRight, Sparkles } from "@/kit/icons";
import { plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { ReferenceThumb } from "../characters/reference/ReferenceThumb";
import { ReferenceView } from "../characters/reference/ReferenceView";
import { NotMeasured, SectionTitle } from "./parts";
import { gameRef, tellStudy } from "./StudyArea";

/**
 * Characters: every character tools pulled from the game's own skeletons, with its moves timed,
 * its parts counted and the study's name for it. "Use as a guide" opens it in Animation.
 */
export function Characters({ game, detail }: { game: Source; detail: GameDetail }) {
  const project = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const rigs = useRpc("anim.references", project ? { project } : null);
  const [role, setRole] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const all = detail.characters;
  const roles = [...new Set(all.map((c) => c.role).filter((r): r is string => Boolean(r)))];
  const shown = all.filter((c) => role === "all" || c.role === role);
  const rig = (name: string) => rigs.data?.find((r) => r.source === game.id && r.name === name);
  const picked = all.find((c) => c.rig === open);
  const playing = picked ? rig(picked.rig) : undefined;

  if (all.length === 0) {
    return (
      <div className="mx-auto grid w-full max-w-[1120px] gap-3 px-7 py-6">
        <SectionTitle title="Characters" />
        <p className="text-sm text-muted">
          No characters yet: <NotMeasured />. They come out of the game's own picture sheets and
          skeletons once its app is taken apart.
        </p>
        <Button
          size="sm"
          variant="outline"
          icon={Sparkles}
          className="justify-self-start"
          onClick={() =>
            void tellStudy(
              project,
              `Pull the characters out of ${gameRef(game)}: its skeletons and picture sheets, with their moves, and name each in \`characters.json\`.`,
            )
          }
        >
          Pull out its characters
        </Button>
      </div>
    );
  }

  if (picked && playing) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={() => setOpen(null)}>
            All characters
          </Button>
          <h2 className="min-w-0 flex-1 truncate text-md font-semibold capitalize">
            {picked.name}
          </h2>
          <Button
            size="sm"
            variant="primary"
            icon={ArrowRight}
            onClick={() => navigate("characters", ["_ref", game.id, picked.rig])}
          >
            Use as a guide
          </Button>
        </div>
        <ReferenceView key={playing.json} reference={playing} />
      </div>
    );
  }

  return (
    <div className="mx-auto grid w-full max-w-[1120px] gap-4 px-7 py-6">
      <div className="flex flex-wrap items-center gap-3">
        <SectionTitle
          title="Characters"
          note={`Pulled from the game's own skeletons. ${all.length} found.`}
        />
        <span className="flex-1" />
        {roles.length > 0 ? (
          <Segmented
            size="sm"
            label="Which characters"
            value={role}
            onChange={setRole}
            options={[
              { value: "all", label: "All" },
              ...roles.map((r) => ({ value: r, label: r[0]?.toUpperCase() + r.slice(1) })),
            ]}
          />
        ) : null}
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] content-start gap-3">
        {shown.map((c) => {
          const r = rig(c.rig);
          return (
            <button
              key={c.rig}
              type="button"
              {...dragRef(`file:${c.json.slice(0, c.json.lastIndexOf("/"))}`, c.name)}
              aria-disabled={!r}
              onClick={() => r && setOpen(c.rig)}
              className="grid gap-1.5 rounded-[var(--radius-card)] border border-line p-2 text-left transition-colors hover:bg-surface-2 aria-disabled:cursor-default aria-disabled:hover:bg-transparent"
            >
              <span className="relative grid aspect-square place-items-center overflow-hidden rounded-[var(--radius-control)] bg-bg-2">
                {r ? <ReferenceThumb rig={r} /> : null}
              </span>
              <span className="truncate text-sm text-fg capitalize">{c.name}</span>
              <span className="text-2xs text-faint">{plural(c.moves.length, "move")}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
