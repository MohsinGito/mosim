import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProject, useStudioExports } from "@/data/project";
import type { Destination } from "@/generated/Destination";
import type { EditDoc } from "@/generated/EditDoc";
import type { ExportFit } from "@/generated/ExportFit";
import type { ExportJob } from "@/generated/ExportJob";
import type { ExportOutput } from "@/generated/ExportOutput";
import type { ExportPlan } from "@/generated/ExportPlan";
import type { ExportRequest } from "@/generated/ExportRequest";
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  InspectorSection,
  Meter,
  PropGrid,
  PropLabel,
  Segmented,
  Select,
  Skeleton,
} from "@/kit";
import {
  ArrowLeft,
  Check,
  CircleAlert,
  CircleCheck,
  FolderOpen,
  Trash2,
  Upload,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { cancelExport, ExportPreviewer, startExports } from "../engine/exports";
import { timecode } from "../engine/time";
import { useStudioFormats } from "../formats";

/*
 * Export (plan `studio-video`, Phase 5; mockup `.mockups/studio-export.html`): pick where the
 * video is going, see each shape before exporting, check the place's rules, and follow the
 * queue. Exports run in the background and keep going when the editor closes.
 */

const GROUPS = [
  ["stores", "Stores"],
  ["social", "Social"],
  ["files", "Files"],
] as const;

const FITS = [
  { value: "fill" as const, label: "Fill the frame" },
  { value: "whole" as const, label: "Whole picture" },
];

const mb = (b: number) => (b >= 10e6 ? `${Math.round(b / 1e6)} MB` : `${(b / 1e6).toFixed(1)} MB`);
const len = (us: number) => timecode(us, 1).replace(/\.\d+$/, "");

/** A tiny outline of a shape. */
function ShapeIcon({ w, h }: { w: number; h: number }) {
  const k = 18 / Math.max(w, h);
  return (
    <span className="grid w-6 flex-none place-items-center">
      <i
        className="block rounded-[2px] border-[1.5px] border-current"
        style={{ width: Math.max(6, w * k), height: Math.max(6, h * k) }}
      />
    </span>
  );
}

function Still({
  previewer,
  project,
  doc,
  output,
  t,
  height,
}: {
  previewer: ExportPreviewer | null;
  project: string;
  doc: EditDoc;
  output: ExportOutput;
  t: number;
  height: number;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const width = Math.round((height * output.width) / output.height);
  useEffect(() => {
    if (!previewer) return;
    let live = true;
    let made: string | null = null;
    setFailed(null);
    previewer
      .still(
        project,
        doc,
        { width: output.width, height: output.height, fit: output.fit },
        Math.min(t, Math.max(0, output.lengthUs - 1)),
        width * 2,
      )
      .then((b) => {
        if (!live) return;
        made = URL.createObjectURL(b);
        setUrl(made);
      })
      .catch((e: Error) => live && setFailed(e.message));
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [previewer, project, doc, output.width, output.height, output.fit, output.lengthUs, t, width]);
  return (
    <div
      className="relative overflow-hidden rounded-md border border-line-2 bg-stage"
      style={{ width, height }}
    >
      {url ? <img src={url} alt="" className="h-full w-full object-cover" /> : null}
      {failed ? (
        <span className="absolute inset-0 grid place-items-center p-2 text-center text-2xs text-faint">
          {failed}
        </span>
      ) : null}
    </div>
  );
}

function verdict(o: ExportOutput): { tone: "ok" | "warn"; text: string } {
  const bad = o.checks.find((c) => !c.ok);
  if (bad) return { tone: "warn", text: bad.label };
  return { tone: "ok", text: o.checks.length ? "Store will accept" : "Ready" };
}

function JobRow({ job, project, root }: { job: ExportJob; project: string; root?: string }) {
  const running = job.state === "rendering" || job.state === "waiting" || job.state === "saving";
  const reveal =
    root && window.mosim?.reveal
      ? () => void window.mosim?.reveal(`${root}/${job.path}`)
      : undefined;
  const failedChecks = job.checks.filter((c) => !c.ok);
  let status: React.ReactNode;
  if (job.state === "waiting") status = <span className="text-faint">waiting</span>;
  else if (job.state === "rendering")
    status = <span className="font-mono text-accent">{Math.round(job.progress * 100)}%</span>;
  else if (job.state === "saving") status = <span className="text-faint">saving</span>;
  else if (job.state === "done")
    status = failedChecks.length ? (
      <span className="text-warn" title={failedChecks.map((c) => c.label).join("\n")}>
        {failedChecks[0]?.label}
      </span>
    ) : (
      <span className="text-faint">{mb(job.bytes)}</span>
    );
  else status = <span className="text-bad">{job.error ?? "Stopped"}</span>;
  return (
    <div className="grid grid-cols-[minmax(0,3fr)_minmax(48px,1fr)_minmax(0,2fr)_auto] items-center gap-3 border-line border-b px-3 py-2 text-xs">
      <span className="truncate">
        {job.editName} · {job.output.name}{" "}
        <span className="text-faint">
          {job.output.width}×{job.output.height}
        </span>
      </span>
      <Meter
        value={job.state === "done" ? 1 : job.progress}
        max={1}
        tone={job.state === "done" ? "ok" : job.state === "failed" ? "bad" : "accent"}
      />
      <span className="truncate">{status}</span>
      <span className="flex justify-end gap-1">
        {running ? (
          <Button size="sm" variant="ghost" onClick={() => void cancelExport(project, job.id)}>
            Cancel
          </Button>
        ) : (
          <>
            {job.state === "done" && reveal ? (
              <IconButton icon={FolderOpen} label="Show file" onClick={reveal} />
            ) : null}
            <IconButton
              icon={Trash2}
              label={job.state === "done" ? "Delete the file" : "Remove"}
              onClick={() =>
                void rpc("studio.exportRemove", { project, job: job.id }).catch((e: Error) =>
                  toast.error(e.message),
                )
              }
            />
          </>
        )}
      </span>
    </div>
  );
}

export function ExportView({
  project,
  id,
  doc,
  t,
  head,
  onBack,
}: {
  project: string;
  id: string;
  doc: EditDoc;
  /** Where the playhead is: the moment the shape stills show. */
  t: number;
  head: HTMLElement | null;
  onBack: () => void;
}) {
  const info = useProject();
  const jobs = useStudioExports();
  const [picked, setPicked] = useState<Set<string>>(() => new Set(["youtube"]));
  const [shown, setShown] = useState("youtube");
  // An edit made for a format exports to the format's destinations as one set.
  const formats = useStudioFormats();
  const set = formats.find((f) => f.id === doc.format)?.destinations;
  const setKey = set?.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: once the format's set is known
  useEffect(() => {
    if (!set?.length) return;
    setPicked(new Set(set));
    setShown(set[0] ?? "youtube");
  }, [setKey]);
  const [asks, setAsks] = useState<Record<string, ExportRequest>>({});
  const [plan, setPlan] = useState<ExportPlan | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [previewer, setPreviewer] = useState<ExportPreviewer | null>(null);
  const [busy, setBusy] = useState(false);
  const docRef = useRef(doc);
  docRef.current = doc;

  useEffect(() => {
    const p = new ExportPreviewer();
    setPreviewer(p);
    return () => p.destroy();
  }, []);

  // The plan follows the edit (it's saved before it's read here) and the sizes picked.
  const askList = useMemo(() => Object.values(asks), [asks]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-plan when the edit changes
  useEffect(() => {
    let live = true;
    rpc("studio.exportPlan", { project, id, outputs: askList })
      .then((p) => live && setPlan(p))
      .catch((e: Error) => live && setFailed(e.message));
    return () => {
      live = false;
    };
  }, [project, id, askList, doc]);

  const outputs = useMemo(() => {
    const m = new Map<string, ExportOutput>();
    for (const o of plan?.outputs ?? []) m.set(o.destination, o);
    return m;
  }, [plan]);
  const dests = plan?.destinations ?? [];
  const chosen = dests.filter((d) => picked.has(d.id));
  const shownDest = dests.find((d) => d.id === shown);
  const shownOut = outputs.get(shown);
  const mine = (jobs ?? []).filter((j) => j.edit === id);

  const toggle = (d: Destination) => {
    setShown(d.id);
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(d.id)) n.delete(d.id);
      else n.add(d.id);
      return n;
    });
  };

  const ask = (dest: string, patch: Partial<ExportRequest>) =>
    setAsks((a) => ({ ...a, [dest]: { ...(a[dest] ?? { destination: dest }), ...patch } }));

  const go = async () => {
    if (!chosen.length) return;
    setBusy(true);
    try {
      const reqs = chosen.map((d) => {
        const o = outputs.get(d.id);
        return {
          destination: d.id,
          ...(o ? { width: o.width, height: o.height, fit: o.fit } : {}),
        };
      });
      await startExports(project, id, reqs);
      toast.success(
        reqs.length === 1 ? "Exporting in the background" : `Exporting ${reqs.length} videos`,
      );
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const total = chosen.reduce((n, d) => n + (outputs.get(d.id)?.lengthUs ?? 0), 0);
  const shapeDiffers =
    shownOut &&
    Math.abs(shownOut.width / shownOut.height - doc.settings.width / doc.settings.height) > 0.01;

  const headBar = head
    ? createPortal(
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={onBack}>
            Back to the edit
          </Button>
          {chosen.length ? (
            <span className="text-2xs text-faint">
              {chosen.length === 1 ? "1 video" : `${chosen.length} videos`} · about{" "}
              {Math.max(1, Math.round(total / 60e6))} min
            </span>
          ) : null}
          <Button
            size="sm"
            variant="primary"
            icon={Upload}
            disabled={!chosen.length || busy}
            onClick={() => void go()}
          >
            {chosen.length > 1 ? `Export ${chosen.length}` : "Export"}
          </Button>
        </div>,
        head,
      )
    : null;

  if (failed) {
    return (
      <>
        {headBar}
        <EmptyState art="film" title="Export can't open">
          {failed}
        </EmptyState>
      </>
    );
  }
  if (!plan) return <Skeleton lines={6} className="p-8" />;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[260px_minmax(0,1fr)_300px]">
      {headBar}
      <aside className="flex min-h-0 flex-col overflow-y-auto border-line border-r p-2">
        <div className="px-2 pt-1 pb-2 font-medium text-sm">Where is it going?</div>
        {GROUPS.map(([g, label]) => (
          <div key={g} className="flex flex-col gap-0.5">
            <div className="px-2 pt-3 pb-1 text-2xs text-faint uppercase tracking-wide">
              {label}
            </div>
            {dests
              .filter((d) => d.group === g)
              .map((d) => {
                const o = outputs.get(d.id);
                const on = picked.has(d.id);
                return (
                  <button
                    type="button"
                    key={d.id}
                    onClick={() => toggle(d)}
                    className={cn(
                      "flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-muted hover:bg-surface",
                      shown === d.id && "bg-selected text-fg",
                    )}
                  >
                    <span
                      className={cn(
                        "grid size-3.5 flex-none place-items-center rounded-[3px] border border-line-2",
                        on && "border-accent bg-accent text-accent-fg",
                      )}
                    >
                      {on ? <Check className="size-2.5" /> : null}
                    </span>
                    {o ? <ShapeIcon w={o.width} h={o.height} /> : null}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs">{d.name}</span>
                      <span className="block truncate text-2xs text-faint">{d.summary}</span>
                    </span>
                  </button>
                );
              })}
          </div>
        ))}
      </aside>

      <section className="flex min-h-0 flex-col">
        <div className="flex items-center border-line border-b px-3 py-2">
          <span className="font-medium text-sm">How each one will look</span>
          <span className="ml-2 text-2xs text-faint">at {timecode(t, doc.settings.fps)}</span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto bg-bg-2">
          {chosen.length ? (
            <div className="flex flex-wrap items-end justify-center gap-5 p-6">
              {chosen.map((d) => {
                const o = outputs.get(d.id);
                if (!o) return null;
                const v = verdict(o);
                return (
                  <button
                    type="button"
                    key={d.id}
                    onClick={() => setShown(d.id)}
                    className={cn(
                      "flex flex-col items-center gap-1.5 rounded-lg p-1.5",
                      shown === d.id && "bg-selected",
                    )}
                  >
                    <Still
                      previewer={previewer}
                      project={project}
                      doc={doc}
                      output={o}
                      t={t}
                      height={o.height >= o.width ? 300 : 190}
                    />
                    <span className="text-2xs text-muted">
                      {d.name} · {len(o.lengthUs)}
                    </span>
                    <Badge tone={v.tone}>{v.text}</Badge>
                  </button>
                );
              })}
            </div>
          ) : (
            <EmptyState art="film" title="Pick where it's going">
              Tick a store, a site or a file on the left.
            </EmptyState>
          )}
        </div>
        <div className="flex items-center border-line border-t px-3 py-2">
          <span className="font-medium text-sm">Export queue</span>
          <span className="flex-1" />
          <span className="text-2xs text-faint">Uses the computer's video chip</span>
        </div>
        <div className="max-h-56 flex-none overflow-y-auto">
          {mine.length ? (
            mine.map((j) => (
              <JobRow key={j.id} job={j} project={project} {...(info ? { root: info.root } : {})} />
            ))
          ) : (
            <div className="px-3 py-3 text-2xs text-faint">
              Nothing exported from this edit yet.
            </div>
          )}
        </div>
      </section>

      <aside className="flex min-h-0 flex-col overflow-y-auto border-line border-l">
        {shownDest && shownOut ? (
          <>
            <div className="border-line border-b px-3 py-2.5 font-medium text-sm">
              {shownDest.name}
            </div>
            <InspectorSection title="Video">
              <PropGrid>
                <PropLabel>Size</PropLabel>
                {shownDest.sizes.length > 1 ? (
                  <Select
                    size="sm"
                    label="Size"
                    value={`${shownOut.width}x${shownOut.height}`}
                    onChange={(v) => {
                      const [w, h] = v.split("x").map(Number);
                      ask(shownDest.id, { width: w as number, height: h as number });
                    }}
                    options={shownDest.sizes.map(([w, h]) => ({
                      value: `${w}x${h}`,
                      label: `${w} × ${h}`,
                    }))}
                  />
                ) : (
                  <span className="text-xs">
                    {shownOut.width} × {shownOut.height}
                  </span>
                )}
                <PropLabel>Frame rate</PropLabel>
                <span className="text-xs">{Math.round(shownOut.fps * 100) / 100} fps</span>
                <PropLabel>Length</PropLabel>
                <span className="text-xs">
                  {len(shownOut.lengthUs)}
                  {shownOut.trimmed ? (
                    <span className="text-faint"> · the end is cut to fit</span>
                  ) : null}
                </span>
                <PropLabel>Format</PropLabel>
                <span className="text-xs">MP4 · H.264</span>
              </PropGrid>
            </InspectorSection>
            {shapeDiffers ? (
              <InspectorSection title="Fit">
                <div className="flex flex-col gap-1.5">
                  <Segmented<ExportFit>
                    size="sm"
                    value={shownOut.fit}
                    onChange={(fit) => ask(shownDest.id, { fit })}
                    options={FITS}
                  />
                  <span className="text-2xs text-faint">
                    {shownOut.fit === "fill"
                      ? "Recordings slide to keep the game's hero in view."
                      : "The whole picture, with bars."}
                  </span>
                </div>
              </InspectorSection>
            ) : null}
            <InspectorSection title="Sound">
              <span className="text-xs">
                {shownOut.loudness === null
                  ? "As mixed"
                  : `Evened to ${shownOut.loudness} LUFS, peaks under −1 dB`}
              </span>
            </InspectorSection>
            {shownOut.checks.length ? (
              <InspectorSection title={`${shownDest.name.split(" ")[0]} check`}>
                <div className="flex flex-col gap-1.5">
                  {shownOut.checks.map((c) => (
                    <div key={c.label} className="flex items-start gap-1.5 text-xs">
                      {c.ok ? (
                        <CircleCheck className="mt-px size-3.5 flex-none text-ok" />
                      ) : (
                        <CircleAlert className="mt-px size-3.5 flex-none text-warn" />
                      )}
                      <span>{c.label}</span>
                    </div>
                  ))}
                  {shownDest.source ? (
                    <a
                      href={shownDest.source}
                      target="_blank"
                      rel="noreferrer"
                      className="text-2xs text-faint underline"
                    >
                      Where these rules come from
                    </a>
                  ) : null}
                </div>
              </InspectorSection>
            ) : null}
            {shownDest.note ? (
              <div className="px-3 py-2 text-2xs text-faint">{shownDest.note}</div>
            ) : null}
          </>
        ) : null}
      </aside>
    </div>
  );
}
