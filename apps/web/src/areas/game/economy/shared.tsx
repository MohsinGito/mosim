import { useProjectId } from "@/data/project";
import { askMosim } from "@/dock/ask";
import type { EconomyFile } from "@/generated/EconomyFile";
import { Badge, Button } from "@/kit";
import { Copy } from "@/kit/icons";
import type { Job } from "../../shared/JobDialog";
import { useBaseline } from "./BeforeAfter";
import { type EconomyData, makeOurs } from "./data";

export function currencyNames(data: EconomyData): Map<string, string> {
  return new Map(
    data.economy.currencies().map((c) => [c.id, typeof c.name === "string" ? c.name : c.id]),
  );
}

/**
 * Shown on a file generated from a reference (doc 15 data mapping): where it came from, the changes kept on
 * the copy, and "Make it ours" to edit it freely.
 */
export function CopiedBanner({ file }: { file: EconomyFile | undefined }) {
  const projectId = useProjectId();
  const g = file?.generated;
  if (!g || !projectId) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-line bg-bg-2 px-3 py-2 text-sm">
      <Copy className="size-4 text-muted" />
      <span className="text-muted">
        Copied from <span className="font-medium text-fg">{g.source}</span>. Your edits are kept as
        changes on the copy.
      </span>
      {g.transforms.map((t) => (
        <Badge key={t} mono>
          {t}
        </Badge>
      ))}
      <Button size="sm" className="ml-auto" onClick={() => void makeOurs(projectId, g.file)}>
        Make it ours
      </Button>
    </div>
  );
}

/**
 * Opens an economy agent job in Ask Mosim, remembering the economy as it is now for the
 * before/after card.
 */
export function useEconomyJob(data: EconomyData | undefined) {
  const projectId = useProjectId();
  const take = useBaseline((s) => s.take);
  return (job: Omit<Job, "section">) => {
    if (data && projectId) {
      take({
        project: projectId,
        since: Date.now(),
        title: job.title,
        files: { economyFiles: data.economyFiles, curveFiles: data.curveFiles },
      });
    }
    askMosim({ section: "economy", ...job });
  };
}
