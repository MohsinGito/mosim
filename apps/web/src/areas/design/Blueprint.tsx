import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useBlueprint, useDirection, useDocs, useProjectId, useReleases } from "@/data/project";
import { askMosim } from "@/dock/ask";
import type { BlueprintDoc } from "@/generated/BlueprintDoc";
import type { BlueprintState } from "@/generated/BlueprintState";
import type { DirectionCard } from "@/generated/DirectionCard";
import type { TaskStatus } from "@/generated/TaskStatus";
import {
  AreaBar,
  Button,
  Dialog,
  EmptyState,
  Input,
  Markdown,
  SearchInput,
  Segmented,
  Skeleton,
} from "@/kit";
import { FileText, LayoutGrid, Mic, Plus } from "@/kit/icons";
import { fileUrl, previewUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { NewDot, NewMark, useAnyNew } from "@/news";
import { useApp } from "@/stores/app";
import { CardEdit } from "../directions/CardEdit";
import { BringBar } from "../directions/Top";
import { versionLabel } from "../releases/model";
import { DesignTop } from "./DesignArea";
import { DocSearch } from "./DocSearch";

const OVERVIEW = "overview";
const RULES = "rules";
/** A folder's key in the route: loose docs have none. */
const LOOSE = "game";

const STATE: Record<TaskStatus, { word: string; tone: string }> = {
  todo: { word: "Not started", tone: "bg-faint" },
  building: { word: "Building", tone: "bg-iris" },
  review: { word: "Waiting for your review", tone: "bg-warn" },
  done: { word: "Built", tone: "bg-accent" },
};

export function interview() {
  askMosim({
    section: "game",
    job: "interview",
    title: "Interview me",
    task: "Ask me short questions, one at a time, from the question bank. Draft docs/brief.md and the GDD sections from my answers; leave them as draft.",
    ask: "Anything to start from? (a one-line pitch, a reference game, what you already know)",
  });
}

/**
 * Design (`#/design`, `…/<folder>`, `…/rules`): everything the game is, read
 * from its `docs/` as they are. Overview, one tab per docs folder, and the rules every agent reads.
 */
export function Blueprint({ tab }: { tab: string | undefined }) {
  const blueprint = useBlueprint();
  const direction = useDirection();
  const docs = useDocs();
  const navigate = useApp((s) => s.navigate);
  const [query, setQuery] = useState("");
  const rules = (direction?.cards ?? []).filter((c) => c.rule);
  const folders = blueprint?.folders ?? [];
  const keyOf = (k: string) => k || LOOSE;
  const current = tab ?? OVERVIEW;
  const folder = folders.find((f) => keyOf(f.key) === current);
  const find = query.trim();

  if (!blueprint || !docs)
    return (
      <>
        <DesignTop />
        <Skeleton lines={6} className="p-8" />
      </>
    );

  return (
    <>
      <DesignTop />
      <AreaBar
        search={
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Find anything"
            className="w-52"
          />
        }
        tabs={
          <Segmented<string>
            size="sm"
            label="Design"
            value={find ? "" : current}
            onChange={(t) => {
              setQuery("");
              navigate("design", t === OVERVIEW ? [] : [t]);
            }}
            options={[
              { value: OVERVIEW, label: "Overview" },
              ...folders.map((f) => ({
                value: keyOf(f.key),
                label: (
                  <>
                    {f.label}
                    <span className="text-faint tabular-nums">{f.docs.length}</span>
                    <FolderNews docs={f.docs} />
                  </>
                ),
              })),
              {
                value: RULES,
                label: (
                  <>
                    Rules<span className="text-faint tabular-nums">{rules.length}</span>
                  </>
                ),
              },
            ]}
          />
        }
      />
      <div className="flex min-h-0 min-w-0 flex-1">
        <main className="min-h-0 min-w-0 flex-1 overflow-auto">
          <div className="mx-auto grid w-full max-w-[1120px] gap-6 px-7 pt-5 pb-10">
            {find ? (
              <div className="mx-auto grid w-full max-w-[720px] gap-1">
                <DocSearch
                  docs={docs}
                  query={find}
                  onOpen={(id) => navigate("design", ["doc", ...id.split("/")])}
                />
              </div>
            ) : current === RULES ? (
              <Rules cards={rules} all={direction?.cards ?? []} />
            ) : folder ? (
              <Folder
                docs={folder.docs}
                onOpen={(id) => navigate("design", ["doc", ...id.split("/")])}
              />
            ) : docs.length === 0 ? (
              <EmptyState
                art="compass"
                title="Nothing designed yet"
                action={
                  <>
                    <Button icon={LayoutGrid} onClick={() => navigate("design", ["board"])}>
                      Draw my game
                    </Button>
                    <Button icon={Mic} onClick={interview}>
                      Interview me
                    </Button>
                  </>
                }
              >
                Bring what you have, draw it on the board, or talk it through.
              </EmptyState>
            ) : (
              <Overview state={blueprint} />
            )}
          </div>
        </main>
      </div>
      <BringBar placeholder="Tell the agent about your game, or drop a doc, a sketch or a link…" />
    </>
  );
}

/** The game in one card, the design board, the latest decisions and the open questions. */
function Overview({ state }: { state: BlueprintState }) {
  const navigate = useApp((s) => s.navigate);
  const o = state.overview;
  return (
    <>
      <section className="grid gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-5">
        <h2 className="text-lg font-semibold text-fg">{o.name}</h2>
        {o.opening ? (
          <p className="max-w-[760px] text-base leading-relaxed text-muted">{o.opening}</p>
        ) : (
          <p className="text-sm text-faint">The brief isn't written yet.</p>
        )}
        {o.facts.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-2">
            {o.facts.map((f) => (
              <span
                key={f.label}
                className="grid gap-px rounded-[var(--radius-control)] border border-line px-2.5 py-1.5"
              >
                <b className="text-sm font-semibold text-fg">{f.value}</b>
                <small className="text-2xs text-faint">
                  {f.label}
                  {f.from ? ` · ${f.from}` : ""}
                </small>
              </span>
            ))}
          </div>
        ) : null}
      </section>
      <button
        type="button"
        onClick={() => navigate("design", ["board"])}
        className="flex items-center gap-3.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-3.5 text-left hover:border-line-2"
      >
        <LayoutGrid aria-hidden className="size-5 shrink-0 text-faint" />
        <span className="grid flex-1 gap-0.5">
          <b className="text-sm font-semibold text-fg">The game board</b>
          <span className="text-xs text-muted">
            Where the game was drawn and decided.{" "}
            {o.boardItems ? `${o.boardItems} items.` : "Nothing on it yet."}
          </span>
        </span>
        <span className="text-xs text-muted">Open</span>
      </button>
      <div className="grid gap-6 md:grid-cols-2">
        <section className="grid content-start gap-2">
          <h2 className="flex items-baseline gap-2 text-sm font-semibold">
            Decisions <span className="font-normal text-faint">{o.decisionCount || ""}</span>
          </h2>
          {o.decisions.length === 0 ? (
            <p className="text-sm text-faint">None yet.</p>
          ) : (
            <div className="grid divide-y divide-line rounded-[var(--radius-card)] border border-line">
              {o.decisions.map((d) => (
                <div key={`${d.id}-${d.title}`} className="flex items-baseline gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1 text-sm text-fg">{d.title}</span>
                  {d.date ? <small className="shrink-0 text-xs text-faint">{d.date}</small> : null}
                </div>
              ))}
            </div>
          )}
          {o.decisionCount > o.decisions.length ? (
            <button
              type="button"
              className="justify-self-start text-xs font-medium text-muted hover:text-fg"
              onClick={() => navigate("design", ["doc", "decisions"])}
            >
              All {o.decisionCount} decisions
            </button>
          ) : null}
        </section>
        <section className="grid content-start gap-2">
          <h2 className="flex items-baseline gap-2 text-sm font-semibold">
            Open questions{" "}
            <span className="font-normal text-faint">{o.questions.length || ""}</span>
          </h2>
          {o.questions.length === 0 ? (
            <p className="text-sm text-faint">None open.</p>
          ) : (
            <div className="grid divide-y divide-line rounded-[var(--radius-card)] border border-line">
              {o.questions.map((q) => (
                <div key={q} className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1 text-sm text-fg">{q}</span>
                  <Button
                    size="sm"
                    onClick={() =>
                      askMosim({
                        section: "game",
                        job: "write",
                        title: "Answer a question",
                        task: `The open question "${q}" (docs/questions.md): take my answer into the docs and take the question off the list.`,
                        ask: q,
                      })
                    }
                  >
                    Answer
                  </Button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}

/**
 * A docs folder: its docs as tiles, grouped by the release whose tasks build them. Docs no task
 * names sit under Not planned yet.
 */
function Folder({ docs, onOpen }: { docs: BlueprintDoc[]; onOpen: (id: string) => void }) {
  const releases = useReleases();
  const order = releases?.releases ?? [];
  const groups: { key: string; label: string; docs: BlueprintDoc[] }[] = order
    .map((r) => ({
      key: r.id,
      label: `${versionLabel(r)} · ${r.name}`,
      docs: docs.filter((d) => d.release === r.id),
    }))
    .filter((g) => g.docs.length > 0);
  const loose = docs.filter((d) => !d.release || !order.some((r) => r.id === d.release));
  if (loose.length > 0) groups.push({ key: "", label: "Not planned yet", docs: loose });
  return (
    <>
      {groups.map((g) => (
        <section key={g.key} className="grid gap-3">
          <h2 className="flex items-baseline gap-2 text-sm font-semibold">
            {g.label} <span className="font-normal text-faint">{g.docs.length}</span>
          </h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3.5">
            {g.docs.map((d) => (
              <DocTile key={d.doc.id} doc={d} onClick={() => onOpen(d.doc.id)} />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

/** The dot on a folder's tab while one of its docs is new or updated. */
function FolderNews({ docs }: { docs: BlueprintDoc[] }) {
  return useAnyNew(
    "doc",
    docs.map((d) => d.doc.id),
  ) ? (
    <NewMark />
  ) : null;
}

function DocTile({ doc, onClick }: { doc: BlueprintDoc; onClick: () => void }) {
  const project = useProjectId();
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface text-left transition-colors duration-[var(--dur-fast)] hover:border-line-2"
    >
      <div className="relative aspect-[16/10] overflow-hidden bg-bg-2">
        <Cover project={project} path={doc.cover} />
      </div>
      <div className="grid gap-0.5 px-3 pt-2 pb-2.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-semibold text-fg">{doc.doc.title}</span>
          <NewDot kind="doc" id={doc.doc.id} />
        </span>
        <StateLine state={doc.state} />
      </div>
    </button>
  );
}

export function StateLine({ state }: { state: TaskStatus | undefined }) {
  if (!state) return <span className="text-xs text-faint">{" "}</span>;
  const s = STATE[state];
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted">
      <span aria-hidden className={cn("size-1.5 rounded-full", s.tone)} />
      {s.word}
    </span>
  );
}

/**
 * A doc's picture: the first picture on its board (a mockup page as a picture of it, not the live
 * page), else a plain mark.
 */
export function Cover({
  project,
  path,
}: {
  project: string | null | undefined;
  path: string | undefined;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!project || !path || failed === path)
    return (
      <div className="grid size-full place-items-center text-faint">
        <FileText className="size-5" />
      </div>
    );
  return (
    <img
      src={path.endsWith(".html") ? previewUrl(project, path) : fileUrl(project, path)}
      alt=""
      loading="lazy"
      draggable={false}
      onError={() => setFailed(path)}
      className="size-full object-cover object-top"
    />
  );
}

/**
 * The rules every agent reads (Pitch, Code, Responsive, Done and any the game adds), each in full
 * with Edit, and Add a rule for one of the user's own.
 */
function Rules({ cards, all }: { cards: DirectionCard[]; all: DirectionCard[] }) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <section className="mx-auto grid w-full max-w-[760px] gap-4">
      <p className="text-sm text-muted">
        How the game is made. Every agent reads these, whatever it works on.
      </p>
      {cards.map((c) => (
        <Rule
          key={c.id}
          card={c}
          editing={editing === c.id}
          onEdit={(on) => setEditing(on ? c.id : null)}
        />
      ))}
      <AddRule taken={all.map((c) => c.id)} onAdded={setEditing} />
    </section>
  );
}

function Rule({
  card,
  editing,
  onEdit,
}: {
  card: DirectionCard;
  editing: boolean;
  onEdit: (on: boolean) => void;
}) {
  // The title shows above; the words start after it.
  const words = card.body.replace(/^\s*# .*\n?/, "").trim();
  return (
    <article className="grid gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4">
      <div className="flex items-center gap-3">
        <h3 className="min-w-0 flex-1 text-base font-semibold text-fg">{card.title}</h3>
        {editing ? null : (
          <Button size="sm" variant="ghost" onClick={() => onEdit(true)}>
            Edit
          </Button>
        )}
      </div>
      {editing ? (
        <CardEdit card={card} onDone={() => onEdit(false)} />
      ) : words ? (
        <Markdown dense>{words}</Markdown>
      ) : (
        <p className="text-sm text-faint">Not written yet.</p>
      )}
    </article>
  );
}

/** A new rule of the user's own: a name, then its words in the editor. */
function AddRule({ taken, onAdded }: { taken: string[]; onAdded: (id: string) => void }) {
  const project = useProjectId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const id = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const add = async () => {
    if (!project || !id) return;
    try {
      await rpc("direction.card.save", {
        project,
        card: id,
        text: `---\ncard: ${id}\nrule: true\n---\n# ${name.trim()}\n`,
      });
      setOpen(false);
      setName("");
      onAdded(id);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <>
      <Button icon={Plus} className="justify-self-start" onClick={() => setOpen(true)}>
        Add a rule
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="A new rule"
        footer={
          <Button variant="primary" disabled={!id || taken.includes(id)} onClick={add}>
            Add
          </Button>
        }
      >
        <div className="p-4">
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && id && !taken.includes(id)) void add();
            }}
            placeholder="Naming, Performance, Accessibility…"
          />
        </div>
      </Dialog>
    </>
  );
}
