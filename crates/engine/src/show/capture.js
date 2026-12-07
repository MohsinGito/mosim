// The one browser helper behind every picture Mosim takes (`show/capture.rs`): opens pages in
// headless Chrome over the DevTools protocol, each in its own browser context (fresh storage), and
// for each one waits as asked, runs what it is told, shoots, and reads what the game reports.
// A page with `frames` holds the page's clock (`clock.js`) and shoots at exact times.
// Run under node 22+ (global WebSocket, fetch), after `chrome.js`.
//
// stdin:  { chrome, clock, concurrency, deadlineMs, pages: [{ url, width, height, dpr, offline,
//           ready, readyMs, start, settle, waitMs, fallbackMs, poll, timeoutMs, expect, shot,
//           frames: { dir, times, after, afterMs } }] }
// stdout: { pages: [{ ok, value, error, console, issues, frames: [{ file, t, numbers }], played }] }

const FRAME_MS = 1000 / 60;

async function evaluate(cdp, session, expression) {
  const r = await cdp.send(
    "Runtime.evaluate",
    { expression, returnByValue: true, awaitPromise: true },
    session,
  );
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error(d.exception?.description?.split("\n")[0] ?? d.text);
  }
  return r.result?.value;
}

// The page's requests in flight, so a page waits until its files are in rather than a fixed time.
function trackNetwork(cdp, session) {
  const inflight = new Set();
  let last = Date.now();
  const off = cdp.on((msg) => {
    if (msg.sessionId !== session) return;
    const id = msg.params?.requestId;
    if (msg.method === "Network.requestWillBeSent") inflight.add(id);
    else if (msg.method === "Network.loadingFinished" || msg.method === "Network.loadingFailed")
      inflight.delete(id);
    else return;
    last = Date.now();
  });
  return {
    off,
    quietFor: () => (inflight.size === 0 ? Date.now() - last : 0),
    async quiet(capMs) {
      const start = Date.now();
      while (inflight.size > 0 && Date.now() - start < capMs) await sleep(5);
    },
  };
}

// What `expect` says the game's state should be, against `globalThis.__mosimState` (an object,
// or a function returning one). Keys may be dot paths. Returns what's wrong.
async function checkState(cdp, session, expect) {
  const raw = await evaluate(
    cdp,
    session,
    "(() => { const s = globalThis.__mosimState; const v = typeof s === 'function' ? s() : s; return v === undefined ? 'null' : JSON.stringify(v); })()",
  ).catch(() => null);
  const state = raw ? JSON.parse(raw) : null;
  if (state === null || typeof state !== "object") {
    return ["the game exposes no globalThis.__mosimState"];
  }
  const wrong = [];
  for (const [key, want] of Object.entries(expect)) {
    const got = key.split(".").reduce((o, k) => (o == null ? undefined : o[k]), state);
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      wrong.push(
        `${key} is ${got === undefined ? "missing" : JSON.stringify(got)}, expected ${JSON.stringify(want)}`,
      );
    }
  }
  return wrong;
}

// Shoots as soon as the stage is built (`__mosimStage`, set by the runtime), no file has loaded
// for a moment and two frames have drawn; `waitMs` is only the upper bound. A page that never sets
// the flag (an older runtime, a mockup) shoots after `fallbackMs`.
async function settle(cdp, session, net, page) {
  const start = Date.now();
  const cap = page.waitMs ?? 1500;
  const fallback = page.fallbackMs ?? 1100;
  while (Date.now() - start < cap) {
    const built = await evaluate(cdp, session, "globalThis.__mosimStage === 'built'").catch(
      () => false,
    );
    if ((built || Date.now() - start >= fallback) && net.quietFor() >= 150) break;
    await sleep(40);
  }
  await evaluate(
    cdp,
    session,
    "document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))",
  ).catch(() => {});
}

async function shoot(cdp, session, file) {
  const { data } = await withTimeout(
    cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, session),
    20_000,
    "screenshot",
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(data, "base64"));
}

