import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { DirectionCard } from "@/generated/DirectionCard";
import { Button, Dialog, Field, Input, Markdown, stripFrontmatter, Textarea } from "@/kit";
import { cardWords, withBody, withSkill } from "./cardText";

/**
 * A direction's doc in a popup: its skill exactly as agents get it, then the full direction they
 * open for detail. Edit changes the parts it is made from: when agents load it, the few lines and
 * the full direction.
 */
export function DirectionDoc({
  card,
  skill,
  open,
  onOpenChange,
}: {
  card: DirectionCard;
  skill: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const project = useProjectId();
  const [editing, setEditing] = useState(false);
  const [when, setWhen] = useState("");
  const [body, setBody] = useState("");
  const [full, setFull] = useState("");
  const [saving, setSaving] = useState(false);
  const over = cardWords(body) > card.limit;

  const edit = () => {
    setWhen(card.skill ?? "");
    setBody(card.body);
    setFull(card.full ?? "");
    setEditing(true);
  };
  const save = async () => {
    if (!project || over) return;
    setSaving(true);
    try {
      let text = withBody(card.text, body, card.body);
      if (when.trim() !== (card.skill ?? "").trim()) text = withSkill(text, when);
      await rpc("direction.card.save", {
        project,
        card: card.id,
        text,
        ...(full !== (card.full ?? "") ? { full } : {}),
      });
      setEditing(false);
    } catch (e) {
      toast.error((e as Error).message);
    }
    setSaving(false);
  };
  const close = (next: boolean) => {
    if (!next) setEditing(false);
    onOpenChange(next);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title={`${card.title} direction`}
      description={
        editing ? "Edit the parts agents read." : "Exactly what agents read when they work on this."
      }
      className="top-[6vh] max-h-[88vh] w-[min(880px,94vw)]"
      footer={
        editing ? (
          <>
            {over ? (
              <span className="mr-auto text-xs text-warn">
                The few lines are over {card.limit} words
              </span>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" loading={saving} disabled={over} onClick={save}>
              Save
            </Button>
          </>
        ) : (
          <Button size="sm" onClick={edit}>
            Edit
          </Button>
        )
      }
    >
      {editing ? (
        <div className="grid gap-5 px-6 py-5">
          <Field label="When agents load it" hint="Name the real things this direction covers.">
            <Input
              value={when}
              onChange={(e) => setWhen(e.target.value)}
              placeholder={`${card.title} direction for this game. Load before making or changing its ${card.title.toLowerCase()}.`}
            />
          </Field>
          <Field
            label="The direction in a few lines"
            hint={`Every agent working on it reads this. ${cardWords(body)} of ${card.limit} words.`}
          >
            <Textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="min-h-[160px]"
            />
          </Field>
          <Field
            label="Full direction"
            hint="The long background agents open when they need the detail."
          >
            <Textarea
              value={full}
              onChange={(e) => setFull(e.target.value)}
              className="min-h-[360px] font-mono text-sm"
            />
          </Field>
        </div>
      ) : (
        <div className="grid gap-8 px-6 py-5">
          <section className="grid gap-2">
            <h3 className="text-xs font-medium text-muted">What every agent gets</h3>
            <Markdown>{skill ? stripFrontmatter(skill) : card.body}</Markdown>
          </section>
          <section className="grid gap-2 border-t border-line pt-6">
            <h3 className="text-xs font-medium text-muted">
              Full direction · agents open it for the detail
            </h3>
            {card.full?.trim() ? (
              <Markdown>{stripFrontmatter(card.full)}</Markdown>
            ) : (
              <p className="text-sm text-faint">Not written yet.</p>
            )}
          </section>
        </div>
      )}
    </Dialog>
  );
}
