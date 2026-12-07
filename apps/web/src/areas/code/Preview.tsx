import { useEffect, useState } from "react";
import { Viewer3D } from "@/areas/characters/Viewer3D";
import { PanZoom, type PanZoomView } from "@/areas/play/PanZoom";
import { topics } from "@/data/project";
import { useTopic } from "@/data/topics";
import type { FileVersions } from "@/generated/FileVersions";
import { EmptyState, Select, Spinner } from "@/kit";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import type { PreviewKind } from "./kinds";

/**
 * A file that isn't text, shown the way it is meant to be seen: a picture, a video, a sound, a 3D
 * model or a font. Follows the file when it changes on disk (its URL carries the file's version).
 */
export function Preview({
  project,
  path,
  kind,
  onInfo,
}: {
  project: string;
  path: string;
  kind: PreviewKind;
  /** A short line for the path bar (`512 × 256`, `2 clips`). */
  onInfo: (info: string | null) => void;
}) {
  // Re-render when any file changes, so `fileUrl` picks up the new version.
  useTopic<FileVersions>(topics.part(project, "files"));
  const url = fileUrl(project, path);
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared per file
  useEffect(() => {
    onInfo(null);
  }, [path]);

  switch (kind) {
    case "image":
      return <ImageView id={`${project}:${path}`} url={url} onInfo={onInfo} />;
    case "video":
      return (
        <Stage>
          {/* biome-ignore lint/a11y/useMediaCaption: the game's own files have no captions */}
          <video
            key={url}
            src={url}
            controls
            className="max-h-full max-w-full rounded-[var(--radius-control)] shadow-raised"
            onLoadedMetadata={(e) =>
              onInfo(`${e.currentTarget.videoWidth} × ${e.currentTarget.videoHeight}`)
            }
          />
        </Stage>
      );
    case "audio":
      return (
        <Stage>
          <div className="flex w-[min(520px,90%)] flex-col items-center gap-4 rounded-[var(--radius-sheet)] border border-line bg-surface p-6 shadow-raised">
            <span className="max-w-full truncate text-sm font-medium text-fg">
              {path.split("/").pop()}
            </span>
            {/* biome-ignore lint/a11y/useMediaCaption: the game's own files have no captions */}
            <audio
              key={url}
              src={url}
              controls
              className="w-full"
              onLoadedMetadata={(e) => onInfo(seconds(e.currentTarget.duration))}
            />
          </div>
        </Stage>
      );
    case "model":
      return <ModelView url={url} onInfo={onInfo} />;
    case "font":
      return <FontView url={url} onInfo={onInfo} />;
  }
}

/** Centres what it shows on the area's background. */
function Stage({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn("grid min-h-0 min-w-0 flex-1 place-items-center overflow-auto p-6", className)}
    >
      {children}
    </div>
  );
}

function seconds(total: number): string {
  if (!Number.isFinite(total)) return "";
  const m = Math.floor(total / 60);
  const s = Math.round(total % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Each picture's zoom and pan, kept while Mosim runs, so switching tabs or areas doesn't reset it. */
const views = new Map<string, PanZoomView>();

/**
 * The picture on a canvas you can zoom (pinch, ⌘/Ctrl-scroll, − / +) and drag around; the
 * percentage goes back to fit. Small pictures start at their real size; zoomed-in pixels stay
 * sharp. Transparent parts show a checkerboard.
 */
function ImageView({
  id,
  url,
  onInfo,
}: {
  id: string;
  url: string;
  onInfo: (info: string | null) => void;
}) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      // SVGs without a size report 0: give them a sensible one.
      const w = img.naturalWidth || 256;
      const h = img.naturalHeight || 256;
      setSize({ w, h });
      onInfo(`${img.naturalWidth} × ${img.naturalHeight}`);
    };
    img.onerror = () => !cancelled && setFailed(true);
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [url, onInfo]);
  if (failed) return <EmptyState title="This picture can't be shown" />;
  if (!size) {
    return (
      <Stage>
        <Spinner />
      </Stage>
    );
  }
  return (
    <PanZoom
      width={size.w}
      height={size.h}
      max={64}
      fitMax={1}
      initial={views.get(id)}
      onView={(view) => views.set(id, view)}
    >
      {(scale) => (
        <img
          src={url}
          alt=""
          draggable={false}
          width={size.w * scale}
          height={size.h * scale}
          className="pointer-events-none max-w-none shadow-raised"
          style={{
            imageRendering: scale >= 2 ? "pixelated" : "auto",
            backgroundImage:
              "conic-gradient(var(--surface-2) 25%, var(--surface) 0 50%, var(--surface-2) 0 75%, var(--surface) 0)",
            backgroundSize: "16px 16px",
          }}
        />
      )}
    </PanZoom>
  );
}

