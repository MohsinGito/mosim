import type { Rect } from "@mosim/runtime";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Commentable } from "@/comments";
import { useProjectId } from "@/data/project";
import { cn } from "@/lib/utils";
import { usePlay } from "@/stores/play";
import { frameSurface } from "./comment";
import { useDevProc } from "./DevServer";
import { useKeepTypingFocus } from "./keepFocus";
import { type Session, sendLink } from "./link";

export type Zoom = "fit" | "50" | "100";

/** Mosim's mute works where the game gets a browser tab of its own: the desktop app. */
/** A device screen's corner radius at any size: a phone's round corners, a monitor's slight ones. */
export function screenRadius(kind: "phone" | "tablet" | "desktop") {
  return kind === "phone" ? 30 : kind === "tablet" ? 18 : 4;
}

export const CAN_MUTE = typeof window !== "undefined" && !!window.mosim;

/** Measures an element's content box. */
export function useBox<T extends HTMLElement>(): [
  React.RefObject<T | null>,
  { w: number; h: number },
] {
  const ref = useRef<T>(null);
  const [box, setBox] = useState({ w: 800, h: 600 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setBox({ w: e.contentRect.width, h: e.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, box];
}

export function scaleFor(zoom: Zoom, box: { w: number; h: number }, w: number, h: number) {
  if (zoom === "50") return 0.5;
  if (zoom === "100") return 1;
  return Math.max(0.1, Math.min((box.w - 32) / w, (box.h - 32) / h, 2));
}

interface FrameProps {
  src: string;
  /** Canvas size in CSS pixels (the device, or the pane in Scene view). */
  width: number;
  height: number;
  scale: number;
  /** A phone bezel around the canvas. */
  bezel?: boolean;
  /** Round the canvas's own corners (it fills a device's screen drawn around it). */
  radius?: number;
  /** The canvas sits on the stage the way a scene's does (a Scenario in Scene view). */
  flat?: boolean;
  session?: Session | undefined;
  selected?: string | null;
  safe?: [number, number, number, number] | undefined;
  showSafe?: boolean;
  showBounds?: boolean;
  showLint?: boolean;
  /** Called with an actor and canvas point when one is dropped on the canvas. */
  onDrop?: (actor: string, x: number, y: number) => void;
  /** Bumped to reload the iframe. */
  nonce?: number;
  /** The size follows the pane: resize the running game in place instead of reloading it. */
  fluid?: boolean;
  /**
   * Whether the game's sound is off. Set, the desktop app runs the game in a `<webview>` and mutes
   * it with the browser's own mute; unset (the Scene view, the browser), a plain iframe.
   */
  muted?: boolean;
  children?: ReactNode;
  title: string;
}

/**
 * The game in an iframe (a `<webview>` in the desktop app when it has sound) at its real CSS size, scaled to fit, with Mosim's overlays drawn on top
 * from the rects the runtime reports: the selection, lint markers (hover says why), layout
 * bounds and the safe area.
 */
export function GameFrame(props: FrameProps) {
  const { width, height, scale, session, selected } = props;
  const dragging = usePlay((s) => s.dragging);
  const projectId = useProjectId();
  const overlay = useRef<HTMLDivElement>(null);
  // Loading before the server listens leaves a dead error page; wait, then load fresh.
  const proc = useDevProc();
  const waiting = proc?.port != null && !proc.portOpen;
  const { muted } = props;
  const webview = CAN_MUTE && muted !== undefined;
  const view = useRef<WebviewElement>(null);
  const ready = useRef(false);
  const mutedNow = useRef(!!muted);
  mutedNow.current = !!muted;
  const frame = useRef<HTMLIFrameElement>(null);
  const key = `${props.nonce ?? 0}-${props.src}${props.fluid ? "" : `-${width}x${height}`}`;
  useKeepTypingFocus(() => view.current ?? frame.current, `${key}-${webview}-${waiting}`);
  // The browser's mute, on the click and again after every load of the page.
  useEffect(() => {
    if (ready.current) view.current?.setAudioMuted(!!muted);
  }, [muted]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new key is a new <webview>
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    ready.current = false;
    const onReady = () => {
      ready.current = true;
      el.setAudioMuted(mutedNow.current);
    };
    el.addEventListener("dom-ready", onReady);
    return () => el.removeEventListener("dom-ready", onReady);
  }, [key, webview, waiting]);
  const point = (e: { clientX: number; clientY: number }) => {
    const r = overlay.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
  };
  const rects = session?.rects ?? {};
  const lint = props.showLint ? (session?.lint ?? []) : [];
  const byNode = new Map<string, string[]>();
  for (const i of lint)
    byNode.set(i.node, [...(byNode.get(i.node) ?? []), `${i.code}: ${i.message}`]);
  const box = (r: Rect) => ({
    left: r.x * scale,
    top: r.y * scale,
    width: r.w * scale,
    height: r.h * scale,
  });
  const sel = selected ? rects[selected] : undefined;
  const [st, sr, sb, sl] = props.safe ?? [0, 0, 0, 0];
  const interactive = dragging && props.onDrop;

  return (
    <div
      className={cn(
        "relative shrink-0 overflow-hidden bg-black",
        props.bezel && "rounded-[22px] border-[7px] border-bg-2",
      )}
      style={{
        ...(props.radius ? { borderRadius: props.radius } : {}),
        width: width * scale + (props.bezel ? 14 : 0),
        height: height * scale + (props.bezel ? 14 : 0),
      }}
    >
      {/* The view's progress card says what is happening meanwhile (RunProgress). */}
      {waiting ? null : webview ? (
        <webview
          key={key}
          ref={view}
          title={props.title}
          src={props.src}
          className="flex origin-top-left border-0 bg-black"
          style={{ width, height, transform: `scale(${scale})` }}
        />
      ) : (
        <iframe
          key={key}
          ref={frame}
          title={props.title}
          src={props.src}
          className="origin-top-left border-0 bg-black"
          style={{ width, height, transform: `scale(${scale})` }}
          allow="autoplay; fullscreen; gamepad"
        />
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a pointer overlay over the canvas for drops; the keyboard path is the hierarchy */}
      <div
        ref={overlay}
        className={cn("absolute inset-0", interactive ? "cursor-crosshair" : "pointer-events-none")}
        onDragOver={(e) => {
          if (dragging) e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          const actor = e.dataTransfer.getData("application/x-mosim-actor") || dragging;
          if (actor && props.onDrop) {
            const p = point(e);
            props.onDrop(actor, p.x, p.y);
          }
        }}
      >
        {props.showSafe && (st || sr || sb || sl) ? (
          <>
            <div className="absolute inset-x-0 top-0 bg-bad/10" style={{ height: st * scale }} />
            <div className="absolute inset-x-0 bottom-0 bg-bad/10" style={{ height: sb * scale }} />
            <div className="absolute inset-y-0 left-0 bg-bad/10" style={{ width: sl * scale }} />
            <div className="absolute inset-y-0 right-0 bg-bad/10" style={{ width: sr * scale }} />
          </>
        ) : null}
        {props.showBounds
          ? Object.entries(rects).map(([id, r]) => (
              <div key={id} className="absolute border border-line-2/60" style={box(r)} />
            ))
          : null}
        {[...byNode.entries()].map(([id, why]) => {
          const r = rects[id];
          return r ? (
            <div
              key={id}
              title={why.join("\n")}
              className="pointer-events-auto absolute border-2 border-bad/80"
              style={box(r)}
            />
          ) : null;
        })}
        {sel && selected && !selected.startsWith("code:") ? (
          // The editor draws handles inside the canvas; this outline is for the Game view.
          <div className="absolute border-2 border-accent/70" style={box(sel)} />
        ) : null}
      </div>
      {props.children}
      <Commentable
        surface={frameSurface({
          src: props.src,
          title: props.title,
          size: [width, height],
          scale,
          session,
          pause: () => {
            if (projectId && session) void sendLink(projectId, session.id, { type: "pause" });
          },
        })}
      />
    </div>
  );
}
