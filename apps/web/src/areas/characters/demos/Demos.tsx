import { Rig, RigPlayer } from "@mosim/runtime/rig";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { useCharacters, useProjectId } from "@/data/project";
import { useRpc, useRpcMutation } from "@/data/queries";
import type { Demo } from "@/generated/Demo";
import type { DemoLook } from "@/generated/DemoLook";
import {
  Badge,
  Button,
  Card,
  Chip,
  EmptyState,
  Menu,
  Skeleton,
  Spinner,
  Stat,
  VirtualList,
} from "@/kit";
import { ArrowRight, Film, Plus } from "@/kit/icons";
import { cn, plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { ImportedRigPlayer, layered, roomy } from "../imported/ImportedRigPlayer";
import {
  demoSource,
  demoUrl,
  type ImportedRigSource,
  type LoadedImportedRig,
  useImportedRig,
  usePages,
} from "../imported/load";
import { RigStage } from "../rig/RigStage";

/** Route segment for demos (`#/characters/_demos[/<demo>]`); never a character id. */
export const DEMOS = "_demos";

/** Moves shorter than this repeat until it has passed. */
const DWELL = 2.2;

const formatMb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

function useDemos() {
  const project = useProjectId();
  return useRpc("demo.list", project ? { project } : null);
}

/** Copies a demo into the project and opens the copy once it is in the character list. */
function useAddDemo() {
  const project = useProjectId();
  const characters = useCharacters();
  const navigate = useApp((s) => s.navigate);
  const add = useRpcMutation("demo.add", { invalidate: ["demo.list"] });
  const [opening, setOpening] = useState<string | null>(null);
  useEffect(() => {
    if (opening && characters?.some((c) => c.id === opening)) {
      setOpening(null);
      navigate("characters", [opening]);
    }
  }, [opening, characters, navigate]);
  return {
    busy: add.isPending || opening !== null,
    run: (demo: Demo) => {
      if (!project) return;
      add.mutate(
        { project, demo: demo.id },
        {
          onSuccess: (entry) => {
            toast.success(`${demo.name} is in your characters`, {
              description: `Saved as ${entry.id}. Dress it, retime moves and tune hair and cloth; your changes stay in this project.`,
            });
            setOpening(entry.id);
          },
        },
      );
    },
  };
}

/** A looping showreel of a look's highlight moves, for the gallery. */
function Reel({
  source,
  loaded,
  look,
}: {
  source: ImportedRigSource;
  loaded: LoadedImportedRig;
  look: DemoLook;
}) {
  const rig = useMemo(() => new Rig(loaded.data), [loaded]);
  const player = useMemo(() => new RigPlayer(rig), [rig]);
  const { pageSource } = usePages(source, loaded.atlas);
  const [index, setIndex] = useState(0);
  const elapsed = useRef(0);
  const moves = look.highlights.filter((m) => loaded.data.clipNames.includes(m));
  const move = moves[index % Math.max(1, moves.length)] ?? loaded.data.clipNames[0] ?? "";
  useEffect(() => {
    rig.wear(layered(look.wear));
    setIndex(0);
  }, [rig, look]);
  useEffect(() => {
    elapsed.current = 0;
    player.play(move, { loop: true });
  }, [player, move]);
  const length = loaded.data.clip(move)?.length ?? DWELL;
  return (
    <>
      <RigStage
        rig={rig}
        resolve={(img) => loaded.atlas.regions.get(img)}
        pageSource={pageSource}
        bounds={roomy(loaded.data.bounds)}
        fitKey={`${source.key}:${look.name}`}
        background="transparent"
        tick={(dt) => {
          player.update(dt);
          elapsed.current += dt;
          if (elapsed.current >= Math.max(length, DWELL)) {
            elapsed.current = 0;
            setIndex((i) => (i + 1) % Math.max(1, moves.length));
          }
        }}
      />
      <span className="pointer-events-none absolute bottom-3 left-3 grid gap-1">
        <span className="font-mono text-xs text-muted">{move}</span>
        <span className="flex gap-1">
          {moves.map((m, i) => (
            <span
              key={m}
              className={cn(
                "h-1 w-4 rounded-full",
                i === index % moves.length ? "bg-accent" : "bg-line-2",
              )}
            />
          ))}
        </span>
      </span>
    </>
  );
}

function DemoCard({ demo }: { demo: Demo }) {
  const navigate = useApp((s) => s.navigate);
  const source = useMemo(() => demoSource(demo.id), [demo.id]);
  const { loaded, error } = useImportedRig(source);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [lookName, setLookName] = useState(demo.looks[0]?.name ?? "");
  const look = demo.looks.find((l) => l.name === lookName) ?? demo.looks[0];
  const add = useAddDemo();
  const { stats } = demo;
  return (
    <Card
      {...dragRef(`demo:${demo.id}`, demo.name)}
      className="grid overflow-hidden p-0 md:grid-cols-[minmax(300px,420px)_1fr]"
    >
      <div className="relative h-[420px] border-b border-line bg-bg-2 dot-grid md:border-r md:border-b-0">
        {loaded && look ? (
          <Reel source={source} loaded={loaded} look={look} />
        ) : error ? (
          <p className="grid h-full place-items-center p-8 text-center text-sm text-muted">
            Couldn't load the preview ({error}). Restart Mosim, then open Demos again.
          </p>
        ) : thumbFailed ? (
          <span className="grid h-full place-items-center">
            <Spinner />
          </span>
        ) : (
          <img
            src={demoUrl(demo.id, "thumb.png")}
            alt=""
            draggable={false}
            onError={() => setThumbFailed(true)}
            className="h-full w-full object-contain p-8 opacity-80"
          />
        )}
        {demo.looks.length > 1 ? (
          <span className="absolute top-3 left-3 flex gap-1.5">
            {demo.looks.map((l) => (
              <Button
                key={l.name}
                size="sm"
                variant={l.name === look?.name ? "primary" : "default"}
                onClick={() => setLookName(l.name)}
              >
                {l.name}
              </Button>
            ))}
          </span>
        ) : null}
      </div>
      <div className="grid content-start gap-5 p-6">
        <div className="grid gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-fg">{demo.name}</h2>
            <Badge tone="iris">Demo</Badge>
            {demo.added.length ? (
              <Badge tone="ok">
                {demo.added.length === 1 ? "1 copy" : `${demo.added.length} copies`} in this project
              </Badge>
            ) : null}
          </div>
          <p className="max-w-prose text-sm text-muted">{demo.about}</p>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <Stat label="Moves" value={stats.moves} hint="sword, staff, emotes, home, world" />
          <Stat label="Joints" value={stats.joints} hint={`${stats.reaches} IK handles`} />
          <Stat label="Dangles" value={stats.dangles} hint="hair and cloth, never keyed" />
          <Stat label="Outfits" value={stats.outfits} hint="combine one per slot" />
          <Stat label="Pieces" value={stats.pieces} hint="regions and meshes" />
          <Stat label="Frame rate" value={`${stats.fps} fps`} hint={formatMb(demo.bytes)} />
        </div>
        <div className="grid gap-1.5 text-sm text-muted">
          <p className="text-2xs font-semibold tracking-wide text-faint uppercase">
            What to look for
          </p>
          <p>
            <span className="text-fg">Snap in the poses, not the easing.</span> Skills are keyed
            every 1–5 frames; idles drift pose to pose.
          </p>
          <p>
            <span className="text-fg">Hair, capes and sleeves move by themselves.</span> Turn on
            X-ray: accent joints are animated, iris ones are dangles.
          </p>
          <p>
            <span className="text-fg">One body, many looks.</span> Swap outfits, hair and weapons;
            every move still fits.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            icon={Film}
            onClick={() => navigate("characters", [DEMOS, demo.id])}
          >
            Watch the demo
          </Button>
          {demo.added[0] ? (
            <Button icon={ArrowRight} onClick={() => navigate("characters", [demo.added[0] ?? ""])}>
              Open your copy
            </Button>
          ) : (
            <Button icon={Plus} disabled={add.busy} onClick={() => add.run(demo)}>
              Add to project
            </Button>
          )}
          <span className="text-xs text-faint">Demos stay out of your game.</span>
        </div>
      </div>
    </Card>
  );
}

/** Local packs per row of the gallery grid. */
const TILES = 4;

/** A local demo pack: its thumbnail opens the full player; Add copies it into the project. */
function DemoTile({ demo }: { demo: Demo }) {
  const navigate = useApp((s) => s.navigate);
  const add = useAddDemo();
  const copy = demo.added[0];
  return (
    <div
      {...dragRef(`demo:${demo.id}`, demo.name)}
      className="grid min-w-0 overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface hover:border-accent"
    >
      <button
        type="button"
        onClick={() => navigate("characters", [DEMOS, demo.id])}
        className="block h-44 border-b border-line bg-bg-2 dot-grid"
      >
        <img
          src={demoUrl(demo.id, "thumb.png")}
          alt=""
          loading="lazy"
          draggable={false}
          className="h-full w-full object-contain p-3"
        />
      </button>
      <div className="flex min-w-0 items-center gap-2 p-3">
        <button
          type="button"
          onClick={() => navigate("characters", [DEMOS, demo.id])}
          className="grid min-w-0 flex-1 gap-0.5 text-left"
        >
          <span className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium text-fg">{demo.name}</span>
            {demo.added.length ? <Badge tone="ok">added</Badge> : null}
          </span>
          <span className="truncate text-xs text-muted">
            {plural(demo.stats.moves, "move")} · {plural(Math.max(1, demo.stats.outfits), "outfit")}{" "}
            · {formatMb(demo.bytes)}
          </span>
        </button>
        {copy ? (
          <Button size="sm" icon={ArrowRight} onClick={() => navigate("characters", [copy])}>
            Open
          </Button>
        ) : (
          <Button size="sm" icon={Plus} disabled={add.busy} onClick={() => add.run(demo)}>
            Add
          </Button>
        )}
      </div>
    </div>
  );
}

/** Games picked in the gallery (none: every game), kept between visits. */
const GAMES_KEY = "mosim.demos.games";
/** What a pack with no game folder is listed under. */
const NO_GAME = "Other";
const gameOf = (d: Demo) => d.game || NO_GAME;

function usePickedGames() {
  const [picked, setPicked] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(GAMES_KEY) ?? "[]") as unknown;
      return Array.isArray(saved) ? saved.filter((g): g is string => typeof g === "string") : [];
    } catch {
      return [];
    }
  });
  const save = (next: string[]) => {
    setPicked(next);
    localStorage.setItem(GAMES_KEY, JSON.stringify(next));
  };
  return [picked, save] as const;
}

