import { describe, expect, it } from "vitest";
import type { EditDoc } from "@/generated/EditDoc";
import { applyAll, clipEnd, fillDoc } from "../engine/ops";
import { layersAt } from "../engine/time";
import {
  addTrackOp,
  animOf,
  animOps,
  copyClips,
  cuts,
  displayOrder,
  duplicateOps,
  fitMusicOps,
  freezeOps,
  LOOKS,
  lookAt,
  lookPreset,
  nearestCut,
  newClip,
  pasteOps,
  placeOps,
  setFrameOps,
  shapeOfSettings,
  shapeSettings,
  speedOps,
  TEXT_STYLES,
  textClip,
  transitionOp,
} from "./actions";

const VIDEO = {
  kind: "media" as const,
  path: ".mosim/studio/captures/run.mp4",
  duration: 10_000_000,
};

function edit(): EditDoc {
  return fillDoc({
    version: 1,
    name: "Trailer",
    settings: { width: 1920, height: 1080, fps: 30, sampleRate: 48000 },
    tracks: [
      {
        id: "v1",
        kind: "video",
        muted: false,
        hidden: false,
        clips: [
          newClip("a", VIDEO, 4_000_000),
          { ...newClip("b", VIDEO, 3_000_000), start: 4_000_000, in: 5_000_000, out: 8_000_000 },
        ],
      },
      { id: "t1", kind: "text", muted: false, hidden: false, clips: [] },
      { id: "a1", kind: "audio", muted: false, hidden: false, clips: [] },
    ],
    markers: [],
  });
}

const clip = (d: EditDoc, id: string) => d.tracks.flatMap((t) => t.clips).find((c) => c.id === id);

describe("placing clips", () => {
  it("uses free room on a track of the kind", () => {
    const d = edit();
    const ops = placeOps(d, "video", newClip("n", VIDEO, 1_000_000), 7_000_000);
    expect(ops).toEqual([expect.objectContaining({ op: "insert", track: "v1" })]);
    expect(clip(applyAll(d, ops), "n")?.start).toBe(7_000_000);
  });
  it("pushes in after the clip under the playhead when the track is full there", () => {
    const d = edit();
    const after = applyAll(d, placeOps(d, "video", newClip("n", VIDEO, 1_000_000), 1_000_000));
    expect(clip(after, "n")?.start).toBe(4_000_000);
    expect(clip(after, "b")?.start).toBe(5_000_000);
  });
  it("puts stickers on a track above the main one", () => {
    const d = edit();
    const ops = placeOps(d, "video", newClip("s", { ...VIDEO, duration: null }, 5_000_000), 0, {
      overlay: true,
    });
    const after = applyAll(d, ops);
    expect(after.tracks.map((t) => t.id)).toEqual(["v1", "v2", "t1", "a1"]);
    expect(after.tracks[1]?.clips[0]?.id).toBe("s");
    expect(displayOrder(after)).toEqual([2, 1, 0, 3]);
  });
  it("adds tracks under the sound tracks", () => {
    expect(addTrackOp(edit(), "text")).toMatchObject({ index: 2, track: { id: "t2" } });
    expect(addTrackOp(edit(), "audio")).toMatchObject({ index: 3, track: { id: "a2" } });
  });
});

describe("clip actions", () => {
  it("speed keeps the start and moves later clips", () => {
    const d = edit();
    const after = applyAll(d, speedOps(d, "a", 2));
    expect(clipEnd(clip(after, "a") as never)).toBe(2_000_000);
    expect(clip(after, "b")?.start).toBe(2_000_000);
    const slow = applyAll(d, speedOps(d, "a", 0.5));
    expect(clip(slow, "b")?.start).toBe(8_000_000);
  });
  it("speed stretches fades and transitions to fit", () => {
    const d = applyAll(edit(), [
      { op: "set", clip: "b", path: "fadeOut", value: 1_000_000 },
      ...transitionOp(edit(), "b", "dissolve", 2_000_000),
    ]);
    const after = applyAll(d, speedOps(d, "b", 4));
    expect(clip(after, "b")?.fadeOut).toBe(250_000);
    expect(clip(after, "b")?.transition?.duration).toBe(500_000);
  });
  it("duplicates right after", () => {
    const d = edit();
    const after = applyAll(d, duplicateOps(d, "a"));
    expect(after.tracks[0]?.clips.map((c) => [c.id, c.start])).toEqual([
      ["a", 0],
      ["c1", 4_000_000],
      ["b", 8_000_000],
    ]);
  });
  it("copies and pastes keeping spacing", () => {
    const d = edit();
    const copied = copyClips(d, new Set(["a", "b"]));
    const { ops, ids } = pasteOps(d, copied, 7_000_000);
    const after = applyAll(d, ops);
    expect(ids).toEqual(["c1", "c2"]);
    expect(clip(after, "c1")?.start).toBe(7_000_000);
    expect(clip(after, "c2")?.start).toBe(11_000_000);
  });
  it("freezes inside a clip", () => {
    const d = edit();
    const after = applyAll(d, freezeOps(d, "a", 1_000_000, ".mosim/studio/imports/still.png"));
    expect(after.tracks[0]?.clips.map((c) => [c.id, c.start, clipEnd(c)])).toEqual([
      ["a", 0, 1_000_000],
      ["c1", 1_000_000, 3_000_000],
      ["c2", 3_000_000, 6_000_000],
      ["b", 6_000_000, 9_000_000],
    ]);
  });
});

