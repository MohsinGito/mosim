import { useState } from "react";
import { toast } from "sonner";
import type { TaskComment } from "@/generated/TaskComment";
import { IconButton } from "@/kit";
import { ArrowUp, Trash2 } from "@/kit/icons";
import { cn } from "@/lib/utils";

/**
 * Comments, oldest first, as chat bubbles: yours on the right, others on the left. With
 * `onDelete`, each has a delete button beside its date (on hover).
 */
export function CommentThread({
  comments,
  empty,
  onDelete,
}: {
  comments: TaskComment[];
  empty: string;
  /** Deletes comment `i` (0-based). */
  onDelete?: (i: number) => void;
}) {
  if (comments.length === 0) return <p className="text-sm text-faint">{empty}</p>;
  return (
    <div className="grid gap-3">
      {comments.map((c, i) => {
        const mine = c.author === "you";
        return (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: comments only append, never reorder
            key={i}
            className={cn(
              "group/comment grid max-w-[85%] gap-1",
              mine ? "justify-self-end" : "justify-self-start",
            )}
          >
            <div
              className={cn(
                "rounded-[var(--radius-card)] border border-line px-3 py-2 text-sm whitespace-pre-wrap text-fg",
                mine ? "bg-selected" : "bg-surface-2",
              )}
            >
              {c.text}
            </div>
            <span
              className={cn(
                "flex items-center gap-1 px-1 text-2xs text-faint",
                mine && "justify-end",
              )}
            >
              {mine ? "You" : c.author} · {c.date}
              {onDelete ? (
                <IconButton
                  icon={Trash2}
                  label="Delete comment"
                  size="sm"
                  onClick={() => onDelete(i)}
                  className="size-5 opacity-0 group-hover/comment:opacity-100 focus-visible:opacity-100"
                />
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** The comment box, pinned at the bottom. Enter sends, Shift+Enter breaks the line. */
export function CommentBox({
  hint,
  onSend,
}: {
  hint: string;
  onSend: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const t = text.trim();
    if (!t) return;
    setBusy(true);
    try {
      await onSend(t);
      setText("");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="border-t border-line bg-surface px-3 pt-2.5 pb-2">
      <div className="flex items-end gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface-2 py-1 pr-1 pl-2.5 focus-within:border-[color-mix(in_srgb,var(--accent)_60%,var(--line-2))]">
        <textarea
          aria-label="Comment"
          rows={1}
          value={text}
          disabled={busy}
          placeholder="Write a comment…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          className="max-h-32 min-h-6 flex-1 resize-none bg-transparent py-1 text-sm leading-5 text-fg outline-none [field-sizing:content] placeholder:text-faint"
        />
        <IconButton
          icon={ArrowUp}
          label="Send comment"
          size="sm"
          disabled={!text.trim() || busy}
          onClick={() => void send()}
          className={cn(text.trim() && "bg-accent text-white hover:bg-accent")}
        />
      </div>
      <p className="mt-1 px-1 text-2xs text-faint">{hint} Enter sends.</p>
    </div>
  );
}
