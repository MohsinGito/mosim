/**
 * The dev link for a plain Three.js game (doc 29, doc 30), added to the page by `mosimLink()`
 * and never part of the game's code or build. It finds what the game draws (its renderer, scene
 * and camera) from the first frame it renders, so the hierarchy, picking, hand edits and the
 * live link work with nothing added to the game; it notes what happened (sounds, the game's feel
 * files) for takes and Scenario checks; it loads the Scenario files in
 * `.mosim/scenarios/` and shows each of the game's own content files alone on Mosim's stage.
 *
 * A Scenario's `run` gets `{ renderer, scene, camera, game }`; `game` is whatever the game's
 * code put on `window.game` for dev. Its second argument is the toolkit (`kit.ts`).
 */
import type { Camera } from "three";
import { PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { BUILT_EVENT } from "../core/store";
import type { DomLayout } from "../dom/ui";
import { MosimThree } from "../three/game";
import { installHappened } from "../three/happened";
import type { RendererLike } from "../three/util";
import { registerActions } from "./actions";
import { installCheck } from "./check";
import { makeKit } from "./kit";
import { registerScenarios } from "./scenarios";
import {
  actionFiles,
  alone,
  content,
  forwardFiles,
  scenarioFiles,
  stageElement,
  whenLoaded,
} from "./shared";

// Pausing a game that runs its own frame loop freezes the whole game: its frames are held, its
// clock (`performance.now`, `Date.now`, frame times) stops, and its sound and videos stop, until
// Mosim resumes it. Mosim's own loop keeps the real frames.
const real = window.requestAnimationFrame.bind(window);
const realNow = performance.now.bind(performance);
const realDate = Date.now;
let held: FrameRequestCallback[] | undefined;
/** Real time the hold began, and the real ms the game's clock has lost to holds. */
let heldAt = 0;
let lost = 0;
const gameNow = () => (held ? heldAt : realNow()) - lost;
performance.now = gameNow;
Date.now = () => realDate() - (realNow() - gameNow());
window.requestAnimationFrame = (cb) => {
  if (!held) return real((t) => cb(t - lost));
  held.push(cb);
  return 0;
};
const contexts: AudioContext[] = [];
const RealContext = window.AudioContext;
if (RealContext)
  window.AudioContext = class extends RealContext {
    constructor(options?: AudioContextOptions) {
      super(options);
      contexts.push(this);
    }
  };
const media = new Set<HTMLMediaElement>();
const play = HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
  media.add(this);
  return play.call(this);
};
let silenced: { contexts: AudioContext[]; media: HTMLMediaElement[] } | undefined;
const hold = (on: boolean) => {
  if (on) {
    if (held) return;
    held = [];
    heldAt = realNow();
    silenced = {
      contexts: contexts.filter((c) => c.state === "running"),
      media: [...media].filter((el) => !el.paused),
    };
    for (const c of silenced.contexts) void c.suspend();
    for (const el of silenced.media) el.pause();
    return;
  }
  if (!held) return;
  const waiting = held;
  lost += realNow() - heldAt;
  held = undefined;
  for (const c of silenced?.contexts ?? []) void c.resume();
  for (const el of silenced?.media ?? []) void play.call(el).catch(() => {});
  silenced = undefined;
  for (const cb of waiting) real((t) => cb(t - lost));
};
/** While held, runs the game's waiting frame once, 1/60 s later on its clock. */
const stepHeld = () => {
  if (!held) return;
  const waiting = held;
  held = [];
  lost -= 1000 / 60;
  for (const cb of waiting) real(() => cb(gameNow()));
};

let m: MosimThree | undefined;
/** Screens the game's own loader opened before the link knew the game. */
const opened = new Set<DomLayout>();
const link = (made: MosimThree) => {
  m = made;
  made.loop.raf = real;
  made.loop.onPause = hold;
  made.loop.onStep = stepHeld;
};

if (alone) {
  // One screen or actor alone: Mosim's own renderer shows it over the page.
  whenLoaded(() => {
    const parent = stageElement();
    const renderer = new WebGLRenderer({ antialias: true });
    const size = () => renderer.setSize(Math.max(innerWidth, 1), Math.max(innerHeight, 1));
    renderer.setPixelRatio(devicePixelRatio);
    size();
    parent.appendChild(renderer.domElement);
    addEventListener("resize", size);
    link(
      new MosimThree(content, { renderer, scene: new Scene(), camera: new PerspectiveCamera() }),
    );
  });
} else {
  installHappened(BUILT_EVENT);
  // Three calls a scene's `onBeforeRender` with what draws it: the first frame drawn to the
  // canvas (not to a texture) tells which renderer, scene and camera are the game's.
  type Before = (renderer: RendererLike, scene: Scene, camera: Camera, target: unknown) => void;
  const proto = Scene.prototype as unknown as { onBeforeRender: Before };
  const before = proto.onBeforeRender;
  proto.onBeforeRender = function (this: Scene, renderer, scene, camera, target) {
    if (!m && !target && renderer?.domElement?.isConnected) {
      link(new MosimThree(content, { renderer, scene: this, camera }));
      const made = m as unknown as MosimThree;
      forwardFiles(made.runtime);
      for (const h of opened) made.ui.adopt(h);
      opened.clear();
      const { probes } = made.runtime;
      const game = {
        renderer,
        scene: this,
        camera,
        get game() {
          return (window as { game?: unknown }).game;
        },
      };
      // Mosim can't see a Three game's own animations, so `settled` only waits a few frames.
      const kit = () => makeKit({ canvas: () => renderer.domElement });
      installCheck(
        probes,
        registerScenarios(probes, scenarioFiles, game, kit),
        (done) => done(),
        undefined,
        () => {
          const c = camera as Camera & { zoom?: number };
          return {
            cameras: [{ name: "camera", x: c.position.x, y: c.position.y, zoom: c.zoom ?? 1 }],
            timeScale: made.loop.effectiveScale,
          };
        },
      );
      registerActions(probes, actionFiles, game, kit);
    }
    before.call(this, renderer, scene, camera, target);
  };
}

// A screen the game's own loader opened (or laid out again): open here too.
window.addEventListener(BUILT_EVENT, (e) => {
  const d = (e as CustomEvent<{ kind?: string; object?: DomLayout }>).detail;
  if (d?.kind !== "layout" || !d.object || alone) return;
  if (m) m.ui.adopt(d.object);
  else opened.add(d.object);
});
