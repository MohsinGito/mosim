import { useEffect, useMemo, useRef, useState } from "react";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { RunSection } from "@/generated/RunSection";
import { Skeleton } from "@/kit";
import { fileUrl } from "@/lib/core";
import { usePreferences } from "@/stores/preferences";
import { ActionDialog, type ActionRequest } from "./ActionDialog";
import { PAGE, pageDoc, readAsk } from "./pageKit";

/**
 * A page the agent designed for this game (`views/<id>.html`), in a closed frame. It reaches the
 * game only through `window.mosim`: reads run the section's adapter (sandboxed, cached), and an
 * action opens Mosim's preview-then-apply dialog, so nothing changes without the user.
 */
export function CustomPage({ section, path }: { section: RunSection; path: string }) {
  const projectId = useProjectId();
  const frame = useRef<HTMLIFrameElement>(null);
  const theme = usePreferences((s) => `${s.theme}/${s.accent}`);
  const file = useRpc("file.read", projectId ? { project: projectId, path } : null);
  const [action, setAction] = useState<(ActionRequest & { reply: number }) | null>(null);
  const applied = useRef(false);
  const text = file.data?.text;
  // biome-ignore lint/correctness/useExhaustiveDependencies: rebuilt when the theme changes.
  const doc = useMemo(
    () => (text === undefined ? null : pageDoc(text, section.id)),
    [text, section.id, theme],
  );

  const reply = (id: number, body: { value?: unknown; error?: string }) =>
    frame.current?.contentWindow?.postMessage({ kit: PAGE, id, ...body }, "*");

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reply` reads the frame each time.
  useEffect(() => {
    if (!projectId) return;
    const on = async (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const ask = readAsk(e.data);
      if (!ask) return;
      try {
        if (ask.kind === "call") {
          const res = await rpc("ops.call", {
            project: projectId,
            section: section.id,
            fn: ask.fn,
            args: ask.args,
            maxAge: ask.fresh ? 0 : section.refresh,
          });
          reply(ask.id, { value: res.value });
        } else if (ask.kind === "read") {
          const res = await rpc("file.read", { project: projectId, path: ask.path });
          reply(ask.id, {
            value: ask.path.endsWith(".json") ? JSON.parse(res.text) : res.text,
          });
        } else if (ask.kind === "file") {
          reply(ask.id, { value: fileUrl(projectId, ask.path) });
        } else {
          applied.current = false;
          setAction({
            reply: ask.id,
            section: section.id,
            fn: ask.fn,
            title: ask.title ?? ask.fn,
            args: ask.args,
            confirm: ask.confirm,
            schema: ask.schema ? { schema: ask.schema, root: ask.schema } : undefined,
          });
        }
      } catch (err) {
        reply(ask.id, { error: (err as Error).message });
      }
    };
    const listener = (e: MessageEvent) => void on(e);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [projectId, section.id, section.refresh]);

  if (file.error) {
    return <p className="p-6 text-sm text-bad">{file.error.message}</p>;
  }
  if (!doc) return <Skeleton lines={6} className="p-8" />;
  return (
    <>
      <iframe
        ref={frame}
        key={section.adapter.hash ?? ""}
        title={path}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={doc}
        className="min-h-0 w-full min-w-0 flex-1 border-0 bg-bg"
      />
      <ActionDialog
        request={action}
        onApplied={(result) => {
          applied.current = true;
          if (action) reply(action.reply, { value: { applied: true, result } });
        }}
        onClose={() => {
          if (action && !applied.current) reply(action.reply, { value: { applied: false } });
          setAction(null);
        }}
      />
    </>
  );
}

/** A page's name in a tab: `sales-week` → "Sales week". */
export function pageName(id: string): string {
  const text = id.replace(/[-_]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
