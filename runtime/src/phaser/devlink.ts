/**
 * The live link for Phaser games (dev only; loaded with `import()` so production builds never
 * contain it). Reports the hierarchy, node rects, perf and console to Mosim, and obeys its
 * play/pause/step, state swaps, live patches, reloads and moment previews.
 */
import Phaser from "phaser";
import { forwardCapture } from "../core/capture";
import type { ContentId } from "../core/ids";
import type { JsonObject } from "../core/json";
import type { Rect } from "../core/layout";
import type { LintIssue, TreeNode } from "../core/link";
import { captureConsole, forwardIssues, forwardProbes, forwardRetention, Link } from "../core/link";
import { lintLayout } from "../core/lint";
import { tapPageSound } from "../core/pageSound";
import { applyProps, readProps } from "../core/props";
import { retentionMoments } from "../core/recorder";
import { shrinkShot } from "../core/shot";
import { behaviorInfo, setBehaviorValues } from "./behavior";
import type { At } from "./feel";
import { installHappened } from "./happened";
import type { CodeTarget } from "./pick";
import { codeObjects, pick, shownScenes, targets, uiFile, worldId } from "./pick";
import type { MosimGame } from "./plugin";
import { reloadAssets } from "./reloadAssets";
import { codeId, objectSite, onSiteResolved } from "./sites";
import { type LayoutHandle, openLayouts } from "./ui";
import type { NodeOrigin } from "./world";

const PERF_MS = 1000;

export interface DevLink {
  link: Link;
  /** Re-sends the hierarchy, rects, lint and status (after an edit or camera move). */
  refresh: () => void;
  /** Re-sends only rects (cheap; for camera moves). */
  refreshRects: () => void;
}

