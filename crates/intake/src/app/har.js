// Opens a web game in headless Chrome and saves what it loads (doc 15, web sources): scripts,
// JSON, atlases, CSV and source maps, one file per URL under `dest/<host>/<path>`, plus a
// screenshot. The page runs in Chrome's sandbox with a throwaway profile; nothing it loads is run
// outside the browser. Run by `app/web.rs` under node 22+ (global WebSocket, fetch), after the engine's `chrome.js`.
//
// stdin:  { chrome, url, dest, shot, waitMs, maxFiles, maxBytes }
// stdout: { files: [{ url, file, mime, bytes }], title, error? }

const KEEP = /\.(js|mjs|json|atlas|csv|tsv|map|txt|xml|tmj|tmx|fnt|plist|skel)(\?|$)/i;
const KEEP_MIME = /(javascript|json|csv|xml|text\/plain)/i;

/** `dest/<host>/<path>`, made safe: no `..`, no absolute parts, a name for `/`. */
function target(dest, url) {
  const u = new URL(url);
  let p = decodeURIComponent(u.pathname)
    .split("/")
    .filter((s) => s && s !== "." && s !== "..")
    .map((s) => s.replace(/[^\w.\-@]/g, "_"))
    .join("/");
  if (!p || p.endsWith("/")) p += "index.html";
  return path.join(dest, u.host.replace(/[^\w.-]/g, "_"), p);
}

async function main() {
  const input = JSON.parse(await readStdin());
  const browser = launchChrome(input.chrome, "har");
  const files = [];
  let title = "";
  let cdp;
  try {
    const { port } = await waitForPort(browser, 20000);
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((t) => t.type === "page");
    if (!page) throw new Error("Chrome opened no page");
    cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Network.enable", { maxResourceBufferSize: 64 * 1024 * 1024 });
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const responses = new Map();
    const done = new Set();
    cdp.on((msg) => {
      if (msg.method === "Network.responseReceived") {
        const { requestId, response } = msg.params;
        if (KEEP.test(response.url) || KEEP_MIME.test(response.mimeType ?? "")) {
          responses.set(requestId, { url: response.url, mime: response.mimeType });
        }
      } else if (msg.method === "Network.loadingFinished") {
        done.add(msg.params.requestId);
      }
    });
    const nav = await cdp.send("Page.navigate", { url: input.url });
    if (nav.errorText) throw new Error(`can't open the page: ${nav.errorText}`);
    await sleep(input.waitMs ?? 10000);
    const shot = await cdp.send("Page.captureScreenshot", { format: "png" }).catch(() => null);
    if (shot && input.shot) {
      fs.mkdirSync(path.dirname(input.shot), { recursive: true });
      fs.writeFileSync(input.shot, Buffer.from(shot.data, "base64"));
    }
    title = await cdp
      .send("Runtime.evaluate", { expression: "document.title", returnByValue: true })
      .then((r) => r.result?.value ?? "")
      .catch(() => "");
    let total = 0;
    for (const [id, r] of responses) {
      if (files.length >= (input.maxFiles ?? 300) || !done.has(id)) continue;
      if (!/^https?:/.test(r.url)) continue;
      const body = await cdp.send("Network.getResponseBody", { requestId: id }).catch(() => null);
      if (!body) continue;
      const bytes = Buffer.from(body.body, body.base64Encoded ? "base64" : "utf8");
      if (bytes.length > (input.maxBytes ?? 30 * 1024 * 1024)) continue;
      total += bytes.length;
      if (total > 512 * 1024 * 1024) break;
      const file = target(input.dest, r.url);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
      files.push({ url: r.url, file, mime: r.mime ?? "", bytes: bytes.length });
    }
  } catch (error) {
    process.stdout.write(JSON.stringify({ files, title, error: String(error.message ?? error) }));
    return;
  } finally {
    cdp?.close();
    await closeChrome(browser);
  }
  process.stdout.write(JSON.stringify({ files, title }));
}

main().catch((error) => {
  process.stderr.write(`${error.message ?? error}\n`);
  process.exit(1);
});
