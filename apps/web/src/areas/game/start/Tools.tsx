import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { IntakeState } from "@/generated/IntakeState";
import type { NeededTool } from "@/generated/NeededTool";
import { Badge, Button, Card } from "@/kit";
import { AlertTriangle, ArrowDown, RotateCw } from "@/kit/icons";
import { installableSize, mb } from "./model";

/**
 * Tools the sources' free steps are waiting for (doc 15, Scan). Mosim never installs on its
 * own: each row says what the tool is for, which sources need it, about how big it is and the
 * exact command, and the user presses Install.
 */
export function ToolsNeeded({ intake }: { intake: IntakeState }) {
  const project = useProjectId();
  const tools = intake.tools;
  if (tools.length === 0 || !project) return null;

  const install = async (tool: NeededTool) => {
    try {
      await rpc("intake.install", { project, tool: tool.id });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const ready = tools.filter((t) => t.auto && !t.installing);
  const total = installableSize(tools);

  return (
    <Card className="grid gap-0 p-0">
      <header className="flex items-center gap-3 border-b border-line px-3 py-2.5">
        <AlertTriangle className="size-4 text-warn" />
        <div className="grid min-w-0">
          <span className="text-sm text-fg">
            {tools.length === 1
              ? "One tool would read more of your sources"
              : `${tools.length} tools would read more of your sources`}
          </span>
          <span className="text-xs text-muted">
            Nothing installs until you press Install. Tools install once, for every project.
          </span>
        </div>
        {ready.length > 1 ? (
          <Button
            size="sm"
            variant="primary"
            icon={ArrowDown}
            className="ml-auto"
            onClick={() => {
              for (const t of ready) void install(t);
            }}
          >
            Install all · {mb(total)}
          </Button>
        ) : null}
      </header>
      <ul className="grid divide-y divide-line">
        {tools.map((t) => (
          <ToolRow key={t.id} tool={t} onInstall={() => install(t)} />
        ))}
      </ul>
    </Card>
  );
}

function ToolRow({ tool, onInstall }: { tool: NeededTool; onInstall: () => void }) {
  const project = useProjectId();
  const [checking, setChecking] = useState(false);
  // Installed by hand: scan the sources waiting for it again.
  const scanAgain = async () => {
    if (!project) return;
    setChecking(true);
    try {
      await rpc("intake.scan", { project, sources: tool.sources });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <li className="grid gap-1.5 px-3 py-2.5">
      <div className="flex items-center gap-3">
        <div className="grid min-w-0 flex-1">
          <span className="text-sm text-fg">
            {tool.label}{" "}
            <span className="text-muted">
              · {tool.purpose.charAt(0).toLowerCase() + tool.purpose.slice(1)}
            </span>
          </span>
          <span className="truncate text-xs text-faint">for {tool.sourceNames.join(", ")}</span>
        </div>
        <Badge mono>{mb(tool.sizeMb)}</Badge>
        {tool.auto ? (
          <Button
            size="sm"
            variant={tool.error ? "default" : "primary"}
            icon={tool.error ? RotateCw : ArrowDown}
            loading={tool.installing}
            onClick={onInstall}
          >
            {tool.installing ? "Installing…" : tool.error ? "Try again" : "Install"}
          </Button>
        ) : (
          <Button size="sm" icon={RotateCw} loading={checking} onClick={scanAgain}>
            Scan again
          </Button>
        )}
      </div>
      <code className="w-fit max-w-full truncate rounded-[var(--radius-small)] bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-muted">
        {tool.command}
      </code>
      {tool.note ? <p className="text-xs text-muted">{tool.note}</p> : null}
      {tool.error ? <p className="text-xs whitespace-pre-wrap text-bad">{tool.error}</p> : null}
    </li>
  );
}