export function connect(g: MosimGame): DevLink | undefined {
  const url = g.runtime.mode.link;
  if (!url) return undefined;
  const link = new Link(url);
  const game = g.phaserGame;
  link.send({
    type: "hello",
    engine: "phaser",
    version: Phaser.VERSION,
    mode: g.runtime.mode.mode,
  });
  captureConsole(link);
  installHappened();
  forwardIssues(link, g.runtime);
  forwardProbes(
    link,
    g.runtime.probes,
    (seed) => Phaser.Math.RND.sow([String(seed)]),
    // The Scenario's picture comes from this same game once what it shows has come in.
    (id) => void settled(game).then(() => sendShot(link, game, id)),
  );
  if (g.runtime.retention.recording) forwardRetention(link, g.runtime.retention);
  forwardCapture(link, phaserCapture(g));

  let lastRects = new Map<string, string>();
  let treeQueued = false;

  const sendTree = () => {
    if (treeQueued) return;
    treeQueued = true;
    requestAnimationFrame(() => {
      treeQueued = false;
      link.send({ type: "tree", nodes: tree(g) });
      sendLint();
      sendRects();
      sendStatus();
    });
  };

  /**
   * CSS px per canvas px. Mosim reads rects and sends points in the page's CSS px (the device's
   * screen); a game whose canvas is bigger (a 720-wide design on a 375-wide phone) is scaled.
   */
  const cssPerPx = () => {
    const shown = game.canvas?.clientWidth ?? 0;
    return shown > 0 && game.scale.width > 0 ? shown / game.scale.width : 1;
  };
  const sendRects = () => {
    const changed: Record<string, Rect> = {};
    const next = new Map<string, string>();
    const k = cssPerPx();
    for (const t of targets(g)) {
      const r = { x: t.rect.x * k, y: t.rect.y * k, w: t.rect.w * k, h: t.rect.h * k };
      const key = `${r.x.toFixed(1)},${r.y.toFixed(1)},${r.w.toFixed(1)},${r.h.toFixed(1)}`;
      next.set(t.id, key);
      if (lastRects.get(t.id) !== key) changed[t.id] = r;
    }
    lastRects = next;
    if (Object.keys(changed).length > 0) link.sendRects(changed);
  };

  const sendLint = () => {
    const issues: LintIssue[] = [];
    for (const scene of g.scenes) {
      for (const h of scene.ui.openLayouts()) {
        for (const i of lintLayout(h.laidOut(), h.screen))
          issues.push({ ...i, node: `ui:${h.id}/${i.node}` });
      }
    }
    link.send({ type: "lint", issues });
  };

  // The Scenario the Scene view's game has settled and paused on.
  let shown: string | undefined;
  const sendStatus = () => {
    const active = game.scene.getScenes(true);
    const scenes = [...g.scenes].flatMap((s) => s.scene.loaded().map((h) => h.id));
    const layouts = [...g.scenes].flatMap((s) => s.ui.openLayouts().map((h) => h.id));
    link.send({
      type: "status",
      ...(scenes[0] ? { scene: scenes[0] } : {}),
      layouts,
      paused: game.isPaused || (active.length === 0 && game.scene.getScenes(false).length > 0),
      ...(shown ? { scenario: shown } : {}),
    });
  };

  // Hook every scene's UI layer as scenes start.
  const hook = () => {
    for (const s of g.scenes) {
      if (!s.ui || s.ui.onLayout) continue;
      s.ui.onLayout = sendTree;
      s.ui.onClose = sendTree;
    }
  };
  game.events.on(Phaser.Core.Events.POST_STEP, hook);
  // Nothing changes while the game is paused, so nothing is sent; the timer ends with the game.
  const perfTimer = setInterval(() => {
    if (game.isPaused) return;
    link.send({
      type: "perf",
      fps: Math.round(game.loop.actualFps),
      ms: Math.round(game.loop.delta * 10) / 10,
      ...memory(),
    });
  }, PERF_MS);
  game.events.once(Phaser.Core.Events.DESTROY, () => clearInterval(perfTimer));

  const layoutHandle = (id: string): LayoutHandle | undefined => {
    for (const s of g.scenes) {
      const h = s.ui.get(id);
      if (h && !h.isClosed) return h;
    }
    return undefined;
  };
  const keys = (status: number) =>
    game.scene
      .getScenes(false)
      .filter((s) => s.sys.settings.status === status)
      .map((s) => s.sys.settings.key);
  game.scene.getScenes(false).filter((s) => s.sys.settings.status >= Phaser.Scenes.RUNNING);

  // What each batch of content changes did to the running game (doc 25 Part E).
  g.onApplied = (a) => link.send({ type: "applied", ...a });
  link.on("reload-page", () => location.reload());
  link.on("asset", (m) => {
    void reloadAssets(g, m.files).then((count) => {
      link.send({ type: "applied", level: "now", files: m.files.map((f) => f.path), count });
      sendTree();
    });
  });
  link.on("reload", (m) => {
    g.runtime.resetIssues();
    g.runtime.reload(m.files);
  });
  link.on("patch", (m) => g.runtime.patch(m.file, m.ops));
  link.on("state", (m) => {
    const states = g.runtime.states(m.layout);
    layoutHandle(m.layout)?.replace((states[m.state] ?? {}) as JsonObject);
  });
  // Pause freezes the whole game with Phaser's own `game.pause()` (no scene updates, timers,
  // tweens, physics, input or drawing, scenes started later included) and stops its sound.
  const freeze = (on: boolean) => {
    if (on === game.isPaused) return;
    const ctx = (game.sound as { context?: AudioContext }).context;
    if (on) {
      game.pause();
      if (ctx) void ctx.suspend();
      else game.sound.pauseAll();
    } else {
      game.resume();
      if (ctx) void ctx.resume();
      else game.sound.resumeAll();
    }
  };
  link.on("pause", () => {
    freeze(true);
    sendStatus();
  });
  link.on("play", () => {
    freeze(false);
    for (const key of keys(Phaser.Scenes.PAUSED)) game.scene.resume(key);
    sendStatus();
  });
  link.on("step", () => {
    if (!game.isPaused) return;
    game.isPaused = false;
    game.step(performance.now(), 1000 / 60);
    game.isPaused = true;
  });
  link.on("timescale", (m) => {
    for (const s of game.scene.getScenes(false)) {
      s.time.timeScale = m.scale;
      s.tweens.timeScale = m.scale;
      s.anims.globalTimeScale = m.scale;
    }
  });
  link.on("moment", (m) => {
    const scene = g.activeScene();
    let at: At | undefined;
    if (m.at && "node" in m.at) {
      const t = targets(g).find((x) => x.id === (m.at as { node: string }).node);
      if (t?.kind === "world") at = t.holder;
      else if (t) at = { x: t.rect.x + t.rect.w / 2, y: t.rect.y + t.rect.h / 2 };
    } else if (m.at) at = { x: m.at.x / cssPerPx(), y: m.at.y / cssPerPx() };
    scene.mosim?.moment(m.id as ContentId<"moment">, at ? { at } : {});
  });
  link.on("restart-scene", () => {
    if (g.runtime.probes.restartScene()) return;
    // Every running game scene starts over; the page, its assets and the link stay.
    for (const s of game.scene.getScenes(true)) s.scene.restart();
  });
  // The Scene view of a Scenario never plays the game's sound (only Play does).
  if (g.runtime.mode.edit) game.sound.mute = true;
  link.on("safe", (m) => {
    for (const s of g.scenes) s.ui?.setSafeArea(m.insets);
  });
  link.on("pick", (m) => {
    // Prefer the loaded scene's own nodes (the instance, not the actor's parts).
    const sceneId = [...g.scenes].flatMap((s) => s.scene.loaded().map((h) => h.id))[0];
    const k = cssPerPx();
    const hit = pick(
      targets(g),
      m.x / k,
      m.y / k,
      sceneId ? `scenes/${sceneId}.scene.json` : undefined,
    );
    link.send({ type: "select", id: hit?.id ?? null });
    sendProps(hit?.id ?? null);
  });
  link.on("select", (m) => sendProps(m.id));
  link.on("code-set", (m) => {
    if (m.behavior) {
      setBehaviorValues(m.site, m.behavior, m.values);
      if (propsFor) sendProps(propsFor);
      return;
    }
    for (const t of codeMade(g)) {
      if (t.site === m.site && (!m.id || t.id === m.id))
        applyProps(t.object.type, asObj(t.object), m.values);
    }
    sendRects();
    if (propsFor) sendProps(propsFor);
  });

  /** Reports a code-made object's properties for the inspector (null clears it). */
  let propsFor: string | null = null;
  const sendProps = (id: string | null) => {
    propsFor = id?.startsWith("code:") ? id : null;
    // Any code-made object the hierarchy lists: hidden, empty or box-less ones too.
    const t = propsFor ? codeMade(g).find((x) => x.id === propsFor) : undefined;
    link.send(t ? { type: "props", id: t.id, info: codeProps(t) } : { type: "props", id: null });
  };

  // The trace resolves sites through source maps a moment after objects are made.
  onSiteResolved(() => {
    sendTree();
    if (propsFor) sendProps(propsFor);
  });
  g.runtime.onChange(() => sendTree());
  game.scale.on(Phaser.Scale.Events.RESIZE, () => sendRects());
  sendTree();
  const dev: DevLink = { link, refresh: sendTree, refreshRects: sendRects };
  const host = {
    link,
    refresh: () => sendRects(),
    props: (id: string | null) => sendProps(id),
  };
  const { mode } = g.runtime.mode;
  if (mode === "scene" || mode === "actor" || mode === "layout") {
    // The editor chunk: selection, gizmos, editor camera. Never in the game's own bundle path.
    void import("../editor/phaser").then((e) => e.attachEditor(g, host));
  } else {
    // Game view "Edit" (doc 25 C5): the game pauses and code-made objects can be dragged.
    let editing: Promise<{ setEnabled: (on: boolean) => void }> | undefined;
    // While editing, a scene the game starts or restarts (one that redraws by restarting) is
    // paused again, so the game stays frozen where it is being edited.
    const hold = () => {
      for (const key of keys(Phaser.Scenes.RUNNING)) game.scene.pause(key);
    };
    const edit = (on: boolean) => {
      freeze(false);
      for (const key of keys(on ? Phaser.Scenes.RUNNING : Phaser.Scenes.PAUSED)) {
        if (on) game.scene.pause(key);
        else game.scene.resume(key);
      }
      game.events.off(Phaser.Core.Events.POST_STEP, hold);
      if (on) game.events.on(Phaser.Core.Events.POST_STEP, hold);
      editing ??= import("../editor/phaser").then((e) =>
        e.attachEditor(g, host, { codeOnly: true, staged: g.runtime.mode.edit === true }),
      );
      void editing.then((ed) => ed.setEnabled(on));
      sendStatus();
    };
    link.on("edit", (m) => edit(m.on));
    // The Scene view of a Scenario (`edit=1`): editing once the Scenario has run and what it
    // shows has finished coming in (a screen still sliding in would freeze halfway). Scene view
    // keeps this one game open: picking another Scenario runs it here, in place.
    // With no Scenario yet, the page is Scene view getting the game ready ahead of the first
    // pick: it keeps running (silent) so the game finishes loading, and pauses on the pick.
    if (g.runtime.mode.edit) {
      const first = g.runtime.mode.scenario;
      const booted = first
        ? g.runtime.ready
            .then(() => settled(game))
            .then(() => sendShot(link, game, first))
            .then(() => {
              shown = first;
              edit(true);
            })
        : Promise.resolve();
      let picks = 0;
      link.on("open-scenario", async ({ id }) => {
        const pick = ++picks;
        shown = undefined;
        await booted;
        if (pick !== picks) return;
        // A Scenario that only works from a fresh start, and every so often any one (so whatever
        // the game keeps around never piles up), opens in a fresh page instead.
        if (freshOnly(id) || pick > FRESH_EVERY) return openFresh(id);
        edit(false);
        const ran = await Promise.race([
          g.runtime.probes.run(id),
          new Promise<false>((r) => setTimeout(() => r(false), SWITCH_MS)),
        ]);
        if (pick !== picks) return;
        if (!ran) {
          markFreshOnly(id);
          return openFresh(id);
        }
        await settled(game);
        if (pick !== picks) return;
        await sendShot(link, game, id);
        if (pick !== picks) return;
        shown = id;
        edit(true);
      });
    }
  }
  return dev;
}

