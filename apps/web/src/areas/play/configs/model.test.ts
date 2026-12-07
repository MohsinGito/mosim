import { describe, expect, it } from "vitest";
import { axisLabels } from "./model";

describe("axisLabels", () => {
  it("names a two-number range Min and Max", () => {
    const knob = {
      name: "Damage tyrant burn",
      path: "damage.tyrantBurn",
      says: "Damage range of the fire.",
    };
    expect(axisLabels(knob, 2)).toEqual(["Min", "Max"]);
  });
  it("names a position by axis", () => {
    expect(axisLabels({ name: "Offset", path: "camera.offset" }, 3)).toEqual(["X", "Y", "Z"]);
    expect(axisLabels({ name: "Spawn point", path: "spawn" }, 2)).toEqual(["X", "Y"]);
  });
});
