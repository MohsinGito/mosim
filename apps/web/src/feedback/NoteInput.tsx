import { type CSSProperties, useState } from "react";
import { Button, IconButton, Textarea } from "@/kit";
import { Trash2 } from "@/kit/icons";
import { cn } from "@/lib/utils";

/**
 * The box a comment is written in, where it points. Enter saves (Shift+Enter for a new line), Esc
 * cancels. With `onRemove` it edits a comment already written.
 */
export function NoteInput({
  label,
  initial = "",
  style,
  className,
  onSave,
  onCancel,
  onRemove,
}: {
  /** What it is on, in a few words (a part name, "Frame 12"). */
  label?: string;
  initial?: string;
  style?: CSSProperties;
  className?: string;
  onSave: (text: string) => void;
  onCancel: () => void;
  onRemove?: () => void;
}) {
  const [text, setText] = useState(initial);
  const save = () => {
    if (text.trim()) onSave(text);
  };
  return (
    <div
      className={cn(
        "z-30 grid w-72 cursor-default gap-2 rounded-[var(--radius-card)] border border-line-2 bg-surface p-2.5 text-left shadow-float",
        className,
      )}
      style={style}
      data-float
      onPointerDown={(e) => e.stopPropagation()}
    >
      {label ? <span className="truncate font-mono text-2xs text-iris">{label}</span> : null}
      <Textarea
        autoFocus
        rows={3}
        value={text}
        placeholder="What should change here?"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            save();
          }
          if (e.key === "Escape") onCancel();
        }}
      />
      <div className="flex items-center justify-end gap-2">
        {onRemove ? (
          <IconButton
            icon={Trash2}
            label="Delete comment"
            size="sm"
            className="mr-auto"
            onClick={onRemove}
          />
        ) : null}
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" disabled={!text.trim()} onClick={save}>
          {onRemove ? "Save" : "Add comment"}
        </Button>
      </div>
    </div>
  );
}