function asObj(go: Phaser.GameObjects.GameObject): Record<string, unknown> {
  return go as unknown as Record<string, unknown>;
}

/** A generated id as a name (`3b0306f0-9936-…`): no use to a person reading the hierarchy. */
const GENERATED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A readable name for a code-made object: its name, texture, text, or type. */
function codeName(go: Phaser.GameObjects.GameObject): string {
  if (go.name && !GENERATED.test(go.name)) return go.name;
  const o = go as unknown as { texture?: { key?: string }; text?: unknown };
  // A text's own words (its texture is a canvas with a generated key).
  if (typeof o.text === "string" && o.text.trim()) return o.text.trim().slice(0, 24);
  const key = o.texture?.key;
  if (key && key !== "__DEFAULT" && key !== "__MISSING" && !GENERATED.test(key)) return key;
  return go.type;
}

/** `Level.ts:2` from `src/scenes/Level.ts:2:14`. */
function shortSite(site: string): string {
  const [file = site, line = ""] = site.split(":");
  return `${file.split("/").pop() ?? file}:${line}`;
}

/** A code-made object as the inspector reports it. */
type CodeMade = Pick<CodeTarget, "id" | "object" | "site" | "n" | "count">;

/**
 * Every code-made object the hierarchy lists (see `tree`): each shown scene's top-level code
 * objects and their containers' parts, drawn or not, with a box or not.
 */
