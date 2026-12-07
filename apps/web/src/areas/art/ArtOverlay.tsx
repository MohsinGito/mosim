import { useCallback, useEffect, useState } from "react";
import { useArt } from "@/data/project";
import { runJob } from "@/dock/ask";
import type { ArtRequest } from "@/generated/ArtRequest";
import { AreaBar, Badge, Button, IconButton, Markdown, Resizable } from "@/kit";
import { FileText, X } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { ArtEditor } from "./ArtEditor";
import { plainArt } from "./images";

/**
 * One art request open over whatever area is showing (opened from a task, the dock, a link, the
 * gallery): the Art editor with the request it was drawn from beside it. The dock stays usable,
 * so Edit and comments work as in the Art tab. Renders nothing when none is open.
 */
export function ArtOverlay() {
  const open = useApp((s) => s.art);
  const openArt = useApp((s) => s.openArt);
  const closeArt = useApp((s) => s.closeArt);
  const arts = useArt();
  const [doc, setDoc] = useState(false);
  const plain = open ? plainArt(open.id) : undefined;
  const request = plain ?? (open ? arts?.find((a) => a.id === open.id) : undefined);
  // Deleted (or never there) once the list is in: close.
  const gone = Boolean(open && arts && !request);
  useEffect(() => {
    if (gone) closeArt();
  }, [gone, closeArt]);
  const onImage = useCallback(
    (img: string) => {
      if (open) openArt(open.id, img);
    },
    [open, openArt],
  );
  if (!open || !request) return null;
  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-bg">
      <AreaBar
        actions={
          <>
            {doc || plain ? null : (
              <Button size="sm" icon={FileText} onClick={() => setDoc(true)}>
                Request
              </Button>
            )}
            <IconButton icon={X} label="Close" size="sm" onClick={closeArt} />
          </>
        }
        search={
          <span className="flex min-w-0 items-center gap-3">
            <span className="truncate text-sm font-medium text-fg">{request.title}</span>
            {plain ? (
              <span className="truncate font-mono text-xs text-faint">{request.path}</span>
            ) : (
              <>
                <span className="truncate font-mono text-xs text-faint">{request.id}</span>
                <Badge tone={request.status === "failed" ? "bad" : "neutral"}>
                  {request.status}
                </Badge>
              </>
            )}
          </span>
        }
      />
      <div className="flex min-h-0 flex-1">
        <ArtEditor
          key={request.id}
          request={request}
          plain={Boolean(plain)}
          image={open.img}
          onImage={onImage}
          onClose={closeArt}
          onJob={(j) => void runJob(j)}
        />
        {doc ? <RequestPane request={request} onClose={() => setDoc(false)} /> : null}
      </div>
    </div>
  );
}

/** What was sent to be drawn: where it goes, its size and the prompt. */
function RequestPane({ request: r, onClose }: { request: ArtRequest; onClose: () => void }) {
  const rows: [string, string][] = [
    ...(r.slot.for ? [["For", r.slot.for] as [string, string]] : []),
    ...(r.size ? [["Size", `${r.size[0]} × ${r.size[1]}`] as [string, string]] : []),
    ...(r.target ? [["Goes to", r.target] as [string, string]] : []),
    ...(r.created ? [["Asked", r.created] as [string, string]] : []),
  ];
  return (
    <Resizable
      as="aside"
      id="art.request"
      edge="left"
      size={340}
      min={240}
      max={640}
      className="flex flex-col gap-3 overflow-auto border-l border-line bg-surface p-4"
    >
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-medium text-faint">Request</h3>
        <IconButton icon={X} label="Close" size="sm" onClick={onClose} />
      </div>
      {rows.length > 0 ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-2xs">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-faint">{k}</dt>
              <dd className="truncate text-muted" title={v}>
                {v}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      <Markdown dense>{r.prompt}</Markdown>
      <p className="truncate font-mono text-2xs text-faint" title={r.path}>
        {r.path}
      </p>
    </Resizable>
  );
}
