import { describe, expect, it } from "vitest";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { StudioProject } from "@/generated/StudioProject";
import {
  filesOf,
  pendingMakes,
  projectsOf,
  shownWork,
  versionFiles,
  workItems,
  workRef,
} from "./work";

const media = (path: string, extra: Record<string, unknown> = {}) => ({
  path,
  kind: path.endsWith(".mp4") ? "video" : "image",
  bytes: 10,
  modified: 1,
  marks: 0,
  ...extra,
});

const studio = [
  {
    id: "launch",
    name: "Launch banners",
    kind: "design",
    meta: { name: null, kind: "design", notes: null, shots: [], devices: [] },
    media: [
      media(".mosim/studio/launch/launch.png", {
        width: 1080,
        height: 1080,
        modified: 5,
        design: { format: "image-ad", sizes: 4, versions: 3 },
      }),
    ],
  },
  {
    id: "captures",
    name: "Play captures",
    kind: "captures",
    meta: { name: null, kind: "captures", notes: null, shots: [], devices: [] },
    media: [media(".mosim/studio/captures/boss-run.mp4", { modified: 9, durationMs: 41000 })],
  },
  {
    id: "exports",
    name: "Exports",
    kind: "screenshots",
    meta: { name: null, kind: "screenshots", notes: null, shots: [], devices: [] },
    media: [
      media(".mosim/studio/exports/launch-main-v2-en.png", { modified: 2 }),
      media(".mosim/studio/exports/launch-main.png", { modified: 2 }),
      media(".mosim/studio/exports/other-main.png", { modified: 2 }),
    ],
  },
] as unknown as StudioProject[];

const session = (id: string, extra: Partial<SessionRecord>) =>
  ({
    id,
    section: "studio",
    status: "running",
    removed: false,
    touched: [],
    targets: [],
    title: "x",
    ...extra,
  }) as SessionRecord;

describe("Studio home", () => {
  it("splits projects from files, each with one plain word and who's working on it", () => {
    const busy = session("s1", { touched: [".mosim/studio/launch/launch.pic.json"] });
    const items = workItems(studio, [], [], [busy, session("s2", { status: "done" })]);
    const design = items.find((i) => i.key.endsWith("launch.png"));
    expect(design?.tag).toBe("Picture");
    expect(design?.count).toBe(12);
    expect(design?.making?.id).toBe("s1");
    const clip = items.find((i) => i.key.endsWith(".mp4"));
    expect(clip?.tag).toBe("Video · Recorded");
    expect(clip?.making).toBeUndefined();
    expect(projectsOf(items).map((i) => i.name)).toEqual(["Launch"]);
    // Exported files sit in Files with recordings, marked as exported.
    const files = filesOf(items);
    expect(files).toHaveLength(4);
    expect(shownWork(files, "picture", "")).toHaveLength(3);
    expect(shownWork(files, "picture", "")[0]?.tag).toBe("Image · Exported");
    expect(shownWork(files, "video", "").map((i) => i.name)).toEqual(["Boss run"]);
    expect(shownWork(projectsOf(items), "video", "")).toHaveLength(0);
    // A running Studio session that hasn't written into anything listed gets its own card.
    const fresh = session("s3", {});
    expect(pendingMakes(items, [busy, fresh]).map((s) => s.id)).toEqual(["s3"]);
  });

  it("keeps untouched recordings in Files and changed pictures in Your work", () => {
    const shots = [
      {
        ...studio[1],
        media: [
          media(".mosim/studio/captures/shot-a.png"),
          media(".mosim/studio/captures/shot-b.png", { edited: true }),
        ],
      },
    ] as unknown as StudioProject[];
    const raw = workItems(shots, [], [], []).map((i) => [i.name, i.raw]);
    expect(raw).toEqual([
      ["Shot a", true],
      ["Shot b", false],
    ]);
  });

  it("finds a design's exported versions", () => {
    expect(
      versionFiles(studio, ".mosim/studio/launch/launch.png").map((m) => m.path.split("/").pop()),
    ).toEqual(["launch-main-v2-en.png", "launch-main.png"]);
  });
});

