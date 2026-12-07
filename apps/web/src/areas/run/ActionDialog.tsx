import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { ActionPreview } from "@/generated/ActionPreview";
import { Badge, Button, Dialog, Skeleton } from "@/kit";
import { CircleAlert, ShieldCheck } from "@/kit/icons";
import { defaultFor, type Json, type JsonSchema, previewOf, requiredProblems } from "./model";
import { SchemaForm } from "./SchemaForm";

export interface ActionRequest {
  section: string;
  fn: string;
  title: string;
  description?: string | undefined;
  /** Base arguments (`{ row }` for a row action). */
  args: Record<string, unknown>;
  /** The values form, when the action takes input. */
  schema?: { schema: JsonSchema; root: unknown } | undefined;
  /** Initial values (a form's draft). */
  values?: Json | undefined;
  confirm?: string | undefined;
}

type Step = "input" | "previewing" | "preview" | "applying";

/**
 * An action runs twice (doc 09): a preview (dry run, shows what would change), then the user
 * confirms and it applies. Every apply is logged in `.mosim/local/ops/actions.jsonl`.
 */
export function ActionDialog({
  request,
  onClose,
  onApplied,
}: {
  request: ActionRequest | null;
  onClose: () => void;
  /** Called with the action's result once it applied, before `onClose`. */
  onApplied?: (result: unknown) => void;
}) {
  const projectId = useProjectId();
  const client = useQueryClient();
  const [step, setStep] = useState<Step>("input");
  const [values, setValues] = useState<Json>({});
  const [preview, setPreview] = useState<ActionPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runPreview = async (vals: Json) => {
    if (!projectId || !request) return;
    setStep("previewing");
    setError(null);
    try {
      const args =
        request.schema || request.values !== undefined
          ? { ...request.args, values: vals }
          : request.args;
      setPreview(
        await rpc("ops.preview", {
          project: projectId,
          section: request.section,
          fn: request.fn,
          args,
        }),
      );
      setStep("preview");
    } catch (e) {
      setError((e as Error).message);
      setStep("input");
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when a new action opens
  useEffect(() => {
    setPreview(null);
    setError(null);
    if (!request) return;
    const initial =
      request.values ??
      (request.schema ? defaultFor(request.schema.schema, request.schema.root) : {});
    setValues(initial);
    if (request.schema) setStep("input");
    else void runPreview(initial);
  }, [request]);

  const apply = async () => {
    if (!projectId || !preview || !request) return;
    setStep("applying");
    try {
      const log = await rpc("ops.apply", { project: projectId, preview: preview.id });
      if (log.ok) {
        toast.success(
          previewOf(log.result).summary === "Ready to apply."
            ? `${request.title}: done`
            : previewOf(log.result).summary,
        );
        void client.invalidateQueries({ queryKey: ["ops.call"] });
        void client.invalidateQueries({ queryKey: ["ops.actions"] });
        void client.invalidateQueries({ queryKey: ["file.read"] });
        onApplied?.(log.result);
        onClose();
      } else {
        setError(log.error ?? "The action failed.");
        setStep("preview");
      }
    } catch (e) {
      setError((e as Error).message);
      setStep("preview");
    }
  };

  const problems = request?.schema
    ? requiredProblems(request.schema.schema, values, request.schema.root)
    : [];
  const shown = preview ? previewOf(preview.preview) : null;

  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => !open && onClose()}
      title={request?.title ?? ""}
      description={request?.description}
      className="w-[min(640px,92vw)]"
      footer={
        step === "preview" || step === "applying" ? (
          <>
            {request?.schema ? (
              <Button
                variant="ghost"
                onClick={() => setStep("input")}
                disabled={step === "applying"}
              >
                Back
              </Button>
            ) : null}
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void apply()} disabled={step === "applying"}>
              {step === "applying" ? "Applying…" : "Apply"}
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={step === "previewing" || problems.length > 0}
              onClick={() => void runPreview(values)}
            >
              {step === "previewing" ? "Previewing…" : "Preview"}
            </Button>
          </>
        )
      }
    >
      <div className="grid gap-4">
        {error ? (
          <p className="flex items-start gap-2 rounded-[var(--radius-card)] bg-[color-mix(in_srgb,var(--bad)_12%,transparent)] p-3 text-sm text-bad">
            <CircleAlert className="mt-0.5 size-4 shrink-0" />{" "}
            <span className="selectable">{error}</span>
          </p>
        ) : null}
        {step === "input" && request?.schema ? (
          <>
            <SchemaForm
              schema={request.schema.schema}
              root={request.schema.root}
              value={values}
              onChange={setValues}
            />
            {problems.length ? (
              <p className="text-xs text-faint">
                Fill in: {problems.map((p) => p.split(":")[0]?.slice(1)).join(", ")}
              </p>
            ) : (
              <p className="text-xs text-faint">Preview first: nothing changes until you apply.</p>
            )}
          </>
        ) : null}
        {step === "previewing" ? <Skeleton lines={3} className="p-0" /> : null}
        {(step === "preview" || step === "applying") && shown ? (
          <>
            <div className="flex items-center gap-2">
              <Badge tone="info">
                <ShieldCheck className="size-3" /> Dry run
              </Badge>
              <span className="text-xs text-faint">{preview?.ms} ms · nothing has changed yet</span>
            </div>
            <p className="text-base text-fg">{shown.summary}</p>
            {shown.details !== undefined ? (
              <pre className="selectable max-h-60 overflow-auto rounded-[var(--radius-card)] bg-surface-2 p-3 font-mono text-xs text-muted">
                {JSON.stringify(shown.details, null, 2)}
              </pre>
            ) : null}
            {request?.confirm ? <p className="text-sm text-warn">{request.confirm}</p> : null}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