function codeMade(g: MosimGame): CodeMade[] {
  const out: CodeMade[] = [];
  for (const s of shownScenes(g)) {
    const key = s.phaserScene.sys.settings.key;
    const walk = (go: Phaser.GameObjects.GameObject) => {
      if (go.getData?.("mosim:origin")) return;
      const at = objectSite(go);
      out.push({
        id: codeId(go, key),
        object: go,
        ...(at ? { site: at.rec.site } : {}),
        n: at?.n ?? 0,
        count: at?.rec.count ?? 0,
      });
      const list = (go as Phaser.GameObjects.Container).list;
      if (Array.isArray(list)) for (const part of list) walk(part);
    };
    for (const go of codeObjects(s.phaserScene)) walk(go);
  }
  return out;
}

function codeProps(t: CodeMade): import("../core/link").CodeProps {
  return {
    type: t.object.type,
    name: codeName(t.object),
    ...(t.site ? { site: t.site } : {}),
    n: t.n,
    count: t.count,
    values: readProps(t.object.type, asObj(t.object)),
    behaviors: behaviorInfo(t.object),
  };
}

/**
 * The hierarchy Mosim shows: open layouts, loaded scene files, and code-made objects (a
 * container's parts under it), of the scenes on screen.
 */
function tree(g: MosimGame): TreeNode[] {
  const nodes: TreeNode[] = [];
  for (const s of shownScenes(g)) {
    for (const h of s.ui.openLayouts()) {
      for (const n of h.laidOut()) {
        const file = uiFile(g.runtime.content, h.id, n.component);
        nodes.push({
          id: `ui:${h.id}/${n.trail}`,
          name: n.name,
          type: n.type,
          ...(n.parent !== undefined ? { parent: `ui:${h.id}/${n.parent}` } : {}),
          source:
            n.pointer !== undefined ? { file, pointer: n.pointer } : { code: `repeat in ${file}` },
          visible: n.visible,
        });
      }
    }
    const scene = s.phaserScene;
    const key = scene.sys.settings.key;
    const walk = (go: Phaser.GameObjects.GameObject, parent: string | undefined) => {
      const origin = go.getData?.("mosim:origin") as NodeOrigin | undefined;
      if (!origin) return;
      const name = (go.getData?.("mosim:name") as string | undefined) ?? (go.name || go.type);
      const id = worldId(origin, go);
      nodes.push({
        id,
        name,
        type: go.type,
        ...(parent ? { parent } : {}),
        source: { file: origin.file, pointer: origin.pointer },
        visible: (go as unknown as { visible?: boolean }).visible !== false,
      });
      const list = (go as Phaser.GameObjects.Container).list;
      if (Array.isArray(list)) for (const c of list) if (c.getData?.("mosim:name")) walk(c, id);
    };
    for (const go of scene.children.list) {
      if (go.getData?.("mosim:editor")) continue;
      if (
        (go.getData?.("mosim:scene") !== undefined || go.getData?.("mosim:stage") === true) &&
        Array.isArray((go as Phaser.GameObjects.Container).list)
      ) {
        for (const c of (go as Phaser.GameObjects.Container).list) walk(c, undefined);
      } else {
        walk(go, undefined);
      }
    }
    // Code-made objects, grouped by the line that made them (`Level.ts:9 · coin ×5`).
    // Code-made containers stay one line.
    const groups = new Map<string, Phaser.GameObjects.GameObject[]>();
    for (const go of codeObjects(scene)) {
      const site = objectSite(go)?.rec.site ?? `untraced in ${key}`;
      const list = groups.get(site);
      if (list) list.push(go);
      else groups.set(site, [go]);
    }
    for (const [site, list] of groups) {
      const traced = !site.startsWith("untraced");
      const label = traced ? shortSite(site) : site;
      const first = list[0] as Phaser.GameObjects.GameObject;
      let parent: string | undefined;
      if (list.length > 1) {
        parent = `site:${key}/${site}`;
        nodes.push({
          id: parent,
          name: `${label} · ${codeName(first)} ×${list.length}`,
          type: "site",
          source: { code: site },
          visible: true,
        });
      }
      for (const go of list) {
        const at = objectSite(go);
        nodes.push({
          id: codeId(go, key),
          name: parent ? `${codeName(go)} #${at?.n || "?"}` : `${label} · ${codeName(go)}`,
          type: go.type,
          ...(parent ? { parent } : {}),
          source: { code: site },
          visible: (go as unknown as { visible?: boolean }).visible !== false,
        });
        codeParts(go, codeId(go, key), key, nodes, walk);
      }
    }
  }
  return nodes;
}

