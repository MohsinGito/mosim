/**
 * Mosim's own stage: a scene, actor or screen drawn from the game's files with the same runtime
 * the game uses, so it opens at once without the game's dev server. The query is the one the
 * game's page would get (`?mosim=scene&scene=…&mosimLink=…`) plus where the core is.
 *
 * Only files and the kit draw here; the game's code never runs. What a file looks like on this
 * stage is what it looks like when the game opens it.
 */
import { contentFromFiles, kitFontFiles, readMode } from "@mosim/runtime";
import { mosim } from "@mosim/runtime/phaser";
import Phaser from "phaser";
import type { StageContent } from "@/generated/StageContent";

const q = new URLSearchParams(location.search);
const project = q.get("project") ?? "";
const core = (q.get("core") ?? location.origin).replace(/\/+$/, "");
const token = q.get("token") ?? "";
const DPR = Math.min(window.devicePixelRatio || 1, 2);

function fail(message: string): void {
  const el = document.getElementById("error");
  if (el) el.textContent = message;
}

async function rpc<T>(method: string, params: unknown): Promise<T> {
  const url = `${core}/rpc${token ? `?token=${encodeURIComponent(token)}` : ""}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, params }),
  });
  const body = (await res.json()) as { ok?: T; err?: { message: string } };
  if (body.err) throw new Error(body.err.message);
  return body.ok as T;
}

/** The project's folder as a URL that relative paths join onto (`…/ft/<token>/<project>/`). */
const files = `${core}/ft/${encodeURIComponent(token || "-")}/${encodeURIComponent(project)}/`;

/** Fonts the kit names with a file (`kit/fonts.json`) load before anything draws. */
async function loadFonts(list: { family: string; file: string }[]): Promise<void> {
  await Promise.all(
    list.map(({ family, file }) =>
      new FontFace(family, `url(${files}${file.replace(/^\/+/, "")})`).load().then(
        (f) => document.fonts.add(f),
        () => fail(`Font ${family} didn't load (${file})`),
      ),
    ),
  );
}

async function start(): Promise<void> {
  if (!project) return fail("No project");
  const mode = readMode(location.search);
  if (mode.mode === "off" || mode.mode === "game")
    return fail("The stage shows a scene, actor or screen");
  const got = await rpc<StageContent>("stage.content", { project });
  if (got.engine !== "phaser") return fail("Mosim's stage draws Phaser games for now");
  const content = contentFromFiles(got.files as Parameters<typeof contentFromFiles>[0], {
    design: got.design,
    assets: {
      images: `${files}${got.assets.images}`,
      audio: `${files}${got.assets.audio}`,
      models: `${files}${got.assets.models}`,
      files,
    },
  });
  await loadFonts(kitFontFiles(content));
  const parent = document.getElementById("stage") as HTMLElement;
  const size = () => [parent.clientWidth * DPR, parent.clientHeight * DPR] as const;
  const game = new Phaser.Game({
    type: Phaser.WEBGL,
    parent,
    backgroundColor: "#1b1d24",
    render: { mipmapFilter: "LINEAR_MIPMAP_LINEAR" },
    scale: { mode: Phaser.Scale.NONE, width: size()[0], height: size()[1], zoom: 1 / DPR },
    plugins: { global: [mosim.plugin(content, { dev: true, mode })] },
    scene: [],
    banner: false,
    audio: { noAudio: true },
  });
  new ResizeObserver(() => {
    const [w, h] = size();
    if (w && h && (w !== game.scale.width || h !== game.scale.height)) game.scale.resize(w, h);
  }).observe(parent);
  // A dev build's runtime connects the link on its own; a packaged Mosim connects it here.
  if (!import.meta.env.DEV && mode.link) {
    game.events.once(Phaser.Core.Events.READY, () => {
      void Promise.all([import("@mosim/runtime/phaser"), import("@mosim/runtime/stage")]).then(
        ([p, s]) => {
          const g = p.MosimGame.of(game);
          if (g) s.connect(g);
        },
      );
    });
  }
}

start().catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
