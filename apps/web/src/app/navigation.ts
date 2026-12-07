import type { AreaId } from "@/stores/app";

/** Where an indexed item lives in the app: `ui:shop@long` → Play's Scene view, shop, state long. */
export function routeForRef(
  ref: string,
): { area: AreaId; path: string[]; params: Record<string, string> } | null {
  const colon = ref.indexOf(":");
  if (colon < 0) return null;
  const kind = ref.slice(0, colon);
  const rest = ref.slice(colon + 1);
  const [id = "", state] = rest.split("@");
  const params: Record<string, string> = state ? { state } : {};
  switch (kind) {
    case "ui":
      return {
        area: "play",
        path: ["scene", `ui:${id}`],
        params: { ...params, bottom: "screens" },
      };
    case "moment":
      return { area: "play", path: ["game"], params: { ...params, moment: id } };
    case "sound":
    case "bus":
      return { area: "play", path: [], params: { ...params, bottom: "audio", sound: id } };
    case "product":
    case "placement":
      return { area: "monetization", path: [id], params };
    case "scene":
    case "actor":
      return { area: "play", path: ["scene", `${kind}:${id}`], params };
    case "scenario":
      return {
        area: "play",
        path: ["scene", `scenario:${id}`],
        params,
      };
    case "component":
      return { area: "play", path: ["scene"], params: { bottom: "kits" } };
    case "style":
    case "color":
    case "font":
    case "slice":
      return { area: "play", path: ["scene"], params: { bottom: "kits", kit: "1" } };
    case "step":
    case "level":
      return { area: "retention", path: ["funnel"], params };
    case "player":
      return { area: "retention", path: ["players"], params };
    case "art":
      return { area: "play", path: [], params: { ...params, art: id } };
    case "character":
      return { area: "characters", path: [id], params };
    case "task":
    case "card":
      return { area: "releases", path: [], params: { ...params, task: id } };
    case "doc":
      return { area: "design", path: ["doc", ...id.split("/")], params };
    case "config":
      return { area: "play", path: ["game"], params: { ...params, knob: id } };
    case "direction":
      return { area: "directions", path: [id], params };
    case "recipe":
      return { area: "directions", path: id.split("/"), params };
    default:
      return null;
  }
}
