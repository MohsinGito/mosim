import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { SkinIssue } from "@/generated/SkinIssue";
import { Badge, Button, Card, CardHead } from "@/kit";
import { Check, RefreshCw, ScanLine } from "@/kit/icons";
import { plural } from "@/lib/utils";

const KIND_LABEL: Record<string, string> = {
  "not-redrawn": "Not redrawn",
  resized: "Size changed",
  "too-big": "Larger than shown",
  "old-colour": "Old colours",
  "same-words": "Words unchanged (some are meant to stay)",
};

/** The skin check (0 tokens): what Before had that the reskin should have changed. */
export function SkinCheck({ skin }: { skin: string }) {
  const projectId = useProjectId();
  const check = useRpc("skin.check", projectId ? { project: projectId, id: skin } : null);
  const issues = check.data ?? [];
  const groups = new Map<string, SkinIssue[]>();
  for (const i of issues) groups.set(i.kind, [...(groups.get(i.kind) ?? []), i]);
  return (
    <Card className="overflow-hidden">
      <CardHead
        icon={<ScanLine className="size-4 text-muted" />}
        title="Skin check"
        badge={
          check.data ? (
            issues.length === 0 ? (
              <Badge tone="ok">
                <Check className="size-3" /> All clear
              </Badge>
            ) : (
              <Badge tone="warn">{plural(issues.length, "line")}</Badge>
            )
          ) : null
        }
        description="What Before had that the reskin should have changed. Free."
        actions={
          <Button
            size="sm"
            variant="ghost"
            icon={RefreshCw}
            loading={check.isFetching}
            onClick={() => void check.refetch()}
          >
            Check again
          </Button>
        }
      />
      <div className="p-3.5">
        {check.error ? (
          <p className="text-sm text-faint">{check.error.message}</p>
        ) : !check.data ? (
          <p className="text-sm text-faint">Checking…</p>
        ) : issues.length === 0 ? (
          <p className="text-sm text-muted">Nothing left from Before.</p>
        ) : (
          <div className="grid gap-4">
            {[...groups].map(([kind, list]) => (
              <div key={kind} className="grid gap-1">
                <span className="flex items-center gap-2 text-xs font-medium text-fg">
                  {KIND_LABEL[kind] ?? kind}
                  <Badge>{list.length}</Badge>
                </span>
                <div className="grid divide-y divide-line rounded-[var(--radius-control)] border border-line bg-bg-2">
                  {list.slice(0, 20).map((i) => (
                    <span
                      key={`${i.path}:${i.line}:${i.text}`}
                      className="truncate px-2.5 py-1 font-mono text-2xs text-muted"
                      title={i.text}
                    >
                      {i.path ? (
                        <span className="text-faint">
                          {i.path}
                          {i.line ? `:${i.line}` : ""} ·{" "}
                        </span>
                      ) : null}
                      {i.text}
                    </span>
                  ))}
                </div>
                {list.length > 20 ? (
                  <span className="text-2xs text-faint">and {list.length - 20} more</span>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}
