import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useDirection, useProjectId } from "@/data/project";
import type { Brought } from "@/generated/Brought";
import type { DirectionCard } from "@/generated/DirectionCard";
import type { DirectionState } from "@/generated/DirectionState";
import type { RecipeState } from "@/generated/RecipeState";
import {
  AreaBar,
  Button,
  Dialog,
  EmptyState,
  IconButton,
  Input,
  Menu,
  SearchInput,
  Segmented,
  Skeleton,
} from "@/kit";
import { FileText, Plus, X } from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn, plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { DirectionDoc } from "./DirectionDoc";
import { CLIP, directionCards, effortLabel, needs, olderCount, recipePicture } from "./recipes";
import { BringBar, DirectionsTop } from "./Top";

/** Tiles each direction shows on All. */
const ON_ALL = 4;
const ALL = "all";
/** Directions a game adds when it needs them, with the card id they keep. */
const OPTIONAL = [
  { id: "audio", label: "Sound" },
  { id: "writing", label: "Writing" },
];

/**
 * Design › Directions (`#/design`, `#/design/<direction>`): the directions as tabs with their
 * recipes as tiles, a direction's few lines and the questions waiting on it.
 */
export function Directions({ dir }: { dir: string | undefined }) {
  const state = useDirection();
  const navigate = useApp((s) => s.navigate);
  const [query, setQuery] = useState("");
  const [docOpen, setDocOpen] = useState(false);
  const cards = directionCards(state);
  const card = cards.find((c) => c.id === dir);
  const recipes = state?.recipes ?? [];
  const find = query.trim().toLowerCase();
  const shown = (id: string) =>
    recipes.filter(
      (r) =>
        r.info.recipe.direction === id &&
        (!find || `${r.info.recipe.name} ${r.info.recipe.words}`.toLowerCase().includes(find)),
    );
  const waiting = (id: string) =>
    (state?.questions ?? []).some((q) => q.direction === id) ||
    (state?.proposals ?? []).some((p) => p.card === id);
  const tab = card?.id ?? ALL;

  return (
    <>
      <DirectionsTop
        actions={
          card ? (
            <Button size="sm" icon={FileText} onClick={() => setDocOpen(true)}>
              Open doc
            </Button>
          ) : undefined
        }
      />
      {card ? (
        <DirectionDoc
          card={card}
          skill={state?.skills.find((s) => s.card === card.id)?.text}
          open={docOpen}
          onOpenChange={setDocOpen}
        />
      ) : null}
      <AreaBar
        search={
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Find a recipe"
            className="w-52"
          />
        }
        tabs={
          <span className="flex items-center gap-2">
            <Segmented<string>
              size="sm"
              label="Directions"
              value={tab}
              onChange={(id) => navigate("directions", id === ALL ? [] : [id])}
              options={[
                { value: ALL, label: counted("All", recipes.length) },
                ...cards.map((c) => ({
                  value: c.id,
                  label: (
                    <>
                      {c.title}
                      {waiting(c.id) ? (
                        <span
                          role="img"
                          aria-label="Waiting for you"
                          className="size-1.5 rounded-full bg-warn"
                        />
                      ) : null}
                      <Count n={shown(c.id).length} />
                    </>
                  ),
                })),
              ]}
            />
            <AddDirection cards={cards} />
          </span>
        }
      />
      <main className="min-h-0 min-w-0 flex-1 overflow-auto">
        <div className="mx-auto grid w-full max-w-[1120px] gap-6 px-7 pt-5 pb-10">
          {!state ? (
            <Skeleton lines={6} />
          ) : card ? (
            <>
              <Questions state={state} only={card.id} />
              <Goldens state={state} card={card.id} />
              <RecipeGrid state={state} recipes={shown(card.id)} empty={!find} />
            </>
          ) : (
            <>
              <Questions state={state} />
              {cards.map((c) => {
                const own = shown(c.id);
                if (own.length === 0) return null;
                return (
                  <section key={c.id} className="grid gap-3">
                    <h2 className="flex items-baseline gap-2 text-sm font-semibold">
                      {c.title} <Count n={own.length} />
                      <button
                        type="button"
                        className="ml-auto text-xs font-medium text-muted hover:text-fg"
                        onClick={() => navigate("directions", [c.id])}
                      >
                        Open {c.title}
                      </button>
                    </h2>
                    <RecipeGrid state={state} recipes={own.slice(0, ON_ALL)} empty={false} />
                  </section>
                );
              })}
              {recipes.length === 0 ? (
                <EmptyState art="compass" title="No recipes yet">
                  Bring a clip, a picture or a thought, and the agent turns it into recipes every
                  agent follows.
                </EmptyState>
              ) : null}
            </>
          )}
          {state?.unreadable.map((u) => (
            <p key={u.path} className="text-xs text-faint">
              Can't read {u.path}: {u.error}
            </p>
          ))}
        </div>
      </main>
      <BringBar placeholder="Drop a clip, a picture or a link, or tell the agent how the game should look and feel…" />
    </>
  );
}

