/**
 * What every agent-designed page (`views/<id>.html`) gets: Mosim's theme as CSS variables, a few
 * ready classes, and `window.mosim`, the only way out of its closed frame (data, files, actions).
 */

/** No network: data comes only through `mosim.*`. Pictures may come from the core's file server. */
const PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: http://127.0.0.1:*; media-src data: blob: http://127.0.0.1:*; font-src data:";

/** The tokens a page sees, read from the app so they follow dark/light and the accent. */
const TOKENS = [
  "bg",
  "bg-2",
  "surface",
  "surface-2",
  "surface-3",
  "line",
  "line-2",
  "fg",
  "muted",
  "faint",
  "accent",
  "accent-fg",
  "iris",
  "ok",
  "warn",
  "bad",
  "info",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "chart-6",
  "radius-control",
  "radius-card",
  "font-ui",
  "font-mono",
];

/** Marks Mosim's messages to and from a page. */
export const PAGE = "mosim-page";

function themeCss(): string {
  const style = getComputedStyle(document.documentElement);
  const vars = TOKENS.map((t) => `--${t}:${style.getPropertyValue(`--${t}`).trim()};`).join("");
  return `:root{${vars}color-scheme:${style.colorScheme || "dark"}}`;
}

const KIT_CSS = `
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.5 var(--font-ui)}
body{padding:20px 24px}
h1,h2,h3{margin:0 0 8px;font-weight:600;letter-spacing:-.01em}
h1{font-size:20px}h2{font-size:16px}h3{font-size:13px}
.m-muted{color:var(--muted)}.m-faint{color:var(--faint);font-size:12px}
.m-row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.m-grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(220px,1fr))}
.m-card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius-card);padding:14px}
.m-label{font-size:12px;color:var(--muted);font-weight:500}
.m-stat{font-size:24px;line-height:1.2;font-weight:600;font-variant-numeric:tabular-nums}
.m-btn{font:inherit;color:var(--fg);background:var(--surface-2);border:1px solid var(--line-2);border-radius:var(--radius-control);padding:5px 12px;cursor:pointer}
.m-btn:hover{background:var(--surface-3)}
.m-btn.primary{background:var(--accent);color:var(--accent-fg);border-color:transparent}
.m-btn:disabled{opacity:.5;cursor:default}
.m-input{font:inherit;color:var(--fg);background:var(--bg-2);border:1px solid var(--line-2);border-radius:var(--radius-control);padding:5px 8px}
.m-badge{display:inline-block;padding:0 7px;border-radius:99px;font-size:11px;background:var(--surface-3);color:var(--muted)}
.m-badge.ok{color:var(--ok)}.m-badge.warn{color:var(--warn)}.m-badge.bad{color:var(--bad)}
.m-table{width:100%;border-collapse:collapse}
.m-table th{text-align:left;font-weight:500;color:var(--faint);font-size:12px}
.m-table th,.m-table td{padding:6px 8px;border-bottom:1px solid var(--line)}
.m-table td{font-variant-numeric:tabular-nums}
`;

/** `window.mosim`: call/act/read/file go to Mosim and resolve with its answer; chart draws an SVG. */
const BRIDGE = `
window.mosim = (() => {
  let n = 0;
  const wait = new Map();
  addEventListener("message", (e) => {
    const m = e.data;
    if (!m || m.kit !== "${PAGE}" || !wait.has(m.id)) return;
    const [ok, no] = wait.get(m.id);
    wait.delete(m.id);
    if (m.error !== undefined) no(new Error(m.error)); else ok(m.value);
  });
  const ask = (kind, body) => new Promise((ok, no) => {
    const id = ++n;
    wait.set(id, [ok, no]);
    parent.postMessage({ kit: "${PAGE}", id, kind, ...body }, "*");
  });
  const svg = (tag, attrs) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  };
  const chart = (el, rows, { x, y, kind = "line", height = 160 } = {}) => {
    const ys = Array.isArray(y) ? y : [y];
    const w = el.clientWidth || 400, h = height, pad = 4;
    const max = Math.max(1, ...rows.flatMap((r) => ys.map((k) => Number(r[k]) || 0)));
    const root = svg("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h });
    const step = rows.length > 1 ? (w - pad * 2) / (rows.length - 1) : 0;
    const at = (v) => h - pad - (v / max) * (h - pad * 2);
    ys.forEach((k, i) => {
      const color = "var(--chart-" + ((i % 6) + 1) + ")";
      if (kind === "bar") {
        const bw = (w / Math.max(1, rows.length)) / ys.length;
        rows.forEach((r, j) => {
          const v = Number(r[k]) || 0;
          const t = svg("rect", { x: j * bw * ys.length + i * bw + 1, y: at(v), width: Math.max(1, bw - 2), height: h - pad - at(v), fill: color, rx: 2 });
          t.appendChild(svg("title", {})).textContent = (x ? r[x] + ": " : "") + v;
          root.appendChild(t);
        });
      } else {
        const d = rows.map((r, j) => (j ? "L" : "M") + (pad + j * step) + " " + at(Number(r[k]) || 0)).join(" ");
        root.appendChild(svg("path", { d, fill: "none", stroke: color, "stroke-width": 2 }));
      }
    });
    el.replaceChildren(root);
    return root;
  };
  return {
    section: __SECTION__,
    call: (fn, args = {}, opts = {}) => ask("call", { fn, args, fresh: !!opts.fresh }),
    act: (fn, args = {}, opts = {}) => ask("act", { fn, args, title: opts.title, confirm: opts.confirm, schema: opts.schema }),
    read: (path) => ask("read", { path }),
    file: (path) => ask("file", { path }),
    chart,
  };
})();
`;

/** The page as the `srcdoc` of a closed frame: CSP first, then theme, kit and bridge, then the file. */
export function pageDoc(html: string, section: string): string {
  const head = `<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}"><style>${themeCss()}${KIT_CSS}</style><script>${BRIDGE.replace("__SECTION__", JSON.stringify(section))}</script>`;
  const doctype = html.match(/^\s*<!doctype[^>]*>/i)?.[0] ?? "<!doctype html>";
  return `${doctype.trim()}${head}${html.replace(/^\s*<!doctype[^>]*>/i, "")}`;
}

/** A request from a page, or null when the message isn't one. */
export type PageAsk =
  | { id: number; kind: "call"; fn: string; args: Record<string, unknown>; fresh: boolean }
  | {
      id: number;
      kind: "act";
      fn: string;
      args: Record<string, unknown>;
      title?: string;
      confirm?: string;
      schema?: Record<string, unknown>;
    }
  | { id: number; kind: "read"; path: string }
  | { id: number; kind: "file"; path: string };

export function readAsk(data: unknown): PageAsk | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  if (m.kit !== PAGE || typeof m.id !== "number") return null;
  if ((m.kind === "call" || m.kind === "act") && typeof m.fn === "string") {
    const args = m.args && typeof m.args === "object" ? (m.args as Record<string, unknown>) : {};
    return { ...(m as object), args } as PageAsk;
  }
  if ((m.kind === "read" || m.kind === "file") && typeof m.path === "string") return m as PageAsk;
  return null;
}
