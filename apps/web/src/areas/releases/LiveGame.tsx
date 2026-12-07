import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { visibleRect } from "@/comments/pictures";
import { dragRef } from "@/data/attach";
import { useProjectId } from "@/data/project";
import type { Scenario } from "@/generated/Scenario";
import { IconButton, SearchInput, Spinner } from "@/kit";
import {
  Camera,
  MaximizeIcon,
  PanelLeft,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Smartphone,
  Volume2,
  VolumeX,
  X,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useGame } from "@/stores/game";
import { usePlay } from "@/stores/play";
import { CAN_MUTE, screenRadius } from "../play/GameFrame";
import { DeviceSelect, useGameDevice, useSetPlayParams } from "../play/GameView";
import { sendLink, useDevUrl, usePlayParams, useSession } from "../play/link";
import { playScenarioInGame, useRunState } from "../play/RunState";
import { scenarioPicture, useScenariosState } from "../play/ScenarioTiles";
import { GameSlot } from "../play/SharedGame";
import type { PlanBoardState } from "./board";
import { startGesture } from "./board/gesture";

/** A game picture's width on the board; its height follows the device. */
const SHOT_W = 200;
/** The scenario list shows a search field from this many on. */
const FIND_FROM = 8;
/** The game's height: the default, the smallest, and where it's kept between visits. */
const GAME_H = 520;
const MIN_H = 380;
const SIZE_KEY = "mosim.liveGame.height";
/** The device's frame around the screen: just its rim, the screen fills the rest. */
const RIM = 6;

/** A monitor's stand under its screen. */
const STAND_H = 34;
/** Room taken around the game: above and below (the phone and canvas edge)… */
const CHROME_H = 40;
/** …and beside it (the phone, its tool bar and canvas edge), plus the Scenarios list while it's open. */
const CHROME_W = 24 + 56;
const LIST_GAP = 8;
const LIST_W = 232;

/**
 * The live game in the board's corner, open while the board's Live game tool is on: the shared
 * game on Play's device, the game's Scenarios to jump to, and the shutter that puts what it shows
 * on the board. Without a board (a task's review) it only plays: no device, list or shutter.
 */