function Count({ n }: { n: number }) {
  return n ? <span className="text-faint tabular-nums">{n}</span> : null;
}

function counted(label: string, n: number): ReactNode {
  return (
    <>
      {label}
      <Count n={n} />
    </>
  );
}

/** + after the tabs: Sound or Writing when the game hasn't got them, or a new direction. */
function AddDirection({ cards }: { cards: DirectionCard[] }) {
  const project = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const create = async (id: string, title: string) => {
    if (!project) return;
    try {
      await rpc("direction.card.save", {
        project,
        card: id,
        text: `---\ncard: ${id}\n---\n# ${title}\n`,
      });
      navigate("directions", [id]);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (
    <>
      <Menu
        align="start"
        trigger={<IconButton icon={Plus} label="Add a direction" />}
        items={[
          ...OPTIONAL.filter((o) => !cards.some((c) => c.id === o.id)).map((o) => ({
            label: o.label,
            onSelect: () => void create(o.id, o.label),
          })),
          { label: "A new direction…", onSelect: () => setNaming(true) },
        ]}
      />
      <Dialog
        open={naming}
        onOpenChange={setNaming}
        title="A new direction"
        footer={
          <Button
            variant="primary"
            disabled={!slug || cards.some((c) => c.id === slug)}
            onClick={() => {
              setNaming(false);
              setName("");
              void create(slug, name.trim());
            }}
          >
            Add
          </Button>
        }
      >
        <div className="p-4">
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Levels, Story, Camera…"
          />
        </div>
      </Dialog>
    </>
  );
}

/**
 * What's waiting for the user: questions agents put on recipe boards (answered here or on the
 * board, the same item) and learned lines to keep or skip. One slim row that opens.
 */
function Questions({ state, only }: { state: DirectionState; only?: string }) {
  const project = useProjectId();
  const [open, setOpen] = useState(false);
  const questions = state.questions.filter((q) => !only || q.direction === only);
  const proposals = state.proposals.filter((p) => !only || p.card === only);
  const count = questions.length + proposals.length;
  if (count === 0) return null;
  const recipeName = (key: string) =>
    state.recipes.find((r) => r.info.key === key)?.info.recipe.name ?? key;
  const cardTitle = (id: string) => state.cards.find((c) => c.id === id)?.title ?? id;
  const first = questions[0]?.item.text ?? proposals[0]?.text ?? "";
  const run = (p: Promise<unknown>) => p.catch((e: Error) => toast.error(e.message));

  return (
    <section className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm"
      >
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warn" />
        <b className="shrink-0 font-semibold">{plural(count, "question")} for you</b>
        <span className="min-w-0 flex-1 truncate text-muted">{open ? "" : first}</span>
        <span className="text-xs text-muted">{open ? "Hide" : "Answer"}</span>
      </button>
      {open ? (
        <div className="divide-y divide-line border-t border-line">
          {questions.map((q) => (
            <Row
              key={`${q.board}/${q.item.id}`}
              text={q.item.text ?? ""}
              from={`On ${recipeName(q.recipe)}`}
            >
              {(q.item.answers ?? []).map((a, i) => (
                <Button
                  key={a}
                  size="sm"
                  variant={i === 0 ? "primary" : "default"}
                  onClick={() =>
                    project &&
                    void run(
                      rpc("board.write", {
                        project,
                        board: q.board,
                        item: { ...q.item, answer: a },
                      }),
                    )
                  }
                >
                  {a}
                </Button>
              ))}
            </Row>
          ))}
          {proposals.map((p) => (
            <Row key={p.id} text={p.text} from={`A line for ${cardTitle(p.card)}`}>
              <Button
                size="sm"
                variant="primary"
                onClick={() => project && void run(rpc("direction.accept", { project, id: p.id }))}
              >
                Keep
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => project && void run(rpc("direction.reject", { project, id: p.id }))}
              >
                Skip
              </Button>
            </Row>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function Row({ text, from, children }: { text: string; from: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3.5 px-3.5 py-2.5">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="text-sm text-fg">{text}</span>
        <span className="text-xs text-faint">{from}</span>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-1.5">{children}</div>
    </div>
  );
}

/** The game's starred examples for this direction: "this is it". */
function Goldens({ state, card }: { state: DirectionState; card: string }) {
  const project = useProjectId();
  const listed = state.goldens.filter((g) => g.card === card);
  const own = state.cards.find((c) => c.id === card)?.goldens ?? [];
  const all = [
    ...listed,
    ...own.filter((r) => !listed.some((g) => g.ref === r)).map((ref) => ({ ref })),
  ];
  if (all.length === 0) return null;
  return (
    <section className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-faint">This is it:</span>
      {all.map((g) => (
        <span
          key={g.ref}
          className="flex h-6 items-center gap-1 rounded-full border border-line-2 pr-1 pl-2.5 text-fg"
        >
          <span className="font-mono">{g.ref}</span>
          <button
            type="button"
            aria-label={`Unstar ${g.ref}`}
            className="grid size-4 place-items-center rounded-full text-faint hover:text-fg"
            onClick={() => project && void rpc("direction.golden.remove", { project, ref: g.ref })}
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
    </section>
  );
}

function RecipeGrid({
  state,
  recipes,
  empty,
}: {
  state: DirectionState;
  recipes: RecipeState[];
  /** Say so when there are none. */
  empty: boolean;
}) {
  if (recipes.length === 0)
    return empty ? (
      <p className="text-center text-sm text-faint">
        No recipes here yet. Bring a clip, a picture or a thought, and the agent turns it into
        recipes.
      </p>
    ) : null;
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3.5">
      {recipes.map((r) => (
        <RecipeTile key={r.info.key} recipe={r} brought={state.brought} />
      ))}
    </div>
  );
}

function RecipeTile({ recipe, brought }: { recipe: RecipeState; brought: Brought[] }) {
  const navigate = useApp((s) => s.navigate);
  const project = useProjectId();
  const r = recipe.info.recipe;
  const note = needs(recipe);
  const picture = recipePicture(recipe, brought);
  const line = [effortLabel(r.effort), note].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      // Dragged into an agent chat, the recipe goes in as itself.
      {...dragRef(`recipe:${recipe.info.key}`, r.name)}
      onClick={() => navigate("directions", recipe.info.key.split("/"))}
      className="flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface text-left transition-colors duration-[var(--dur-fast)] hover:border-line-2"
    >
      <div className="relative aspect-[16/10] overflow-hidden bg-bg-2">
        {picture && project && CLIP.test(picture) ? (
          <video
            src={`${fileUrl(project, picture)}#t=0.05`}
            preload="metadata"
            muted
            playsInline
            className="size-full object-cover"
          />
        ) : picture && project ? (
          <img
            src={fileUrl(project, picture)}
            alt=""
            draggable={false}
            className="size-full object-cover"
          />
        ) : (
          <StepBars recipe={recipe} />
        )}
      </div>
      <div className="grid gap-0.5 px-3 pt-2 pb-2.5">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-fg">
          <span className="truncate">{r.name}</span>
          {olderCount(recipe) > 0 ? (
            <span
              role="img"
              aria-label="Moments are older than this recipe"
              className="size-1.5 shrink-0 rounded-full bg-warn"
            />
          ) : null}
        </span>
        <span className={cn("truncate text-xs", note ? "text-warn" : "text-faint")}>
          {line || " "}
        </span>
      </div>
    </button>
  );
}

/** A recipe's steps as thin bars over time, one lane per target: its tile's picture. */
function StepBars({ recipe }: { recipe: RecipeState }) {
  const steps = recipe.info.recipe.steps;
  if (steps.length === 0) return null;
  const end = Math.max(1, ...steps.map((s) => (s.t ?? 0) + (s.duration ?? 80)));
  const lanes = [...new Set(steps.map((s) => s.target))];
  return (
    <div aria-hidden className="absolute inset-x-[6%] inset-y-[18%]">
      {steps.map((s) => {
        const lane = lanes.indexOf(s.target);
        return (
          <span
            key={s.id}
            className={cn(
              "absolute h-1 rounded-full",
              recipe.notBuilt.includes(s.id)
                ? "border border-dashed border-warn"
                : s.source === "user"
                  ? "bg-accent"
                  : s.source === "guess"
                    ? "bg-faint"
                    : "bg-iris",
            )}
            style={{
              left: `${((s.t ?? 0) / end) * 100}%`,
              width: `${Math.max(3, ((s.duration ?? 80) / end) * 100)}%`,
              top: `${(lane / Math.max(1, lanes.length - 1 || 1)) * 100}%`,
            }}
          />
        );
      })}
    </div>
  );
}
