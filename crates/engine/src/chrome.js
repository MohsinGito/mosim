// biome-ignore-all lint/correctness/noUnusedVariables: the scripts this is put in front of use them
// What every headless Chrome script shares (replay.js, headless.js, intake's har.js): reading the
// request, launching Chrome with a throwaway profile, talking DevTools. Rust puts this text in
// front of each script, so the functions below are in the script's own scope.
// Run under node 22+ (global WebSocket, fetch).

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => {
      data += c;
    });
    process.stdin.on("end", () => resolve(data));
  });
}

// Flags that keep timers and frames running at full speed in pages that aren't in front.
const FULL_SPEED = [
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
];

/** Starts Chrome with a throwaway profile; `extra` are flags for this caller. Always muted. */
function launchChrome(exe, name, extra = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mosim-${name}-`));
  const chrome = spawn(
    exe,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${dir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--mute-audio",
      // The real graphics card draws; software drawing only when the machine has none.
      "--enable-unsafe-swiftshader",
      ...extra,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  // Mosim stops this script with TERM when it runs too long: take Chrome and its profile along.
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.once(signal, () => {
      chrome.kill("SIGKILL");
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
      process.exit(1);
    });
  }
  return { chrome, dir };
}

/** Stops Chrome and removes its profile. */
async function closeChrome({ chrome, dir }) {
  chrome.kill("SIGKILL");
  await sleep(100);
  fs.rmSync(dir, { recursive: true, force: true });
}

async function waitForPort({ chrome, dir }, timeoutMs) {
  const file = path.join(dir, "DevToolsActivePort");
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (chrome.exitCode !== null) throw new Error(`Chrome exited (${chrome.exitCode})`);
    try {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      if (lines[0]?.trim() && lines[1]?.trim())
        return { port: lines[0].trim(), path: lines[1].trim() };
    } catch {}
    await sleep(100);
  }
  throw new Error("Chrome didn't open its DevTools port");
}

/** One DevTools connection; sessions are flattened (`sessionId` on each message). */
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let nextId = 0;
    const pending = new Map();
    const listeners = new Set();
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      } else {
        for (const l of listeners) l(msg);
      }
    };
    ws.onerror = () => reject(new Error("can't talk to Chrome"));
    ws.onopen = () =>
      resolve({
        send(method, params = {}, sessionId) {
          const id = ++nextId;
          ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
          return new Promise((res, rej) => pending.set(id, { resolve: res, reject: rej }));
        },
        on(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        close() {
          ws.close();
        },
      });
  });
}

// The timer is cleared once the promise settles, so a finished run exits at once.
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