/** A glTF model you can turn around, with its animations to play. */
function ModelView({ url, onInfo }: { url: string; onInfo: (info: string | null) => void }) {
  const [clips, setClips] = useState<string[]>([]);
  const [clip, setClip] = useState("");
  const [error, setError] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset per model
  useEffect(() => {
    setClips([]);
    setClip("");
    setError(null);
  }, [url]);
  if (error) return <EmptyState title="This model can't be shown">{error}</EmptyState>;
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <Viewer3D
        key={url}
        url={url}
        clip={clip || undefined}
        className="min-h-0 min-w-0 flex-1"
        onClips={(names) => {
          setClips(names);
          onInfo(
            !names.length
              ? null
              : names.length === 1
                ? "1 animation"
                : `${names.length} animations`,
          );
        }}
        onError={setError}
      />
      {clips.length ? (
        <div className="absolute top-3 left-3">
          <Select
            size="sm"
            label="Animation"
            value={clip || "_none"}
            onChange={(v) => setClip(v === "_none" ? "" : v)}
            options={[
              { value: "_none", label: "No animation" },
              ...clips.map((c) => ({ value: c, label: c })),
            ]}
          />
        </div>
      ) : null}
    </div>
  );
}

const SAMPLE = "The quick brown fox jumps over the lazy dog";
const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 !?&@#%*()";

/** The font's letters at a few sizes. Loaded from its bytes, so no font URL has to be allowed. */
function FontView({ url, onInfo }: { url: string; onInfo: (info: string | null) => void }) {
  const [family, setFamily] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let face: FontFace | null = null;
    let cancelled = false;
    setFamily(null);
    setError(null);
    const name = `mosim-preview-${Math.random().toString(36).slice(2)}`;
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`The file couldn't be read (${r.status}).`);
        return r.arrayBuffer();
      })
      .then((bytes) => new FontFace(name, bytes).load())
      .then((loaded) => {
        if (cancelled) return;
        face = loaded;
        document.fonts.add(loaded);
        setFamily(name);
        onInfo(null);
      })
      .catch((e: Error) => !cancelled && setError(e.message || "This font can't be read."));
    return () => {
      cancelled = true;
      if (face) document.fonts.delete(face);
    };
  }, [url, onInfo]);

  if (error) return <EmptyState title="This font can't be shown">{error}</EmptyState>;
  if (!family) {
    return (
      <Stage>
        <Spinner />
      </Stage>
    );
  }
  return (
    <div
      className="min-h-0 min-w-0 flex-1 overflow-auto p-8 text-fg"
      style={{ fontFamily: family }}
    >
      <p className="mb-8 text-2xl leading-relaxed break-words">{GLYPHS}</p>
      {[48, 32, 24, 16, 12].map((size) => (
        <div key={size} className="mb-5 flex items-baseline gap-4">
          <span className="w-8 shrink-0 font-sans text-xs text-faint tabular-nums">{size}</span>
          <span className="min-w-0 truncate" style={{ fontSize: size, lineHeight: 1.35 }}>
            {SAMPLE}
          </span>
        </div>
      ))}
    </div>
  );
}