/** A code-made container's (or layer's) parts, each under its container, as a scene's nodes are. */
function codeParts(
  go: Phaser.GameObjects.GameObject,
  parent: string,
  key: string,
  nodes: TreeNode[],
  /** Lists a part built from a content file (an actor the code put in its container). */
  built: (go: Phaser.GameObjects.GameObject, parent: string) => void,
): void {
  const list = (go as Phaser.GameObjects.Container).list;
  if (!Array.isArray(list)) return;
  for (const part of list) {
    if (part.getData?.("mosim:origin")) {
      built(part, parent);
      continue;
    }
    const site = objectSite(part)?.rec.site;
    const id = codeId(part, key);
    nodes.push({
      id,
      name: site ? `${shortSite(site)} · ${codeName(part)}` : codeName(part),
      type: part.type,
      parent,
      source: { code: site ?? `untraced in ${key}` },
      visible: (part as unknown as { visible?: boolean }).visible !== false,
    });
    codeParts(part, id, key, nodes, built);
  }
}

/** JS heap in MB where the browser reports it (Chrome). */
function memory(): { mem?: number } {
  const m = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return m ? { mem: Math.round(m.usedJSHeapSize / 1e6) } : {};
}

/** Longest a Scenario may take in the open game before it is opened in a fresh page instead. */
const SWITCH_MS = 8000;
/** Scenarios opened in one page before the next one gets a fresh page. */
const FRESH_EVERY = 30;
/** This tab's note of the Scenarios that need a fresh start (the others keep switching in place). */
const FRESH_KEY = "mosim.scenarioFresh";

