import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useBlueprint, useDirection, useDocs, useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import {
  Button,
  EmptyState,
  Markdown,
  Resizable,
  Skeleton,
  stripFrontmatter,
  Textarea,
} from "@/kit";
import { Pencil } from "@/kit/icons";
import { useSeen } from "@/news";
import { useApp } from "@/stores/app";
import { StateLine } from "./Blueprint";
import { DesignTop } from "./DesignArea";
import { PartBoard } from "./PartBoard";

/**
 * One doc (`#/design/doc/<doc id>`), in its own Design tab: the doc on the left, read as
 * formatted text (Edit for its markdown), and its board as the main canvas. What the user decides
 * on the board, the agent writes into the doc.
 */
export function DocPage({ id }: { id: string }) {
  const docs = useDocs();
  const project = useProjectId();
  const doc = docs?.find((d) => d.id === id);
  useSeen("doc", id);
  return (
    <>
      <DesignTop />
      {!docs ? (
        <Skeleton lines={6} className="p-8" />
      ) : !doc || !project ? (
        <EmptyState title="This doc isn't here">It may have been renamed or removed.</EmptyState>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1">
          <Resizable
            as="aside"
            id="design.doc.text"
            edge="right"
            size={520}
            min={340}
            max={900}
            aria-label={doc.title}
            className="flex flex-col border-r border-line bg-bg"
          >
            <DocText key={doc.path} id={doc.id} title={doc.title} path={doc.path} />
          </Resizable>
          <PartBoard key={doc.id} project={project} doc={doc.id} />
        </div>
      )}
    </>
  );
}

/** The doc's words: its name and state, the recipes it names, then the doc itself. */
function DocText({ id, title, path }: { id: string; title: string; path: string }) {
  const project = useProjectId();
  const blueprint = useBlueprint();
  const direction = useDirection();
  const navigate = useApp((s) => s.navigate);
  const file = useRpc("file.read", project ? { project, path } : null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const entry = blueprint?.folders.flatMap((f) => f.docs).find((d) => d.doc.id === id);
  const text = file.data?.text ?? "";

  const save = async () => {
    if (!project || draft === null) return;
    if (draft === text) {
      setDraft(null);
      return;
    }
    setSaving(true);
    try {
      await rpc("doc.save", { project, path, text: draft });
      await file.refetch();
      setDraft(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex shrink-0 items-start gap-3 border-b border-line px-6 py-4">
        <div className="grid min-w-0 flex-1 gap-1">
          <h2 className="truncate text-lg font-semibold text-fg">{title}</h2>
          {entry?.state ? <StateLine state={entry.state} /> : null}
        </div>
        {draft === null ? (
          <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setDraft(text)}>
            Edit
          </Button>
        ) : (
          <>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" loading={saving} onClick={() => void save()}>
              Save
            </Button>
          </>
        )}
      </div>
      {draft !== null ? (
        <Textarea
          mono
          autoFocus
          aria-label={`${title} markdown`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="min-h-0 flex-1 resize-none rounded-none border-0 px-6 py-4"
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "s") {
              e.preventDefault();
              void save();
            }
          }}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto px-6 pt-5 pb-16">
          {entry && entry.recipes.length > 0 ? (
            <div className="mb-5 flex flex-wrap gap-1.5">
              {entry.recipes.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => navigate("directions", key.split("/"))}
                  className="flex items-center gap-1.5 rounded-full border border-line-2 px-2.5 py-1 text-xs text-fg hover:border-accent"
                >
                  <small className="text-faint">
                    {direction?.cards.find((c) => c.id === key.split("/")[0])?.title}
                  </small>
                  {direction?.recipes.find((r) => r.info.key === key)?.info.recipe.name ?? key}
                </button>
              ))}
            </div>
          ) : null}
          {file.isLoading ? (
            <Skeleton lines={8} className="p-0" />
          ) : (
            <Markdown>{stripFrontmatter(text)}</Markdown>
          )}
        </div>
      )}
    </>
  );
}