describe("transitions", () => {
  it("finds cuts and sets one", () => {
    const d = edit();
    expect(cuts(d)).toEqual([{ track: 0, clip: "b", t: 4_000_000, kind: null }]);
    expect(nearestCut(d, 0)?.clip).toBe("b");
    const after = applyAll(d, transitionOp(d, "b", "dissolve"));
    expect(cuts(after)[0]?.kind).toBe("dissolve");
  });
  it("draws both clips during a dissolve", () => {
    const d = applyAll(edit(), transitionOp(edit(), "b", "dissolve", 1_000_000));
    const mid = layersAt(d, 4_500_000);
    expect(mid.map((a) => a.clip.id)).toEqual(["a", "b"]);
    expect(mid[0]?.source).toBe(4_500_000);
    expect(mid[1]?.fade).toBeCloseTo(0.5);
    expect(layersAt(d, 5_100_000).map((a) => a.clip.id)).toEqual(["b"]);
  });
  it("dips through black one clip at a time", () => {
    const d = applyAll(edit(), transitionOp(edit(), "b", "black", 1_000_000));
    expect(layersAt(d, 4_200_000).map((a) => a.clip.id)).toEqual(["a"]);
    expect(layersAt(d, 4_800_000).map((a) => a.clip.id)).toEqual(["b"]);
  });
});

describe("looks", () => {
  it("knows a preset at a strength", () => {
    const punchy = LOOKS[1] as (typeof LOOKS)[number];
    expect(lookPreset(lookAt(punchy, 0.8))).toEqual({
      preset: punchy,
      strength: expect.closeTo(0.8, 2),
    });
    expect(
      lookPreset({ brightness: 0.3, contrast: 0, saturation: 0, warmth: 0.1 }),
    ).toBeUndefined();
    expect(lookPreset(lookAt(punchy, 0))?.preset.id).toBe("none");
  });
});

describe("text", () => {
  const d = edit();
  const t = textClip("x", TEXT_STYLES[0] as (typeof TEXT_STYLES)[number], d.settings, "Inter");
  it("sizes a style for the edit", () => {
    expect(t.source).toMatchObject({ kind: "text", size: 130, bold: true });
  });
  it("adds, reads and replaces enter animations", () => {
    const placed = applyAll(d, [{ op: "insert", track: "t1", clip: t }]);
    const c = clip(placed, "x") as NonNullable<ReturnType<typeof clip>>;
    const risen = applyAll(placed, animOps(c, "rise", 1080));
    const r = clip(risen, "x") as typeof c;
    expect(animOf(r)).toBe("rise");
    const popped = applyAll(risen, animOps(r, "pop", 1080));
    expect(animOf(clip(popped, "x") as typeof c)).toBe("pop");
    expect(Object.keys((clip(popped, "x") as typeof c).keyframes).sort()).toEqual([
      "transform.opacity",
      "transform.scale",
    ]);
    // Moving it keeps the animation, ending where it was moved.
    const moved = applyAll(risen, setFrameOps(r, "transform.y", 200, 1080));
    const m = clip(moved, "x") as typeof c;
    expect(animOf(m)).toBe("rise");
    expect(m.keyframes["transform.y"]?.[1]?.value).toBe(200);
  });
});

describe("shapes and music", () => {
  it("makes shapes at a quality", () => {
    const s = edit().settings;
    expect(shapeSettings(s, "9:16", 1080)).toMatchObject({ width: 1080, height: 1920 });
    expect(shapeSettings(s, "4:5", 1080)).toMatchObject({ width: 1080, height: 1350 });
    expect(shapeSettings(s, "16:9", 720)).toMatchObject({ width: 1280, height: 720 });
    expect(shapeOfSettings(s)).toBe("16:9");
  });
  it("fits music to the video", () => {
    const d = applyAll(edit(), [
      {
        op: "insert",
        track: "a1",
        clip: newClip(
          "m",
          { kind: "media", path: ".mosim/studio/imports/theme.m4a", duration: 20_000_000 },
          20_000_000,
        ),
      },
    ]);
    const after = applyAll(d, fitMusicOps(d, "m"));
    const m = clip(after, "m") as NonNullable<ReturnType<typeof clip>>;
    expect(clipEnd(m)).toBe(7_000_000);
    expect(m.fadeOut).toBe(2_000_000);
  });
});
