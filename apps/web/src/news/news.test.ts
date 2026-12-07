import { beforeEach, describe, expect, it } from "vitest";
import { useNewsStore } from "./store";

const s = () => useNewsStore.getState();

describe("news", () => {
  beforeEach(() => {
    useNewsStore.setState({ project: "p", known: {}, fresh: {} });
  });

  it("treats the first list as already there", () => {
    s().sync("character", ["a", "b"]);
    expect(s().fresh.character ?? []).toEqual([]);
  });

  it("marks later additions new until seen", () => {
    s().sync("character", ["a"]);
    s().sync("character", ["a", "b"]);
    expect(s().fresh.character).toEqual(["b"]);
    s().seen("character", "b");
    expect(s().fresh.character).toEqual([]);
  });

  it("drops new things that were removed, and doesn't bring back old ones", () => {
    s().sync("scenario", ["a"]);
    s().sync("scenario", ["a", "b"]);
    s().sync("scenario", []);
    expect(s().fresh.scenario).toEqual([]);
    s().sync("scenario", ["a"]);
    expect(s().fresh.scenario).toEqual([]);
  });
});
