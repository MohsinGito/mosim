import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type Bitmap,
  type BodyFile,
  bakeCharacter,
  buildBody,
  drawList,
  loadCharacter,
  loadShippedRig,
  type MoveFile,
  outfitFromParts,
  outfitIssues,
  partsGuide,
  Rig,
  type Template,
} from "./index";

const here = dirname(fileURLToPath(import.meta.url));
const library = join(here, "../../../../crates/engine/library");
const template = (id: string) =>
  JSON.parse(readFileSync(join(library, "templates", `${id}.json`), "utf8")) as Template;

function bitmap(x: number, y: number, w: number, h: number, rgb: number[], size = 200): Bitmap {
  const data = new Uint8Array(size * size * 4);
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) data.set([...rgb, 255], (py * size + px) * 4);
  }
  return { width: size, height: size, data };
}

/** A slime with a face and a hat-less head, plus a knight outfit folder. */
function wren() {
  const t = template("blob");
  const parts = [
    { name: "body", path: "parts/body.png", bitmap: bitmap(60, 80, 80, 100, [90, 200, 120]) },
    { name: "face", path: "parts/face.png", bitmap: bitmap(80, 100, 40, 20, [20, 30, 20]) },
    {
      name: "face--shut",
      path: "parts/face--shut.png",
      bitmap: bitmap(80, 108, 40, 4, [20, 30, 20]),
    },
  ];
  // The Rust fit of the two base parts (`rig::fit` keeps it current); the face gets its look.
  const fitted = JSON.parse(
    readFileSync(join(here, "fixtures/slime.body.json"), "utf8"),
  ) as BodyFile;
  const body: BodyFile = {
    ...fitted,
    pieces: fitted.pieces.map((p) =>
      p.name === "face" ? { ...p, looks: { shut: "parts/face--shut.png" } } : p,
    ),
  };
  const images = new Map<string, Bitmap>(parts.map((p) => [p.path, p.bitmap]));
  const knight = new Map<string, Bitmap>([
    ["parts/knight/body.png", bitmap(58, 78, 84, 104, [160, 160, 170])],
    ["parts/knight/body--tint.png", bitmap(70, 120, 60, 20, [230, 230, 230])],
    ["parts/knight/plume.png", bitmap(90, 60, 20, 30, [200, 40, 40])],
  ]);
  const moves: MoveFile[] = [
    {
      name: "blink",
      kind: "action",
      length: 10,
      poses: [
        { at: 0, role: "ready" },
        { at: 4, head: { look: "shut" } },
      ],
    },
  ];
  return { t, body, images, knight, moves };
}