/** Which games' demos to show: several can be on at once; none on shows every game. */
function GamePicker({
  games,
  picked,
  onPick,
}: {
  games: { name: string; count: number }[];
  picked: string[];
  onPick: (next: string[]) => void;
}) {
  const label =
    picked.length === 0
      ? "All games"
      : picked.length === 1
        ? (picked[0] ?? "")
        : `${picked.length} games`;
  return (
    <Menu
      align="end"
      items={[
        { label: "All games", checked: picked.length === 0, onSelect: () => onPick([]) },
        "separator",
        ...games.map((g) => ({
          id: g.name,
          label: `${g.name} (${g.count})`,
          checked: picked.includes(g.name),
          onSelect: () =>
            onPick(
              picked.includes(g.name) ? picked.filter((p) => p !== g.name) : [...picked, g.name],
            ),
        })),
      ]}
      trigger={
        <Chip menu on={picked.length > 0}>
          {label}
        </Chip>
      }
    />
  );
}

type Row =
  | { kind: "card"; demo: Demo }
  | { kind: "local"; count: number; shown: number }
  | { kind: "tiles"; demos: Demo[] }
  | { kind: "none" };

/** Characters → Demos: what Mosim's animation can do, without touching the user's characters. */
export function DemosGallery({ query }: { query: string }) {
  const demos = useDemos();
  const [pickedGames, setPickedGames] = usePickedGames();
  const games = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of demos.data ?? [])
      if (d.local) counts.set(gameOf(d), (counts.get(gameOf(d)) ?? 0) + 1);
    return [...counts]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [demos.data]);
  // A picked game that no longer has demos stops filtering.
  const picked = useMemo(
    () => pickedGames.filter((g) => games.some((x) => x.name === g)),
    [pickedGames, games],
  );
  const rows = useMemo<Row[]>(() => {
    const all = demos.data ?? [];
    const builtIn = all.filter((d) => !d.local);
    const local = all.filter((d) => d.local && (!picked.length || picked.includes(gameOf(d))));
    const q = query.trim().toLowerCase();
    const shown = q
      ? local.filter((d) => `${d.name} ${d.id} ${d.about} ${d.game}`.toLowerCase().includes(q))
      : local;
    const out: Row[] = builtIn.map((demo) => ({ kind: "card", demo }) as Row);
    if (all.some((d) => d.local)) {
      out.push({ kind: "local", count: local.length, shown: shown.length });
      for (let i = 0; i < shown.length; i += TILES)
        out.push({ kind: "tiles", demos: shown.slice(i, i + TILES) });
      if (!shown.length) out.push({ kind: "none" });
    }
    return out;
  }, [demos.data, query, picked]);
  if (demos.isPending || demos.error || !demos.data?.length) {
    return (
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto grid max-w-6xl gap-5 p-6">
          {demos.isPending ? (
            <Skeleton lines={8} />
          ) : demos.error ? (
            <EmptyState art="figure" title="Couldn't list the demos" compact>
              {demos.error.message}. Restart Mosim, then open Demos again.
            </EmptyState>
          ) : (
            <EmptyState art="figure" title="No demos on this machine" compact>
              Build packs into ~/.mosim/demos with runtime/scripts/demo-pack.ts (--auto for every
              reference rig), then open Demos again.
            </EmptyState>
          )}
        </div>
      </div>
    );
  }
  return (
    <VirtualList
      items={rows}
      rowHeight={260}
      remember={`demos:${query.trim().toLowerCase()}`}
      getKey={(row, i) =>
        row.kind === "card"
          ? `card:${row.demo.id}`
          : row.kind === "tiles"
            ? `tiles:${row.demos[0]?.id ?? i}`
            : row.kind
      }
      render={(row) => (
        <div className="mx-auto max-w-6xl px-6 pb-5">
          {row.kind === "card" ? (
            <DemoCard demo={row.demo} />
          ) : row.kind === "local" ? (
            <div className="flex items-center justify-end gap-2 pt-5">
              <Badge>{plural(row.shown, "character")}</Badge>
              {games.length > 1 ? (
                <GamePicker games={games} picked={picked} onPick={setPickedGames} />
              ) : null}
            </div>
          ) : row.kind === "tiles" ? (
            <div className="grid grid-cols-4 gap-3">
              {row.demos.map((d) => (
                <DemoTile key={d.id} demo={d} />
              ))}
            </div>
          ) : (
            <EmptyState art="figure" title="No demo matches" compact>
              Nothing is called "{query}". Try "monster", "npc", "pet" or a number.
            </EmptyState>
          )}
        </div>
      )}
    />
  );
}

