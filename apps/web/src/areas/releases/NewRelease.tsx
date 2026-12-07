import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { Release } from "@/generated/Release";
import { Button, Dialog, Input } from "@/kit";
import { versionLabel } from "./model";

/** One text box: "v0.6 Events" (or just a name: it gets the next version), in `phase` if given. */
export function NewRelease({
  open,
  onOpenChange,
  onCreated,
  phase,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (r: Release) => void;
  phase?: string | undefined;
}) {
  const projectId = useProjectId();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const create = async () => {
    const t = text.trim();
    if (!t || !projectId) return;
    setBusy(true);
    try {
      const release = await rpc("release.create", {
        project: projectId,
        release: { text: t, ...(phase ? { phase } : {}) },
      });
      setText("");
      onOpenChange(false);
      toast.success(`${versionLabel(release)} ${release.name} added`, {
        description: "Add its features on the canvas, then Plan.",
      });
      onCreated(release);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New release"
      footer={
        <Button variant="primary" loading={busy} disabled={!text.trim()} onClick={create}>
          Add
        </Button>
      }
    >
      <div className="p-4">
        <Input
          autoFocus
          aria-label="Release"
          value={text}
          disabled={busy}
          placeholder="v0.6 Events"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void create()}
        />
      </div>
    </Dialog>
  );
}
