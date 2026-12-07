/**
 * The dev link for a plain Phaser game (doc 29), added to the page by `mosimLink()` and never
 * part of the game's code or build. As the game boots it puts Mosim's Phaser plugin in, so
 * trace, picking, hand edits, takes and the live link work on plain code; it notes what happened
 * (sounds, effects, scenes), loads the Scenario files in `.mosim/scenarios/` and hands the game's
 * scene files (`<id>.scene.ts`) to Scene view.
 *
 * The game's own content files (doc 30: `<id>.screen.json`, `<id>.actor.json`, `<id>.feel.json`,
 * `<id>.tuning.json`, `theme.json`) are the plugin's content, so Scene view opens each one alone on a stage. A live
 * edit or a save reaches the game's own loader, and the screens that loader opens count as open
 * here, so they select and edit inside a Scenario too.
 */
import Phaser from "phaser";
import { BUILT_EVENT } from "../core/store";
import { installHappened } from "../phaser/happened";
import { GLOBAL_KEY, MosimGame } from "../phaser/plugin";
import { type SceneModule, sceneFile, setSceneFiles } from "../phaser/sceneFiles";
import type { LayoutHandle } from "../phaser/ui";
import { registerActions } from "./actions";
import { type FrameNumbers, installCheck } from "./check";
import { phaserKit } from "./kit.phaser";
import { registerScenarios } from "./scenarios";
import {
  actionFiles,
  alone,
  content,
  forwardFiles,
  mode,
  scenarioFiles,
  sceneId,
  stageElement,
  whenLoaded,
} from "./shared";

// Scene files are the game's own code: Scene view opens each on its own.
setSceneFiles(
  import.meta.glob<SceneModule>([
    "/**/*.scene.{ts,tsx,js,mjs}",
    "!**/node_modules/**",
    "!**/.mosim/**",
    "!**/dist/**",
  ]),
);

installHappened();

// Scene view of one file (a scene file, a screen, an actor): Mosim's own stage game shows it over
// the page, and the game's own games (loading screens, menus) stay idle, so nothing the game
// starts covers it.
const sceneOnly = mode === "scene" ? Boolean(sceneFile(sceneId)) : alone;
let stage: Phaser.Game | undefined;
let making = false;
const games = new Set<MosimGame>();

// `boot` is protected in Phaser's types; the game calls it once the page is ready.
const proto = Phaser.Game.prototype as unknown as { boot: (this: Phaser.Game) => void };
const boot = proto.boot;
proto.boot = function (this: Phaser.Game) {
  if (sceneOnly && !making && this !== stage) return;
  // A game that still loads the plugin itself (doc 04) keeps its own.
  const own = (this.config.installGlobalPlugins as { key?: string }[] | undefined)?.some(
    (p) => p.key === GLOBAL_KEY,
  );
  if (!own) this.plugins.install(GLOBAL_KEY, MosimGame as never, true, undefined, { content });
  boot.call(this);
  const g = MosimGame.of(this);
  if (!g) return;
  games.add(g);
  forwardFiles(g.runtime);
  const { probes } = g.runtime;
  const runScenario = registerScenarios(probes, scenarioFiles, this, () => phaserKit(this));
  registerActions(probes, actionFiles, this, () => phaserKit(this));
  installCheck(
    probes,
    runScenario,
    (done) => this.events.once("ready", done),
    (seed) => Phaser.Math.RND.sow([String(seed)]),
    () => frameNumbers(this),
  );
};

/** The cameras of every running scene and the slowest scene's time scale. */
function frameNumbers(game: Phaser.Game): FrameNumbers {
  const cameras: FrameNumbers["cameras"] = [];
  let timeScale = 1;
  for (const s of game.scene.getScenes(true)) {
    const key = s.sys.settings.key;
    if (key.startsWith("__mosim")) continue;
    timeScale = Math.min(timeScale, s.time.timeScale);
    const c = s.cameras?.main;
    if (!c) continue;
    const shake = c.shakeEffect as unknown as { _offsetX?: number; _offsetY?: number };
    cameras.push({
      name: key,
      x: c.scrollX - (shake._offsetX ?? 0),
      y: c.scrollY - (shake._offsetY ?? 0),
      zoom: c.zoom,
    });
  }
  return { cameras, timeScale };
}

// A screen the game's own loader opened (or laid out again): open in its scene here too.
window.addEventListener(BUILT_EVENT, (e) => {
  const d = (e as CustomEvent<{ kind?: string; object?: LayoutHandle }>).detail;
  const scene = d?.kind === "layout" ? d.object?.root?.scene : undefined;
  if (!scene || !d.object) return;
  for (const g of games)
    for (const s of g.scenes) if (s.phaserScene === scene) s.ui?.adopt(d.object);
});

// After the boot hook: a module script runs once the page is parsed, so this may start at once.
if (sceneOnly) {
  whenLoaded(() => {
    const parent = stageElement();
    making = true;
    // Sized by the window, not the parent (a parent not yet laid out reads 0×0).
    const size = () => [Math.max(innerWidth, 1), Math.max(innerHeight, 1)] as const;
    const [width, height] = size();
    stage = new Phaser.Game({
      type: Phaser.AUTO,
      parent,
      backgroundColor: "#1b1d24",
      scale: { mode: Phaser.Scale.NONE, width, height },
    });
    making = false;
    addEventListener("resize", () => stage?.scale.resize(...size()));
  });
}
