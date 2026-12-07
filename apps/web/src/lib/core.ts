export interface CoreUrls {
  http: string;
  ws: string;
  /** Token the core requires on `/ws` and `/f`, or empty when it requires none. */
  token: string;
}

interface LocationLike {
  protocol: string;
  host: string;
  search?: string;
}

/**
 * Where to reach the core. Inside Electron the preload bridge provides the sidecar's URL and
 * token; in the browser the core is same-origin (`mosim serve`, or the Vite dev proxy), and a
 * token, if the core was started with one, comes from the page URL (`?token=`).
 */
export function resolveCoreUrls(
  bridge: { coreUrl?: string; coreToken?: string } | undefined,
  location: LocationLike,
): CoreUrls {
  const token = bridge?.coreToken || new URLSearchParams(location.search ?? "").get("token") || "";
  const query = token ? `?token=${encodeURIComponent(token)}` : "";
  if (bridge?.coreUrl) {
    const base = bridge.coreUrl.replace(/\/+$/, "");
    return { http: base, ws: `${base.replace(/^http/, "ws")}/ws${query}`, token };
  }
  const wsProtocol = location.protocol === "https:" ? "wss:" : "ws:";
  return {
    http: `${location.protocol}//${location.host}`,
    ws: `${wsProtocol}//${location.host}/ws${query}`,
    token,
  };
}

export const coreUrls = resolveCoreUrls(window.mosim, window.location);

/** When each project file last changed on disk (topic `project/<id>/files`), by project. */
const fileVersions = new Map<string, Record<string, number>>();

/** Records the file versions the core reported, so `fileUrl` points past stale cached copies. */
export function setFileVersions(project: string, versions: Record<string, number>) {
  fileVersions.set(project, versions);
}

/**
 * URL of a project file served by the core, for images and previews. A file that changed while
 * the core ran carries its version, so the new picture loads instead of the cached one.
 */
export function fileUrl(project: string, path: string): string {
  return servedUrl("f", project, path);
}

/**
 * URL of a small preview of a project picture (128 px), for tiles that show many pictures small;
 * the core makes it once and serves the picture itself when it's small already.
 */
export function previewUrl(project: string, path: string): string {
  return servedUrl("fp", project, path);
}

function servedUrl(route: "f" | "fp", project: string, path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const params = new URLSearchParams();
  if (coreUrls.token) params.set("token", coreUrls.token);
  const version = fileVersions.get(project)?.[path.replace(/^\.?\/+/, "")];
  if (version) params.set("v", String(version));
  const query = params.size ? `?${params}` : "";
  return `${coreUrls.http}/${route}/${encodeURIComponent(project)}/${encoded}${query}`;
}

/** The project and path of a `fileUrl`, or `null` for any other URL. */
export function parseFileUrl(url: string): { project: string; path: string } | null {
  const prefix = `${coreUrls.http}/f/`;
  if (!url.startsWith(prefix)) return null;
  const [project, ...rest] = url.slice(prefix.length).split("?")[0]?.split("/") ?? [];
  if (!project || rest.length === 0) return null;
  return { project: decodeURIComponent(project), path: rest.map(decodeURIComponent).join("/") };
}
