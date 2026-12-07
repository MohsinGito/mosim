import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import path from "node:path";
import { app } from "electron";

export interface CoreSidecar {
  /** Base URL of the running core, e.g. `http://127.0.0.1:51234`. */
  readonly url: string;
  /** Per-launch secret the core requires on `/ws` and `/f`. */
  readonly token: string;
  stop(): void;
}

const HOST = "127.0.0.1";

/** Spawns the Rust core (`mosim serve`) on a free loopback port and waits until it is healthy. */
export async function startCore(): Promise<CoreSidecar> {
  const port = await findFreePort();
  const binary = coreBinaryPath();
  const url = `http://${HOST}:${port}`;
  // Other local processes can reach the loopback port; the token keeps them out.
  const token = randomBytes(24).toString("base64url");

  console.log(`[core] starting ${binary} on ${url}`);
  const child: ChildProcess = spawn(
    binary,
    ["serve", "--no-web", "--exit-with-stdin", "--host", HOST, "--port", String(port)],
    // stdin stays piped: the core exits when it closes, so it can't outlive a crashed shell.
    {
      stdio: ["pipe", "inherit", "inherit"],
      windowsHide: true,
      env: { ...process.env, MOSIM_TOKEN: token },
    },
  );

  child.on("error", (err) => console.error("[core] failed to start:", err));
  child.on("exit", (code, signal) => console.log(`[core] exited (code=${code}, signal=${signal})`));

  await waitForHealthy(url).catch((err: unknown) => console.error("[core]", err));

  return {
    url,
    token,
    stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
}

function coreBinaryPath(): string {
  const exe = process.platform === "win32" ? "mosim.exe" : "mosim";
  if (app.isPackaged) return path.join(process.resourcesPath, "bin", exe);
  // Dev: the debug build from `cargo build -p mosim-cli` (run by `npm run dev`).
  return process.env.MOSIM_CORE_BIN ?? path.resolve(app.getAppPath(), "../../target/debug", exe);
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, HOST, () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("could not determine a free port"));
      });
    });
  });
}

async function waitForHealthy(url: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1_000) });
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`core did not become healthy within ${timeoutMs}ms`);
}