// Moves the held clock once the page has nothing loading, so the game sees its files and replies
// at the same game time on every run.
async function step(cdp, session, net, ms) {
  await net.quiet(3000);
  return evaluate(cdp, session, `globalThis.__mosimClock.step(${ms})`);
}

const PLAYED = "globalThis.__mosimCheck?.played?.() ?? []";

// Shoots `frames.times` (ms after `start`, or after the moment `frames.after` first plays).
async function film(cdp, session, net, frames) {
  let now = await evaluate(cdp, session, "globalThis.__mosimClock.now()");
  let origin = now;
  if (frames.after) {
    if (!(await evaluate(cdp, session, "typeof globalThis.__mosimCheck?.played === 'function'"))) {
      throw new Error(
        "this game's copy of Mosim's runtime is too old to report moments; restart the game from Mosim (that updates it)",
      );
    }
    const limit = now + (frames.afterMs ?? 20_000);
    const find = `(${PLAYED}).find((p) => p.kind === "moment" && p.id === ${JSON.stringify(frames.after)})?.t ?? null`;
    for (;;) {
      const t = await evaluate(cdp, session, find);
      if (t !== null) {
        origin = t;
        break;
      }
      if (now >= limit) {
        throw new Error(
          `the game didn't report ${frames.after} playing within ${Math.round((frames.afterMs ?? 20_000) / 1000)} s`,
        );
      }
      now = await step(cdp, session, net, FRAME_MS);
    }
  }
  const shots = [];
  for (const [i, t] of frames.times.entries()) {
    const at = origin + t;
    while (now < at - 0.01) now = await step(cdp, session, net, Math.min(FRAME_MS, at - now));
    const file = path.join(frames.dir, `f${String(i).padStart(3, "0")}.png`);
    await shoot(cdp, session, file);
    const numbers = await evaluate(
      cdp,
      session,
      "globalThis.__mosimCheck?.frame?.() ?? null",
    ).catch(() => null);
    shots.push({ file, t: now - origin, ...(numbers ? { numbers } : {}) });
  }
  const played = (await evaluate(cdp, session, PLAYED).catch(() => []))
    .filter((p) => p.t >= origin - 0.5)
    .map((p) => ({ ...p, t: p.t - origin }));
  return { frames: shots, played };
}