describe("outfits from drawn parts (A7)", () => {
  it("registers redraws, new pieces and tint masks, and fits the body", () => {
    const w = wren();
    const r = outfitFromParts(w.body, "knight", w.knight, { tints: { body: "#3355cc" } }, w.images);
    const outfit = r.body.outfits?.find((o) => o.name === "knight");
    expect(outfit?.looks).toEqual({ body: "parts/knight/body.png" });
    expect(outfit?.masks).toEqual({ body: "parts/knight/body--tint.png" });
    expect(outfit?.tints).toEqual({ body: "#3355cc" });
    const plume = r.body.pieces.find((p) => p.name === "plume");
    expect(plume?.outfit).toBe("knight");
    expect(r.notes[0]).toMatch(/added outfit knight: 1 picture, 1 new piece, 1 tint mask/);

    const images = new Map([...w.images, ...w.knight]);
    const built = buildBody(r.body);
    expect(outfitIssues(r.body, built, images, w.moves)).toEqual([]);

    // Plume and tint only show while worn; the tint takes the outfit's colour.
    const rig = new Rig(built.rig);
    const resolve = (img: string) => {
      const b = images.get(img);
      return b
        ? {
            name: img,
            page: img,
            x: 0,
            y: 0,
            w: b.width,
            h: b.height,
            rotate: 0 as const,
            offX: 0,
            offY: 0,
            origW: b.width,
            origH: b.height,
            pageW: b.width,
            pageH: b.height,
          }
        : undefined;
    };
    rig.update(0, "off");
    const bare = drawList(rig, resolve).filter((d) => d.kind === "draw").length;
    rig.wear(["knight"]);
    rig.pose();
    rig.update(0, "off");
    const dressed = drawList(rig, resolve).filter((d) => d.kind === "draw");
    expect(dressed.length).toBe(bare + 2);
    const mask = dressed.find((d) => d.kind === "draw" && d.page === "parts/knight/body--tint.png");
    expect(mask && mask.kind === "draw" ? mask.color[2] : 0).toBeCloseTo(0xcc / 255, 2);
  });

  it("says when an outfit doesn't fit: size, place, and looks the moves use", () => {
    const w = wren();
    const off = new Map<string, Bitmap>([
      ["parts/bad/face.png", bitmap(0, 0, 20, 20, [1, 2, 3])],
      ["parts/bad/body.png", bitmap(0, 0, 10, 10, [1, 2, 3], 100)],
    ]);
    const r = outfitFromParts(w.body, "bad", off, {}, w.images);
    const issues = outfitIssues(r.body, buildBody(r.body), new Map([...w.images, ...off]), w.moves);
    const codes = issues.map((i) => i.code);
    expect(codes).toContain("outfit.size");
    expect(codes).toContain("outfit.fit");
    expect(issues.find((i) => i.code === "outfit.look")?.message).toMatch(/face--shut/);
  });

  it("brings dangles with an outfit", () => {
    const w = wren();
    const body: BodyFile = {
      ...w.body,
      dangles: [
        {
          name: "cape",
          parent: "chest",
          points: [
            [100, 100],
            [100, 160],
          ],
          preset: "cloth",
        },
      ],
      outfits: [{ name: "caped", dangles: ["cape"] }],
    };
    const built = buildBody(body);
    const rig = new Rig(built.rig);
    const j = built.joint("cape.1");
    expect(rig.active[j]).toBe(0);
    rig.wear(["caped"]);
    expect(rig.active[j]).toBe(1);
  });

  it("ships outfits with their pieces, dangles and tints", () => {
    const w = wren();
    const r = outfitFromParts(w.body, "knight", w.knight, { tints: { body: "#3355cc" } }, w.images);
    const body: BodyFile = {
      ...r.body,
      dangles: [
        {
          name: "cape",
          parent: "chest",
          points: [
            [100, 100],
            [100, 160],
          ],
        },
      ],
      outfits: (r.body.outfits ?? []).map((o) => ({ ...o, dangles: ["cape"] })),
    };
    const c = loadCharacter({
      id: "wren",
      body,
      template: w.t,
      moves: w.moves,
      images: new Map([...w.images, ...w.knight]),
    });
    const shipped = bakeCharacter(c).rig;
    const knight = shipped.outfits.find((o) => o.name === "knight");
    expect(knight?.tints?.["body.tint"]?.[2]).toBeCloseTo(0xcc / 255, 2);
    expect(knight?.dangles?.length).toBeGreaterThan(0);
    const loaded = loadShippedRig({ ...shipped, atlas: { ...shipped.atlas, image: "" } });
    const rig = new Rig(loaded.data);
    const cape = loaded.data.joints.findIndex((j) => j.name === "cape.1");
    expect(rig.active[cape]).toBe(0);
    rig.wear(["knight"]);
    expect(rig.active[cape]).toBe(1);
    const mask = loaded.data.pieces.findIndex((p) => p.name === "body.tint");
    expect(rig.pieceColor(mask)[3]).toBe(1);
    expect(loaded.data.pieces[mask]?.tintOf).toBe(
      loaded.data.pieces.findIndex((p) => p.name === "body"),
    );
  });

  it("draws a guide in place for the art agent", () => {
    const w = wren();
    const c = loadCharacter({
      id: "wren",
      body: w.body,
      template: w.t,
      moves: w.moves,
      images: w.images,
    });
    const g = partsGuide(w.body, c.built, c.poser, w.images, w.moves, "knight");
    expect(g.image.width).toBe(200);
    expect(g.text.join("\n")).toMatch(/body \(on hip/);
    expect(g.text.join("\n")).toMatch(/looks the moves use: face: shut/);
    expect(g.text.join("\n")).toMatch(/mosim anim outfit <id> knight/);
    // Pixels where the body piece is.
    expect(g.image.data[(120 * 200 + 100) * 4 + 3]).toBeGreaterThan(0);
    // A body with no parts yet: the template's stance as a stick figure.
    const empty: BodyFile = { ...w.body, pieces: [] };
    const e = loadCharacter({ id: "x", body: empty, template: w.t, moves: [], images: new Map() });
    const stick = partsGuide(empty, e.built, e.poser, new Map(), []);
    expect(stick.text.join("\n")).toMatch(/stance/);
    expect(stick.image.data.some((v, i) => i % 4 === 3 && v > 0)).toBe(true);
  });
});
