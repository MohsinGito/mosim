import type { TreeNode } from "@mosim/runtime";
import { useDock } from "@/dock/store";
import { Badge, Button, EmptyState, InspectorSection, PropGrid, PropLabel } from "@/kit";
import { AlertTriangle, ExternalLink, Sparkles } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { CodeInspector } from "./CodeInspector";
import { refOfFile, type Session } from "./link";

/** A read-only value in the live inspector: mono, tinted by axis when it is one. */
function Value({ axis, children }: { axis?: "x" | "y"; children: React.ReactNode }) {
  return (
    <span className="flex h-[var(--control-h)] min-w-0 items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-bg-2 px-2 font-mono text-xs text-fg">
      {axis ? (
        <span
          className={
            axis === "x"
              ? "text-2xs font-semibold text-axis-x"
              : "text-2xs font-semibold text-axis-y"
          }
        >
          {axis.toUpperCase()}
        </span>
      ) : null}
      <span className="truncate">{children}</span>
    </span>
  );
}

/**
 * The Game view's inspector (doc 28 R2): the picked object's live values as the game reports
 * them, its checks, and where it lives in the files; a code-made object gets the code inspector.
 * The game's live numbers (`watches`) show under Game state.
 */
export function LiveInspector({
  projectId,
  session,
  node,
  codeNode,
  onOpenRef,
}: {
  projectId: string;
  session: Session | undefined;
  node: TreeNode | undefined;
  codeNode: TreeNode | undefined;
  onOpenRef: (ref: string, nodeId: string) => void;
}) {
  const setDraft = useDock((s) => s.setDraft);
  const toggleDock = useApp((s) => s.toggleDock);
  const ask = (text: string) => {
    setDraft(text);
    toggleDock(true);
  };
  const watches = Object.entries(session?.watches ?? {});
  const checks = node ? (session?.lint ?? []).filter((l) => l.node === node.id) : [];
  const rect = node ? session?.rects[node.id] : undefined;
  const file = node && "file" in node.source ? node.source : undefined;
  const fileRef = file ? refOfFile(file.file) : undefined;
  const site = node && "code" in node.source ? node.source.code : undefined;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)]">
      {node ? (
        <>
          <div className="grid gap-2 border-b border-line p-3">
            <p className="truncate text-sm font-semibold text-fg">{node.name}</p>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-faint">Type</span>
              <span className="rounded-[var(--radius-small)] border border-line-2 bg-surface-2 px-1.5 font-mono text-2xs text-muted">
                {node.type}
              </span>
              {!node.visible ? <Badge>hidden</Badge> : null}
            </div>
          </div>
          {rect ? (
            <InspectorSection title="Live values" meta={<Badge tone="accent">live</Badge>}>
              <PropGrid>
                <PropLabel>Position</PropLabel>
                <div className="grid grid-cols-2 gap-1">
                  <Value axis="x">{Math.round(rect.x)}</Value>
                  <Value axis="y">{Math.round(rect.y)}</Value>
                </div>
                <PropLabel>Size</PropLabel>
                <div className="grid grid-cols-2 gap-1">
                  <Value>W {Math.round(rect.w)}</Value>
                  <Value>H {Math.round(rect.h)}</Value>
                </div>
              </PropGrid>
            </InspectorSection>
          ) : null}
          <InspectorSection
            title="Checks"
            meta={checks.length > 0 ? <Badge tone="warn">{checks.length}</Badge> : null}
          >
            {checks.length === 0 ? (
              <p className="text-xs text-faint">No problems found on this object.</p>
            ) : (
              <div className="grid gap-1.5">
                {checks.map((c) => (
                  <div
                    key={`${c.code}-${c.message}`}
                    className="grid gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface p-2"
                  >
                    <p className="flex items-start gap-1.5 text-xs font-medium text-fg">
                      <AlertTriangle
                        className={
                          c.severity === "error"
                            ? "size-3.5 shrink-0 text-bad"
                            : "size-3.5 shrink-0 text-warn"
                        }
                      />
                      {c.message}
                    </p>
                    <div className="flex gap-1">
                      <Button
                        size="sm"
                        variant="iris"
                        icon={Sparkles}
                        onClick={() =>
                          ask(`Fix this problem on ${node.name} (${c.code}): ${c.message}`)
                        }
                      >
                        Fix it
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </InspectorSection>
          <InspectorSection title="Lives in">
            {file ? (
              <div className="grid gap-2">
                <p className="selectable font-mono text-2xs break-all text-muted">
                  {file.file}
                  <span className="text-faint">{file.pointer}</span>
                </p>
                {fileRef ? (
                  <Button
                    size="sm"
                    icon={ExternalLink}
                    onClick={() => onOpenRef(fileRef, node.id)}
                    className="justify-self-start"
                  >
                    Open in Scene
                  </Button>
                ) : null}
              </div>
            ) : site ? (
              <p className="text-xs text-muted">
                Made by code at{" "}
                <code className="selectable font-mono text-2xs break-all text-fg">{site}</code>
              </p>
            ) : (
              <p className="text-xs text-faint">Not measured.</p>
            )}
          </InspectorSection>
          {codeNode ? (
            <InspectorSection title="Code values">
              <CodeInspector project={projectId} session={session} node={codeNode} />
            </InspectorSection>
          ) : null}
        </>
      ) : (
        <div className="border-b border-line p-3">
          <EmptyState compact art="compass" title="Pick something in the game">
            Turn on Pick, then click an object to see its live values.
          </EmptyState>
        </div>
      )}
      {watches.length > 0 ? (
        <InspectorSection title="Game state">
          <PropGrid>
            {watches.map(([k, w]) => (
              <span key={k} className="contents">
                <PropLabel title={k}>{k}</PropLabel>
                <Value>
                  {w.value === null ? "—" : String(w.value)}
                  {w.unit ? <span className="text-faint"> {w.unit}</span> : null}
                </Value>
              </span>
            ))}
          </PropGrid>
        </InspectorSection>
      ) : null}
    </div>
  );
}