async function runPage(cdp, clock, page) {
  const consoleErrors = [];
  const { browserContextId } = await cdp.send("Target.createBrowserContext", {
    disposeOnDetach: true,
  });
  const { targetId } = await cdp.send("Target.createTarget", {
    url: "about:blank",
    browserContextId,
  });
  const { sessionId: s } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const offConsole = cdp.on((msg) => {
    if (msg.sessionId !== s) return;
    if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      consoleErrors.push(d.exception?.description?.split("\n")[0] ?? d.text);
    } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      consoleErrors.push(
        msg.params.args
          .map((a) => a.value ?? a.description ?? "")
          .join(" ")
          .slice(0, 300),
      );
    }
  });
  const net = trackNetwork(cdp, s);
  const held = Boolean(page.frames);
  try {
    await cdp.send("Page.enable", {}, s);
    await cdp.send("Runtime.enable", {}, s);
    await cdp.send("Network.enable", {}, s).catch(() => {});
    if (page.offline) {
      await cdp.send(
        "Network.emulateNetworkConditions",
        { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
        s,
      );
    }
    const dpr = page.dpr ?? 1;
    await cdp.send(
      "Emulation.setDeviceMetricsOverride",
      {
        width: Math.round(page.width ?? 390),
        height: Math.round(page.height ?? 844),
        deviceScaleFactor: dpr,
        mobile: dpr > 1 && (page.width ?? 390) < 1000,
      },
      s,
    );
    // Keep timers and frames running at full speed in a page that isn't in front.
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, s).catch(() => {});
    if (held) await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: clock }, s);
    const loaded = new Promise((resolve) => {
      const stop = cdp.on((msg) => {
        if (msg.sessionId === s && msg.method === "Page.loadEventFired") {
          stop();
          resolve();
        }
      });
    });
    const nav = await cdp.send("Page.navigate", { url: page.url }, s);
    if (nav.errorText) throw new Error(`can't open ${page.url}: ${nav.errorText}`);
    await withTimeout(loaded, 30_000, "page load");
    if (page.ready) {
      const until = Date.now() + (page.readyMs ?? 15_000);
      for (;;) {
        if (await evaluate(cdp, s, page.ready).catch(() => false)) break;
        if (Date.now() > until) throw new Error("the game didn't get ready");
        if (held) await step(cdp, s, net, FRAME_MS);
        else await sleep(200);
      }
    }
    if (page.start) await evaluate(cdp, s, page.start);
    let filmed = {};
    let value = null;
    if (held) filmed = await film(cdp, s, net, page.frames);
    else if (page.poll) {
      const until = Date.now() + (page.timeoutMs ?? 60_000);
      for (;;) {
        value = await evaluate(cdp, s, page.poll);
        if (value !== null && value !== undefined) break;
        if (Date.now() > until) throw new Error("timed out");
        await sleep(500);
      }
    } else if (page.settle) await settle(cdp, s, net, page);
    else await sleep(page.waitMs ?? 1500);
    if (page.shot) await shoot(cdp, s, page.shot);
    // What the game's Mosim runtime reported (dev builds): missing data, dead binds…
    const issues = await evaluate(cdp, s, "JSON.stringify(globalThis.__mosimIssues?.() ?? [])")
      .then((v) => JSON.parse(v ?? "[]"))
      .catch(() => []);
    const wrong = page.expect ? await checkState(cdp, s, page.expect) : [];
    return {
      ok: wrong.length === 0,
      value,
      ...(wrong.length ? { error: `state: ${wrong.join("; ")}` } : {}),
      console: consoleErrors.slice(0, 8),
      issues: issues.slice(0, 20),
      ...filmed,
    };
  } catch (error) {
    return { ok: false, error: String(error.message ?? error), console: consoleErrors.slice(0, 8) };
  } finally {
    offConsole();
    net.off();
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    await cdp.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
  }
}

async function main() {
  const input = JSON.parse(await readStdin());
  const browser = launchChrome(input.chrome, "capture", [
    "--hide-scrollbars",
    "--autoplay-policy=no-user-gesture-required",
    ...FULL_SPEED,
  ]);
  const results = new Array(input.pages.length);
  let cdp;
  // Never outlive the core's timeout.
  const deadline = setTimeout(() => {
    browser.chrome.kill("SIGKILL");
    fs.rmSync(browser.dir, { recursive: true, force: true });
    process.stderr.write("capture hit its deadline\n");
    process.exit(1);
  }, input.deadlineMs ?? 600_000);
  try {
    const { port, path: wsPath } = await waitForPort(browser, 20_000);
    cdp = await connect(`ws://127.0.0.1:${port}${wsPath}`);
    const cores = Math.max(1, Math.floor(os.cpus().length / 2));
    const n = Math.max(1, Math.min(input.concurrency ?? 1, cores, input.pages.length));
    // Each worker takes the next page until none are left; results keep the pages' order.
    let next = 0;
    const worker = async () => {
      while (next < input.pages.length) {
        const i = next++;
        results[i] = await runPage(cdp, input.clock, input.pages[i]);
      }
    };
    await Promise.all(Array.from({ length: n }, worker));
  } finally {
    clearTimeout(deadline);
    cdp?.close();
    await closeChrome(browser);
  }
  process.stdout.write(JSON.stringify({ pages: results }));
}

main().catch((error) => {
  process.stderr.write(`${error.message ?? error}\n`);
  process.exit(1);
});
