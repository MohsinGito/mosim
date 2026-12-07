// Runs Electron for `npm run dev` (nodemon's exec). On macOS the stock binary is Electron.app, so the
// Dock, ⌘-Tab and the menu bar say "Electron" with Electron's icon. This clones it
// once into node_modules/.cache/mosim-dev/Mosim.app with Mosim's name, id and icon, and runs that.
// Packaged builds get all of this from electron-builder.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signDev } from "../../../scripts/sign-dev.mjs";

const desktop = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
/** The stock Electron executable (`require("electron")` is its path). */
const stock = require("electron");

function macApp() {
  const source = path.resolve(stock, "../../.."); // …/Electron.app
  const icon = path.join(desktop, "build/icon.png");
  const dir = path.join(desktop, "node_modules/.cache/mosim-dev");
  const app = path.join(dir, "Mosim.app");
  // The executable keeps its name: Electron sets `app.isPackaged` when it isn't called "Electron".
  const binary = path.join(app, "Contents/MacOS/Electron");
  const stamp = path.join(dir, "stamp");
  const version = fs.readFileSync(path.resolve(source, "../version"), "utf8").trim();
  const want = `${version} ${fs.statSync(icon).mtimeMs}`;
  if (fs.existsSync(binary) && fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8") === want) {
    return binary;
  }

  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    execFileSync("cp", ["-cR", source, app]); // APFS clone: instant, no extra disk
  } catch {
    fs.rmSync(app, { recursive: true, force: true });
    execFileSync("cp", ["-R", source, app]);
  }
  const plist = path.join(app, "Contents/Info.plist");
  for (const [key, value] of [
    ["CFBundleName", "Mosim"],
    ["CFBundleDisplayName", "Mosim"],
    ["CFBundleIdentifier", "dev.mosim.app.dev"],
  ]) {
    execFileSync("plutil", ["-replace", key, "-string", value, plist]);
  }
  const iconset = path.join(dir, "Mosim.iconset");
  fs.mkdirSync(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const [scale, suffix] of [
      [1, ""],
      [2, "@2x"],
    ]) {
      const px = String(size * scale);
      const out = path.join(iconset, `icon_${size}x${size}${suffix}.png`);
      execFileSync("sips", ["-z", px, px, icon, "--out", out], { stdio: "ignore" });
    }
  }
  const icns = path.join(app, "Contents/Resources/electron.icns");
  execFileSync("iconutil", ["-c", "icns", iconset, "-o", icns]);
  fs.rmSync(iconset, { recursive: true });
  // Editing the bundle breaks Electron's signature; Apple Silicon won't launch it unsigned.
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "ignore" });
  fs.writeFileSync(stamp, want);
  return binary;
}

// The core the sidecar runs, signed so the keychain trusts it across rebuilds (see sign-dev.mjs).
if (!process.env.MOSIM_CORE_BIN) signDev();

let binary = stock;
if (process.platform === "darwin") {
  try {
    binary = macApp();
  } catch (error) {
    console.error(
      `[dev-electron] using stock Electron (could not make Mosim.app: ${error.message})`,
    );
  }
}

const child = spawn(binary, [desktop, ...process.argv.slice(2)], { stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