/** One demo, full screen: the showreel, every move, dress, x-ray and measure. */
export function DemoShowcase({ id }: { id: string }) {
  const demos = useDemos();
  const demo = demos.data?.find((d) => d.id === id);
  const source = useMemo(() => demoSource(id), [id]);
  const { loaded, error } = useImportedRig(source);
  const navigate = useApp((s) => s.navigate);
  const add = useAddDemo();
  if (error || (demos.data && !demo)) {
    return (
      <EmptyState
        art="figure"
        title="Couldn't open this demo"
        action={<Button onClick={() => navigate("characters", [DEMOS])}>Back to demos</Button>}
      >
        {error ?? `There is no demo called ${id}.`}
      </EmptyState>
    );
  }
  if (!loaded || !demo) {
    return (
      <div className="grid flex-1 place-items-center p-10 text-sm text-muted">
        <div className="grid w-72 gap-2 text-center">
          Loading {demo?.name ?? id}
          {demo ? ` (${plural(demo.stats.moves, "move")})` : ""}…
          <Skeleton lines={3} />
        </div>
      </div>
    );
  }
  return (
    <ImportedRigPlayer
      key={source.key}
      source={source}
      loaded={loaded}
      looks={demo.looks}
      moveRef={(move) => ({ ref: `demo:${demo.id}/${move}`, label: `${demo.name} ${move}` })}
      showreel
      badge={
        <span className="flex items-center gap-2">
          <Badge tone="iris">Demo</Badge>
          {demo.added[0] ? (
            <Button
              size="sm"
              icon={ArrowRight}
              onClick={() => navigate("characters", [demo.added[0] ?? ""])}
            >
              Open your copy
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              icon={Plus}
              disabled={add.busy}
              onClick={() => add.run(demo)}
            >
              Add to project
            </Button>
          )}
        </span>
      }
    />
  );
}