const freshIds = (): string[] => {
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(FRESH_KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((i): i is string => typeof i === "string") : [];
  } catch {
    return [];
  }
};

const freshOnly = (id: string) => freshIds().includes(id);

const markFreshOnly = (id: string) => {
  try {
    sessionStorage.setItem(FRESH_KEY, JSON.stringify([...new Set([...freshIds(), id])]));
  } catch {
    // No storage: the next pick tries in place again.
  }
};

/** Reloads the page starting at Scenario `id` (the way Scene view first opens one). */
function openFresh(id: string): void {
  const url = new URL(location.href);
  url.searchParams.set("scenario", id);
  location.replace(url);
}

/** Longest a Scenario's screen may take to finish coming in before Scene view freezes it anyway. */
const SETTLE_MS = 4000;

/** Longest Scene view waits for the game's next frame to picture a Scenario. */
const SHOT_WAIT_MS = 500;

/**
 * Sends the Scenario's picture from this open game (doc 29), taken at its next rendered frame
 * before the editor draws over it. Never holds the editor back past `SHOT_WAIT_MS`.
 */
function sendShot(link: Link, game: Phaser.Game, id: string): Promise<void> {
  return new Promise((resolve) => {
    const done = setTimeout(resolve, SHOT_WAIT_MS);
    game.renderer.snapshot((image) => {
      clearTimeout(done);
      if (image instanceof HTMLImageElement) {
        const send = () => {
          const png = shrinkShot(image, image.naturalWidth, image.naturalHeight);
          if (png) link.send({ type: "scenario-shot", id, png });
        };
        if (image.complete) send();
        else image.onload = send;
      }
      resolve();
    });
  });
}

/**
 * Settles once the running scenes have no loads and no tweens left to finish (looping ones never
 * do, so they don't count) for a few frames running, or after `SETTLE_MS`.
 */
