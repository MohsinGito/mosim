import { keepPreviousData } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { dragRef } from "@/data/attach";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { DocEntry } from "@/generated/DocEntry";
import { Skeleton, TreeRow } from "@/kit";
import { FileText, Gavel } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { matches } from "../game/NavGroups";

/** Decided: a green dot. Draft: a hollow yellow ring. */
function StatusMark({ decided }: { decided: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-[7px] shrink-0 rounded-full",
        decided ? "bg-ok" : "border-[1.5px] border-warn",
      )}
    />
  );
}

function DocRow({
  doc,
  hint,
  onOpen,
}: {
  doc: DocEntry;
  hint?: string | undefined;
  onOpen: (id: string) => void;
}) {
  const decisions = doc.id === "decisions";
  return (
    <TreeRow
      {...dragRef(`doc:${doc.id}`, doc.title)}
      icon={decisions ? Gavel : FileText}
      name={doc.title}
      selected={false}
      onClick={() => onOpen(doc.id)}
      title={`${doc.id} · ${decisions ? "decisions" : doc.status}`}
      badge={
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
          {hint ? <span className="text-2xs text-faint">{hint}</span> : null}
          {decisions ? null : <StatusMark decided={doc.status === "decided"} />}
        </span>
      }
    />
  );
}

/** Search results: docs named by the words, then docs that say them (with the line). */
export function DocSearch({
  docs,
  query,
  onOpen,
}: {
  docs: DocEntry[];
  query: string;
  onOpen: (id: string) => void;
}) {
  const projectId = useProjectId();
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 200);
    return () => clearTimeout(t);
  }, [query]);
  const text = useRpc("docs.search", projectId ? { project: projectId, query: debounced } : null, {
    placeholderData: keepPreviousData,
  });
  const named = docs.filter((d) => matches(query, d.title, d.id));
  const byId = new Map(docs.map((d) => [d.id, d]));
  const said = (text.data ?? []).filter((h) => !named.some((d) => d.id === h.id));
  const folder = (id: string) => (id.includes("/") ? id.split("/")[0] : undefined);
  const heading = "px-2 pt-1 pb-0.5 text-2xs font-semibold tracking-wide text-faint uppercase";
  return (
    <>
      {named.length > 0 ? (
        <div className="grid gap-0.5">
          <p className={heading}>Titles</p>
          {named.map((d) => (
            <DocRow key={d.id} doc={d} onOpen={onOpen} hint={folder(d.id)} />
          ))}
        </div>
      ) : null}
      {said.length > 0 ? (
        <div className="grid gap-0.5">
          <p className={heading}>In the text</p>
          {said.map((h) => (
            <button
              key={h.id}
              type="button"
              {...dragRef(`doc:${h.id}`, byId.get(h.id)?.title ?? h.id)}
              onClick={() => onOpen(h.id)}
              className="grid gap-0.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-surface-2"
            >
              <span className="flex items-baseline gap-2 text-sm text-fg">
                <span className="truncate">{byId.get(h.id)?.title ?? h.id}</span>
                <span className="ml-auto shrink-0 text-2xs tabular-nums text-faint">
                  {h.matches > 1 ? `${h.matches}×` : folder(h.id)}
                </span>
              </span>
              {h.heading ? <span className="truncate text-2xs text-faint">{h.heading}</span> : null}
              {h.snippet ? (
                <span className="line-clamp-2 text-xs text-muted">{h.snippet}</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
      {named.length === 0 && said.length === 0 ? (
        text.isFetching || debounced !== query ? (
          <Skeleton lines={3} className="p-2" />
        ) : (
          <p className="px-2 py-1 text-sm text-muted">
            No doc says “{query}”. Try fewer or shorter words.
          </p>
        )
      ) : null}
    </>
  );
}
