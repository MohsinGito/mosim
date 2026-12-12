import { beforeEach, describe, expect, it } from "vitest";
import { useNewsStore } from "./store";

const s = () => useNewsStore.getState();
const ids = (...list: string[]) => list.map((id) => ({ id }));

describe("news", () => {
  beforeEach(() => {
    useNewsStore.setState({ project: "p", known: {}, fresh: {} });
  });

  it("treats the first list as already there", () => {
    s().sync("character", ids("a", "b"));
    expect(s().fresh.character ?? {}).toEqual({});
  });

  it("marks later additions new until seen", () => {
    s().sync("character", ids("a"));
    s().sync("character", ids("a", "b"));
    expect(s().fresh.character).toEqual({ b: "new" });
    s().seen("character", "b");
    expect(s().fresh.character).toEqual({});
  });

  it("drops new things that were removed, and doesn't bring back old ones", () => {
    s().sync("scenario", ids("a"));
    s().sync("scenario", ids("a", "b"));
    s().sync("scenario", []);
    expect(s().fresh.scenario).toEqual({});
    s().sync("scenario", ids("a"));
    expect(s().fresh.scenario).toEqual({});
  });

  it("marks a thing updated when its stamp changes, until seen", () => {
    s().sync("action", [{ id: "a", stamp: "1" }]);
    s().sync("action", [{ id: "a", stamp: "2" }]);
    expect(s().fresh.action).toEqual({ a: "updated" });
    s().seen("action", "a");
    s().sync("action", [{ id: "a", stamp: "2" }]);
    expect(s().fresh.action).toEqual({});
  });

  it("keeps a new thing new when it changes again", () => {
    s().sync("action", []);
    s().sync("action", [{ id: "a", stamp: "1" }]);
    s().sync("action", [{ id: "a", stamp: "2" }]);
    expect(s().fresh.action).toEqual({ a: "new" });
  });

  it("takes the user's own changes without calling them news", () => {
    s().sync("knob", [{ id: "a", stamp: "1" }]);
    s().sync("knob", [{ id: "a", stamp: "2" }], false);
    expect(s().fresh.knob ?? {}).toEqual({});
    s().sync("knob", [{ id: "a", stamp: "2" }]);
    expect(s().fresh.knob ?? {}).toEqual({});
  });

  it("gives a thing known from before stamps its first one quietly", () => {
    s().sync("scenario", ids("a"));
    s().sync("scenario", [{ id: "a", stamp: "1" }]);
    expect(s().fresh.scenario ?? {}).toEqual({});
  });

  it("marks everything seen at once", () => {
    s().sync("action", []);
    s().sync("action", ids("a", "b"));
    s().clear();
    expect(s().fresh).toEqual({});
  });
});
