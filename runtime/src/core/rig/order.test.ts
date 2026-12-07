import { describe, expect, it } from "vitest";
import { orderChange, orderFor } from "./move";

const names = (body: string[], idx: number[] | null) =>
  (idx ?? body.map((_, i) => i)).map((i) => body[i]);

describe("orderChange", () => {
  it("turns the body's order into the target with the fewest moves", () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let t = 0; t < 200; t++) {
      const body = Array.from({ length: 2 + Math.floor(rand() * 12) }, (_, i) => `p${i}`);
      const target = [...body].sort(() => rand() - 0.5);
      const key = { at: 0, ...orderChange(body, target) };
      expect(names(body, orderFor(key, body))).toEqual(target);
    }
  });

  it("leaves unmoved pieces to the body, so later body changes still show", () => {
    const body = ["shadow", "leg", "torso", "collar", "arm", "head"];
    const key = {
      at: 0,
      ...orderChange(body, ["shadow", "leg", "arm", "torso", "collar", "head"]),
    };
    expect(key).toEqual({ at: 0, above: { arm: "leg" } });
    const edited = ["shadow", "collar", "leg", "torso", "arm", "head"];
    expect(names(edited, orderFor(key, edited))).toEqual([
      "shadow",
      "collar",
      "leg",
      "arm",
      "torso",
      "head",
    ]);
  });

  it("is empty when nothing moves", () => {
    expect(orderChange(["a", "b"], ["a", "b"])).toEqual({});
  });
});