function settled(game: Phaser.Game): Promise<void> {
  const busy = () =>
    game.scene.getScenes(true).some(
      (s) =>
        s.load?.isLoading() ||
        s.tweens?.getTweens().some((t) => {
          const infinite = (t as { isInfinite?: boolean }).isInfinite || t.loop === -1;
          return !infinite && !t.paused && !t.isFinished();
        }),
    );
  return new Promise((resolve) => {
    const until = performance.now() + SETTLE_MS;
    let quiet = 0;
    const check = () => {
      quiet = busy() ? 0 : quiet + 1;
      if (quiet >= 3 || performance.now() > until) resolve();
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
}

/**
 * Screenshots and clips of a Phaser game (Studio): its canvas, a full-size frame, its sound, and
 * the recorder's hooks (each drawn frame, holding the loop, hiding debug drawing and the UI, the
 * followed hero, scene changes, the game's big moments).
 */
function phaserCapture(g: MosimGame): import("../core/capture").CaptureHost {
  const game = g.phaserGame;
  let audio: MediaStream | undefined;
  const running = () => game.scene.getScenes(true);
  return {
    canvas: () => game.canvas,
    snapshot: () =>
      new Promise((resolve) => {
        const done = setTimeout(() => resolve(undefined), 2000);
        game.renderer.snapshot((image) => {
          clearTimeout(done);
          resolve(image instanceof HTMLImageElement ? image.src : undefined);
        });
      }),
    onFrame: (cb) => {
      game.events.on(Phaser.Core.Events.POST_RENDER, cb);
      return () => game.events.off(Phaser.Core.Events.POST_RENDER, cb);
    },
    hold: (on) => (on ? game.loop.sleep() : game.loop.wake()),
    clean: ({ debug, ui }) => {
      const hidden: Array<{ setVisible(v: boolean): unknown }> = [];
      const hide = (o: { visible: boolean; setVisible(v: boolean): unknown } | undefined) => {
        if (!o?.visible) return;
        o.setVisible(false);
        hidden.push(o);
      };
      for (const scene of running()) {
        if (debug) {
          const s = scene as unknown as {
            physics?: { world?: { debugGraphic?: Phaser.GameObjects.Graphics } };
            matter?: { world?: { debugGraphic?: Phaser.GameObjects.Graphics } };
          };
          hide(s.physics?.world?.debugGraphic);
          hide(s.matter?.world?.debugGraphic);
        }
      }
      if (ui) for (const l of openLayouts) hide(l.root);
      return () => {
        for (const o of hidden) o.setVisible(true);
      };
    },
    focus: () => {
      const cam = running()[0]?.cameras?.main;
      const target = (cam as unknown as { _follow?: { x: number; y: number } } | undefined)
        ?._follow;
      if (!cam || !target) return undefined;
      const v = cam.worldView;
      if (v.width <= 0 || v.height <= 0) return undefined;
      return [(target.x - v.x) / v.width, (target.y - v.y) / v.height];
    },
    onScene: (cb) => {
      let last = running()[0]?.sys.settings.key;
      const check = () => {
        const key = running()[0]?.sys.settings.key;
        if (key && key !== last) {
          last = key;
          cb(key);
        }
      };
      game.events.on(Phaser.Core.Events.POST_STEP, check);
      return () => game.events.off(Phaser.Core.Events.POST_STEP, check);
    },
    onMoment: retentionMoments(g.runtime.retention),
    audio: () => {
      if (audio) return audio;
      const sound = game.sound as Partial<Phaser.Sound.WebAudioSoundManager>;
      const ctx = sound.context;
      const out = sound.masterVolumeNode;
      if (!ctx || !out) return undefined;
      const dest = ctx.createMediaStreamDestination();
      out.connect(dest);
      // Sounds the game plays outside Phaser (plain <audio> effects) go in the clip too.
      tapPageSound(ctx, dest);
      audio = dest.stream;
      return audio;
    },
  };
}
