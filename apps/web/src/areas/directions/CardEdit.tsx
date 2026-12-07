import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { DirectionCard } from "@/generated/DirectionCard";
import { Button, Textarea } from "@/kit";
import { cardWords, withBody } from "./cardText";

/** A card's short text being edited (its frontmatter kept), under its word limit. */
export function CardEdit({ card, onDone }: { card: DirectionCard; onDone: () => void }) {
  const project = useProjectId();
  const [text, setText] = useState(card.body);
  const [saving, setSaving] = useState(false);
  const over = cardWords(text) > card.limit;
  const save = async () => {
    if (!project || over) return;
    setSaving(true);
    try {
      await rpc("direction.card.save", {
        project,
        card: card.id,
        text: withBody(card.text, text, card.body),
      });
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    }
    setSaving(false);
  };
  return (
    <div className="grid gap-2">
      <Textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="min-h-[140px]"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "s") {
            e.preventDefault();
            void save();
          }
          if (e.key === "Escape") onDone();
        }}
      />
      <div className="flex items-center justify-end gap-1.5">
        {over ? <span className="mr-auto text-xs text-warn">Over {card.limit} words</span> : null}
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" loading={saving} disabled={over} onClick={save}>
          Save
        </Button>
      </div>
    </div>
  );
}