export function LiveGame({
  plan,
  onClose,
  owner = "release-board",
  className,
}: {
  plan?: PlanBoardState;
  /** Closes it when there is no board to turn it off. */
  onClose?: () => void;
  /** The shared game's slot name: one per board that can show it. */
  owner?: string;
  className?: string;
}) {
  const projectId = useProjectId();
  const { device } = useGameDevice();
  const devUrl = useDevUrl();
  const game = useSession("game");
  const run = useRunState(game, true);

  const scenarios = useScenariosState()?.scenarios;
  // The Scenario the shared game is on (or about to be): the Game tab starting over clears it.
  const on = useGame((s) => s.on.game);
  const current = scenarios?.find((s) => s.id === on) ?? null;
  const [query, setQuery] = useState("");
  const [shooting, setShooting] = useState(false);
  const [flash, setFlash] = useState(false);
  const muted = usePlay((s) => s.muted);
  const [listOpen, setListOpen] = useState(false);
  const [wanted, setWanted] = useState(() => Number(localStorage.getItem(SIZE_KEY)) || GAME_H);
  const live = run.phase === "running";
  const aspect = device ? device.width / device.height : 250 / 460;
  const kind = device?.kind ?? "phone";
  const landscape = usePlayParams().land === "1";
  const setParams = useSetPlayParams();
  const radius = screenRadius(kind);
  // The device drawn around the screen, so the screen alone is what grows and shrinks.
  const shellH = RIM * 2 + (kind === "desktop" ? STAND_H : 0);
  const shellW = RIM * 2;
  // The frame's corner curve: the resize handle wraps it.
  const corner = radius + RIM;

  // The canvas the panel sits in: the game never grows past it.
  const panel = useRef<HTMLDivElement>(null);
  const [canvas, setCanvas] = useState<[number, number] | null>(null);
  useEffect(() => {
    const el = panel.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setCanvas([el.clientWidth, el.clientHeight]));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const maxHeight = canvas
    ? Math.max(
        MIN_H,
        Math.min(
          canvas[1] - CHROME_H - shellH,
          (canvas[0] - CHROME_W - shellW - (listOpen ? LIST_W + LIST_GAP : 0)) / aspect,
        ),
      )
    : Number.POSITIVE_INFINITY;
  const clamp = (h: number) => Math.round(Math.min(maxHeight, Math.max(MIN_H, h)));
  const height = clamp(wanted);
  const width = Math.round(height * aspect);

  const resize = (h: number) => {
    const next = clamp(h);
    setWanted(next);
    localStorage.setItem(SIZE_KEY, String(next));
  };

  // The corner handle: drag up and left to grow, down and right to shrink; a click toggles
  // between the default size and as big as the window allows.
  const startResize = (e: ReactPointerEvent<HTMLElement>) => {
    e.preventDefault();
    const h0 = height;
    startGesture(e, {
      threshold: 4,
      // Whichever way grows it more: up, or left (in height terms).
      onMove: (m) => resize(h0 + Math.max(-m.dy, -m.dx / aspect)),
      onEnd: (moved) => {
        if (!moved) resize(h0 >= maxHeight - 4 ? GAME_H : maxHeight);
      },
      onCancel: () => resize(h0),
    });
  };
  const paused = game?.status?.paused ?? false;

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (scenarios ?? [])
      .filter((s) => !q || s.id.includes(q) || (s.name ?? "").toLowerCase().includes(q))
      .sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "") || a.id.localeCompare(b.id));
    const out = new Map<string, Scenario[]>();
    for (const s of list) {
      const g = s.group ?? "";
      out.set(g, [...(out.get(g) ?? []), s]);
    }
    return [...out.entries()];
  }, [scenarios, query]);

  const playAt = (s: Scenario | null) => {
    if (s) playScenarioInGame(s.id);
    else useGame.getState().reload("game", null);
  };

  const snap = async () => {
    if (!plan || !projectId || !device || shooting) return;
    setShooting(true);
    setFlash(true);
    window.setTimeout(() => setFlash(false), 180);
    const size: [number, number] = [SHOT_W, Math.round((SHOT_W * device.height) / device.width)];
    const title = current ? (current.name ?? current.id) : "Game";
    try {
      // Exactly what the live game here shows: the one shared game, drawn in this panel. In the
      // desktop app it is a <webview>; in a browser an <iframe>.
      const frame = document.querySelector<HTMLElement>(
        'webview[title="Game view"], iframe[title="Game view"]',
      );
      const r = frame ? visibleRect(frame) : null;
      if (!window.mosim?.capture) throw new Error("Pictures of the game need the desktop app.");
      if (!r) throw new Error("The game isn't showing yet.");
      const url = await window.mosim.capture({ x: r.x, y: r.y, width: r.width, height: r.height });
      if (!url) throw new Error("Couldn't take the picture. Try again.");
      const blob = await fetch(url).then((res) => res.blob());
      await plan.addFile({ type: "image", blob, ext: "png", size, title });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setShooting(false);
    }
  };

  const tool = "size-8 rounded-full text-muted hover:bg-surface-3 hover:text-fg";

  return (
    <div
      ref={panel}
      data-ui
      data-live
      className={cn("absolute right-3 bottom-3 z-[9] flex animate-rise items-end gap-2", className)}
    >
      {listOpen ? (
        <div
          className="relative self-stretch overflow-hidden rounded-[var(--radius-sheet)] border border-line-2 bg-surface/95 shadow-float backdrop-blur-md"
          style={{ width: LIST_W }}
        >
          <div className="absolute inset-0 flex flex-col">
            <div className="flex items-center gap-1.5 px-3 pt-2.5 pb-2">
              <span className="text-sm font-semibold text-fg">Scenarios</span>
              {scenarios?.length ? (
                <span className="text-2xs text-faint tabular-nums">{scenarios.length}</span>
              ) : null}
            </div>
            {(scenarios?.length ?? 0) >= FIND_FROM ? (
              <SearchInput
                value={query}
                onChange={setQuery}
                placeholder="Find"
                className="px-2 pb-2"
              />
            ) : null}
            <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1.5 pb-2">
              <ScenarioRow
                name="Play from start"
                on={current === null}
                onClick={() => playAt(null)}
                picture={null}
              />
              {groups.map(([group, list]) => (
                <div key={group} className="flex flex-col gap-0.5">
                  {group ? (
                    <div className="truncate px-2 pt-2.5 pb-1 text-2xs font-semibold text-faint">
                      {group.replaceAll("/", " · ")}
                    </div>
                  ) : null}
                  {list.map((s) => (
                    <ScenarioRow
                      key={s.id}
                      name={s.name ?? s.id}
                      on={current?.id === s.id}
                      picture={projectId ? (scenarioPicture(projectId, s) ?? "") : ""}
                      drag={`scenario:${s.id}`}
                      onClick={() => playAt(s)}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {/* The device around the game: a phone or tablet (metal rim, side buttons, camera) or a
          monitor on its stand. The game fills its screen at the picked size's shape; the shared
          game sits over the screen slot (above this panel); a flash says "taken". */}
      <div className="group/device relative flex flex-col items-center">
        {/* The resize handle, like an iPad window's: one thick rounded stroke wrapping the frame's
            top left corner just outside it. Drag it to resize, click to expand. */}
        <button
          type="button"
          aria-label="Resize"
          title="Drag to resize · click to expand"
          onPointerDown={startResize}
          className="absolute z-10 cursor-nwse-resize text-muted transition-colors hover:text-fg active:text-accent"
          style={{ top: -HANDLE, left: -HANDLE, width: corner + HANDLE, height: corner + HANDLE }}
        >
          <svg aria-hidden className="absolute inset-0 size-full overflow-visible" fill="none">
            <path
              d={handleArc(corner)}
              stroke="currentColor"
              strokeWidth={4}
              strokeLinecap="round"
            />
          </svg>
        </button>
        {kind === "phone" ? (
          <>
            <SideButton side="left" top={78} h={18} />
            <SideButton side="left" top={112} h={36} />
            <SideButton side="left" top={156} h={36} />
            <SideButton side="right" top={120} h={56} />
          </>
        ) : kind === "tablet" ? (
          <SideButton side="right" top={48} h={36} />
        ) : null}
        <div
          className={cn(
            "relative bg-gradient-to-br from-line-2 via-surface-3 to-line-2 shadow-float transition-shadow duration-200",
            flash && "shadow-[0_0_0_3px_var(--accent)]",
          )}
          style={{ padding: RIM, borderRadius: radius + RIM }}
        >
          <div className="relative overflow-hidden" style={{ width, height, borderRadius: radius }}>
            {devUrl ? (
              <GameSlot owner={owner} session="game" active bare className="relative size-full" />
            ) : (
              <p
                className="grid size-full place-items-center bg-black px-6 text-center text-sm text-muted"
                style={{ borderRadius: radius }}
              >
                The game has no run command yet.
              </p>
            )}
          </div>
        </div>
        {kind === "desktop" ? (
          <>
            <span className="h-6 w-16 bg-gradient-to-b from-surface-3 to-line-2" />
            <span className="h-2.5 w-40 rounded-t-md rounded-b-sm bg-gradient-to-b from-line-2 via-surface-3 to-line-2 shadow-float" />
          </>
        ) : null}
      </div>

      {/* The tool bar beside the phone, like an emulator's: window things on top, the game's below. */}
      <div className="flex flex-col items-center gap-1 self-start rounded-full border border-line-2 bg-surface/95 p-1 shadow-float backdrop-blur-md">
        <IconButton
          icon={X}
          label="Close"
          {...(plan ? { shortcut: "G" } : {})}
          tooltipSide="left"
          className={tool}
          onClick={() => (plan ? plan.setLive(false) : onClose?.())}
        />
        <IconButton
          icon={MaximizeIcon}
          label={height >= maxHeight - 4 ? "Smaller" : "Bigger"}
          tooltipSide="left"
          className={tool}
          onClick={() => resize(height >= maxHeight - 4 ? GAME_H : maxHeight)}
        />
        {plan ? (
          <>
            <IconButton
              icon={RotateCw}
              label={landscape ? "Portrait" : "Landscape"}
              tooltipSide="left"
              active={landscape}
              className={tool}
              onClick={() => setParams({ land: landscape ? undefined : "1" })}
            />
            <DeviceSelect
              custom={false}
              display={<Smartphone className="size-4" />}
              className="size-8 justify-center gap-0 rounded-full border-0 bg-transparent px-0 text-muted shadow-none hover:bg-surface-3 hover:text-fg [&>span:last-child]:hidden"
            />
            <IconButton
              tooltipSide="left"
              icon={PanelLeft}
              label={listOpen ? "Hide scenarios" : "Show scenarios"}
              active={listOpen}
              className={cn(tool, listOpen && "text-accent hover:text-accent")}
              onClick={() => setListOpen(!listOpen)}
            />
          </>
        ) : null}
        {CAN_MUTE ? (
          <IconButton
            tooltipSide="left"
            icon={muted ? VolumeX : Volume2}
            label={muted ? "Unmute" : "Mute"}
            className={tool}
            onClick={() => usePlay.getState().setMuted(!muted)}
          />
        ) : null}
        <span className="my-1 h-px w-5 bg-line-2" />
        <IconButton
          tooltipSide="left"
          icon={paused ? Play : Pause}
          label={paused ? "Resume" : "Pause"}
          disabled={!live}
          className={tool}
          onClick={() =>
            projectId && void sendLink(projectId, "game", { type: paused ? "play" : "pause" })
          }
        />
        <IconButton
          tooltipSide="left"
          icon={RefreshCw}
          label="Restart"
          disabled={!live}
          className={tool}
          onClick={() => playAt(current)}
        />
        {plan ? (
          <button
            type="button"
            aria-label="Take a picture"
            title="Take a picture"
            disabled={!live || shooting}
            onClick={() => void snap()}
            className="mt-0.5 grid size-8 place-items-center rounded-full bg-accent text-accent-fg transition-transform active:scale-95 disabled:opacity-45"
          >
            {shooting ? <Spinner className="size-4" /> : <Camera className="size-4" />}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** How far outside the frame the resize handle sits (its stroke's middle). */
const HANDLE = 6;

/**
 * The resize handle's stroke: a short arc round the middle of the corner, `HANDLE` outside a
 * corner curve of radius `r`, drawn in a box that starts `HANDLE` outside the frame.
 */
function handleArc(r: number) {
  const c = r + HANDLE;
  const R = r + HANDLE;
  // About 34px long whatever the curve's size: on a monitor's small curve, nearly the whole corner.
  const half = Math.min(Math.PI / 4, 17 / R);
  const at = (a: number) => `${c + R * Math.cos(a)} ${c + R * Math.sin(a)}`;
  return `M ${at(Math.PI * 1.25 - half)} A ${R} ${R} 0 0 1 ${at(Math.PI * 1.25 + half)}`;
}

/** A button on the phone's edge (action, volume, power): just for looks. */
function SideButton({ side, top, h }: { side: "left" | "right"; top: number; h: number }) {
  return (
    <span
      aria-hidden
      className={cn(
        "absolute w-[3px] bg-gradient-to-b from-line-2 via-surface-3 to-line-2",
        side === "left" ? "-left-[2px] rounded-l-sm" : "-right-[2px] rounded-r-sm",
      )}
      style={{ top, height: h }}
    />
  );
}

function ScenarioRow({
  name,
  picture,
  on,
  drag,
  onClick,
}: {
  name: string;
  /** Its picture URL; "" when it has none yet; null for Play from start. */
  picture: string | null;
  on: boolean;
  /** The ref it drags into Ask Mosim as (`scenario:<id>`); none for Play from start. */
  drag?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      {...(drag ? dragRef(drag, name) : {})}
      onClick={onClick}
      className={cn(
        "group flex w-full items-center gap-2.5 rounded-[var(--radius-card)] p-1.5 text-left transition-colors",
        on ? "bg-selected" : "hover:bg-surface-2",
      )}
    >
      <span className="grid h-12 w-9 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-control)] bg-surface-3">
        {picture ? (
          <img src={picture} alt="" draggable={false} className="size-full object-cover" />
        ) : picture === null ? (
          <Play aria-hidden className="size-3.5 text-fg" />
        ) : null}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-sm font-medium",
          on ? "text-accent" : "text-fg",
        )}
      >
        {name}
      </span>
      <Play
        aria-hidden
        className={cn(
          "size-3 shrink-0 text-accent transition-opacity",
          on ? "opacity-100" : "opacity-0 group-hover:opacity-100",
        )}
      />
    </button>
  );
}