describe("a design work with several pictures", () => {
  it("is one item named for the work, opening on its first picture", () => {
    const shots = {
      id: "shots",
      name: "Store shots",
      kind: "design",
      meta: { name: null, kind: "design", notes: null, shots: [], devices: [] },
      media: [
        media(".mosim/studio/shots/shots-10.png", {
          modified: 7,
          design: { format: "image-ad", sizes: 2, versions: 1 },
        }),
        media(".mosim/studio/shots/shots-2.png", {
          modified: 3,
          design: { format: "image-ad", sizes: 2, versions: 1 },
        }),
        media(".mosim/studio/shots/shots.png", {
          modified: 1,
          design: { format: "image-ad", sizes: 4, versions: 1 },
        }),
      ],
    } as unknown as StudioProject;
    const items = workItems([shots], [], [], []);
    expect(items).toHaveLength(1);
    const [one] = items;
    expect(one?.name).toBe("Store shots");
    expect(one?.tag).toBe("Pictures · 3");
    expect(one?.count).toBe(8);
    expect(one?.modified).toBe(7);
    expect(one?.open.path).toBe(".mosim/studio/shots/shots.png");
    // It opens on the picture it was last on, when that's still there.
    const back = workItems([shots], [], [], [], {
      shots: ".mosim/studio/shots/shots-10.png",
    });
    expect(back[0]?.open.path).toBe(".mosim/studio/shots/shots-10.png");
    const gone = workItems([shots], [], [], [], { shots: ".mosim/studio/shots/nope.png" });
    expect(gone[0]?.open.path).toBe(".mosim/studio/shots/shots.png");
  });

  it("keeps the game shots it's made from inside it", () => {
    const work = {
      id: "store",
      name: "Store screenshots",
      kind: "design",
      meta: { name: null, kind: "design", notes: null, shots: [], devices: [] },
      media: [
        media(".mosim/studio/store/boss.png", {
          design: { format: "store-screenshots", sizes: 1, versions: 1 },
        }),
        media(".mosim/studio/store/team.png", {
          design: { format: "store-screenshots", sizes: 1, versions: 1 },
        }),
        media(".mosim/studio/store/shots/a4-fight.png"),
        media(".mosim/studio/store/shots/m1-main.png"),
      ],
    } as unknown as StudioProject;
    const items = workItems([work], [], [], []);
    expect(items).toHaveLength(1);
    expect(items[0]?.tag).toBe("Pictures · 2");
  });
  it("puts exported files in Files, not in Projects", () => {
    const exports = {
      id: "exports",
      name: "Exports",
      kind: "screenshots",
      meta: { name: "Exports", kind: "screenshots", notes: null, shots: [], devices: [] },
      media: [
        media(".mosim/studio/exports/hero-main.png"),
        media(".mosim/studio/exports/logo-main.png"),
      ],
    } as unknown as StudioProject;
    const items = workItems([exports], [], [], []);
    expect(projectsOf(items)).toHaveLength(0);
    expect(filesOf(items).map((i) => i.tag)).toEqual(["Image · Exported", "Image · Exported"]);
  });
  it("drags a picture work by its folder", () => {
    const work = {
      id: "hero",
      name: "Hero",
      kind: "design",
      meta: { name: "Hero", kind: "design", notes: null, shots: [], devices: [] },
      media: [
        media(".mosim/studio/hero/a.png", { design: { format: "key-art", sizes: 1, versions: 1 } }),
        media(".mosim/studio/hero/b.png", { design: { format: "key-art", sizes: 1, versions: 1 } }),
      ],
    } as unknown as StudioProject;
    const [item] = workItems([work], [], [], []);
    expect(item && workRef(item)).toBe("work:hero");
  });
});
