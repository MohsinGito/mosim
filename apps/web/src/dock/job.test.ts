import { describe, expect, it } from "vitest";
import { pickAnimJob, pickArtJob, pickJob } from "./job";

const both = { jobs: ["tweak", "create"] };

describe("pickJob", () => {
  it("creates when asked for something new with nothing selected", () => {
    expect(pickJob("add a settings screen", { ...both, selected: false })).toBe("create");
    expect(pickJob("Make a shop popup", { ...both, selected: false })).toBe("create");
  });

  it("tweaks a selection or a change", () => {
    expect(pickJob("add a close button", { ...both, selected: true })).toBe("tweak");
    expect(pickJob("titles feel small", { ...both, selected: false })).toBe("tweak");
    expect(pickJob("make the chest burst bigger", { ...both, selected: false })).toBe("tweak");
  });

  it("uses the only job a section has", () => {
    expect(pickJob("titles feel small", { jobs: ["create"], selected: false })).toBe("create");
    expect(pickJob("add a level", { jobs: ["tweak"], selected: false })).toBe("tweak");
  });
});

describe("pickAnimJob", () => {
  it("picks the animation job from the words and the selection", () => {
    expect(
      pickAnimJob("Give the slime a full monster action set", { move: false, range: false }),
    ).toBe("set");
    expect(pickAnimJob("fit the body to the new parts", { move: false, range: false })).toBe(
      "body",
    );
    expect(pickAnimJob("hit lasts 0.6 s", { move: true, range: false })).toBe("tweak");
    expect(pickAnimJob("make this strike snappier", { move: true, range: true })).toBe("polish");
    expect(pickAnimJob("make this strike snappier", { move: true, range: false })).toBe("polish");
    expect(pickAnimJob("a heavy overhead smash", { move: false, range: false })).toBe("move");
    expect(pickAnimJob("make a new uppercut", { move: true, range: false })).toBe("move");
    expect(pickAnimJob("Draw a knight outfit for Wren", { move: false, range: false })).toBe(
      "parts",
    );
    expect(pickAnimJob("a blue team tint", { move: true, range: false })).toBe("parts");
    expect(pickAnimJob("fit the body to the new parts", { move: false, range: false })).toBe(
      "body",
    );
  });

  it("sends a whole new character to the character job, never straight to drawing", () => {
    const none = { move: false, range: false };
    expect(
      pickAnimJob(
        "Make a new rigged character: an anime heroine with a sword. Draw the art and make the moves.",
        none,
      ),
    ).toBe("character");
    expect(pickAnimJob("create a slime monster from scratch", none)).toBe("character");
    expect(pickAnimJob("make a new knight outfit for the character", none)).toBe("parts");
    expect(pickAnimJob("draw the hand looks sheet", none)).toBe("looks");
  });
});

describe("pickArtJob", () => {
  it("draws new art, has the art agent change a selected request, packs on request", () => {
    expect(pickArtJob("a gem icon for the shop", { selected: false })).toBe("draw");
    expect(pickArtJob("warmer rim light", { selected: true })).toBe("redraw");
    expect(pickArtJob("make a new coin icon", { selected: true })).toBe("draw");
    expect(pickArtJob("trim and pack the shop icons", { selected: false })).toBe("pack");
  });
});
