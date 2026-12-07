import { useState } from "react";
import { NoteInput } from "@/feedback/NoteInput";
import { IconButton } from "@/kit";
import { X } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { editComment, removeComment } from "./deliver";
import { type Open, useComments } from "./store";

/**
 * The comments at the shown session's prompt (doc 32), under its terminal: one small chip each
 * (its number and the start of its words), wrapping onto at most two rows and scrolling past
 * that, so many comments take little room. Click one to change its words, × to take it back.
 * They leave when their message goes or their tag is deleted at the prompt.
 */
export function CommentList({ session }: { session: string }) {
  const open = useComments((s) => s.open);
  const [editing, setEditing] = useState<string | null>(null);
  const list = Object.values(open)
    .filter((c) => c.session === session)
    .sort((a, b) => a.n - b.n);
  if (!list.length) return null;
  const edited = editing ? open[editing] : undefined;
  return (
    <div className="shrink-0 border-t border-line px-2 py-1.5">
      <ul className="flex max-h-[3.25rem] flex-wrap gap-1 overflow-y-auto">
        {list.map((c) => (
          <Chip key={c.id} c={c} active={editing === c.id} onEdit={() => setEditing(c.id)} />
        ))}
      </ul>
      {edited ? (
        <NoteInput
          className="mt-1.5 w-full shadow-none"
          label={`Comment ${edited.n}`}
          initial={edited.text}
          onSave={(t) => {
            void editComment(edited.id, t);
            setEditing(null);
          }}
          onCancel={() => setEditing(null)}
          onRemove={() => {
            void removeComment(edited.id);
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function Chip({ c, active, onEdit }: { c: Open; active: boolean; onEdit: () => void }) {
  return (
    <li
      className={cn(
        "group/comment flex h-6 max-w-[14rem] min-w-0 items-center rounded-full bg-surface-3 pr-0.5 pl-0.5 text-xs hover:bg-line-2",
        active && "bg-selected",
      )}
    >
      <button
        type="button"
        onClick={c.ref ? undefined : onEdit}
        title={c.ref ? `Ref ${c.n}: ${c.resolved.what}` : c.text}
        className="flex min-w-0 items-center gap-1.5 pr-1"
      >
        <span
          className={cn(
            "grid size-5 shrink-0 place-items-center rounded-full font-mono text-2xs font-semibold text-white",
            c.ref ? "bg-accent" : "bg-iris",
          )}
        >
          {c.n}
        </span>
        <span className="truncate text-fg">{c.ref ? c.resolved.what : c.text}</span>
      </button>
      <IconButton
        icon={X}
        label={c.ref ? `Remove ref ${c.n}` : `Remove comment ${c.n}`}
        size="sm"
        className="size-5 shrink-0 opacity-0 group-hover/comment:opacity-100 focus-visible:opacity-100"
        onClick={() => void removeComment(c.id)}
      />
    </li>
  );
}
