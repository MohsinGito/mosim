import { describe, expect, it } from "vitest";
import type { PlayableDoc } from "@/generated/PlayableDoc";
import {
  addStep,
  moveStep,
  networkProblem,
  networkState,
  removeStep,
  setKnob,
  shrinkTask,
  stepLine,
} from "./model";

const doc = (): PlayableDoc => ({
  name: "Coin run",
  orientation: "portrait",
  steps: [
    { id: "intro", kind: "intro", name: "Intro", note: "", hint: true, text: "Tap!", knobs: [] },
    {
      id: "play",
      kind: "play",
      name: "Play",
      note: "",
      hint: false,
      level: "coin-run",
      seconds: 20,
      difficulty: "easy",
      knobs: [{ id: "jump", label: "Jump", value: 1, options: [] }],
      next: "end",
    },
    { id: "end", kind: "end", name: "End card", note: "", hint: false, knobs: [] },
  ],
  things: [
    {
      id: "coins",
      label: "Coins",
      count: 24,
      knobs: [{ id: "n", label: "How many", value: 24, options: [] }],
    },
  ],
  knobs: [{ id: "juice", label: "Juice", value: "game", options: ["off", "game", "extra"] }],
  networks: ["meta"],
  store: {},
  from: ["scene:coin-run"],
});

describe("playable document", () => {
  it("says what a step is set to", () => {
    const d = doc();
    const at = (i: number) => {
      const s = d.steps[i];
      if (!s) throw new Error(`no step ${i}`);
      return s;
    };
    expect(stepLine(at(1))).toBe("coin-run · 20s · easy");
    expect(stepLine(at(0))).toBe("“Tap!” · hand");
    expect(stepLine(at(2))).toBe("Not set");
  });

  it("adds, moves and removes steps with free ids", () => {
    let d = addStep(doc(), "moment", "play");
    expect(d.steps.map((s) => s.id)).toEqual(["intro", "play", "moment", "end"]);
    d = addStep(d, "play");
    expect(d.steps.at(-1)?.id).toBe("play-2");
    expect(d.steps.at(-1)?.seconds).toBe(20);
    d = moveStep(d, "moment", -1);
    expect(d.steps.map((s) => s.id)).toEqual(["intro", "moment", "play", "end", "play-2"]);
    expect(moveStep(d, "intro", -1)).toBe(d);
    // Steps that went to a removed step go on to the next one.
    d = removeStep(d, "end");
    expect(d.steps.find((s) => s.id === "play")?.next).toBeUndefined();
  });

  it("sets a step's, a thing's and the whole ad's settings", () => {
    let d = setKnob(doc(), { step: "play" }, "jump", 1.4);
    d = setKnob(d, { thing: "coins" }, "n", 30);
    d = setKnob(d, "ad", "juice", "extra");
    expect(d.steps[1]?.knobs[0]?.value).toBe(1.4);
    expect(d.things[0]?.knobs[0]?.value).toBe(30);
    expect(d.knobs[0]?.value).toBe("extra");
  });

  it("reads a network's file checks and asks to shrink with the measured parts", () => {
    const file = {
      network: "meta",
      path: ".mosim/studio/coin-run/out/coin-run-meta.html",
      bytes: 2.2 * 1024 * 1024,
      files: 1,
      parts: { pictures: 1024 * 1024, sound: 512 * 1024, video: 0, fonts: 0, code: 300 * 1024 },
      checks: [
        { label: "File 2.2 MB (up to 2.0 MB)", ok: false },
        { label: "Everything is inside the file", ok: true },
      ],
    };
    expect(networkState(undefined)).toBe("none");
    expect(networkState(file)).toBe("bad");
    expect(networkProblem(file)).toBe("too big");
    const task = shrinkTask("coin-run", file, 2 * 1024 * 1024, "Meta");
    expect(task).toContain("it is 2.2 MB and the most Meta takes is 2.0 MB");
    expect(task).toContain("pictures 1.0 MB, sound 0.5 MB, video 0 KB");
  });
});
