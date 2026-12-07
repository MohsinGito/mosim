import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  protocol,
  type Rectangle,
  shell,
} from "electron";
import { type AppCommand, CORE_TOKEN_ARG, CORE_URL_ARG, IPC, PROJECT_ARG } from "../shared/bridge";
import { googleSignIn } from "./google";
import { setAppMenu } from "./menu";
import { loadWindows, type SavedWindow, saveWindows } from "./session";
import { type CoreSidecar, startCore } from "./sidecar";
import { startAutoUpdates } from "./updater";

const DEV_SERVER_URL = process.env.MOSIM_DEV_SERVER_URL ?? "http://127.0.0.1:7421";
// Production UI is served from app://mosim/ (origin "app://mosim", trusted by the core's CORS).
const APP_SCHEME = "app";
const APP_ORIGIN = `${APP_SCHEME}://mosim`;
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  // Project assets come from the core (`/f/...`).
  "img-src 'self' data: blob: http://127.0.0.1:*",
  "media-src 'self' blob: http://127.0.0.1:*",
  "font-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*",
  // Game view embeds the game's own dev server; Scene view, Mosim's own stage page.
  "frame-src 'self' http://localhost:* http://127.0.0.1:*",
].join("; ");

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let core: CoreSidecar | undefined;

/** Every open window and the project folder it shows, in opening order (what a relaunch restores). */
const windows = new Map<BrowserWindow, string | null>();
/** Set once quitting starts, so the windows closing on the way out stay in the saved list. */
let quitting = false;

// Packaged builds get the icon from electron-builder (build/icon.png). In dev the binary is the stock
// Electron one, so set the Mosim icon on the dock and windows ourselves.
const DEV_ICON = app.isPackaged
  ? undefined
  : nativeImage.createFromPath(path.join(app.getAppPath(), "build/icon.png"));

// Windows groups the taskbar and names notifications by this id; in dev it would be Electron's.
if (process.platform === "win32") app.setAppUserModelId("dev.mosim.app");

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const win = BrowserWindow.getFocusedWindow() ?? [...windows.keys()].at(-1);
    if (win) reveal(win);
    else if (core) createWindow(core, { project: null });
  });

  app.whenReady().then(async () => {
    if (app.isPackaged) registerAppProtocol(path.join(process.resourcesPath, "web"));
    if (DEV_ICON && !DEV_ICON.isEmpty()) app.dock?.setIcon(DEV_ICON);
    app.setAboutPanelOptions({ applicationName: "Mosim", applicationVersion: app.getVersion() });
    registerIpc();
    setAppMenu({
      newWindow: () => {
        if (core) createWindow(core, { project: null });
      },
      openProject: () => {
        const win = BrowserWindow.getFocusedWindow() ?? [...windows.keys()].at(-1);
        if (win) sendCommand(win, "open-project");
        else if (core) createWindow(core, { project: null });
      },
    });
    core = await startCore();
    restoreWindows(core);
    startAutoUpdates();

    app.on("activate", () => {
      if (core && windows.size === 0) createWindow(core, { project: null });
    });
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  // On Windows and Linux the last window has already closed (and saved itself) by now.
  if (windows.size > 0) saveSession();
  quitting = true;
});

app.on("will-quit", () => {
  core?.stop();
});

/** Reopens the windows from last time, each on its project; one window on a first launch. */
function restoreWindows(core: CoreSidecar) {
  const saved = loadWindows() ?? [];
  const seen = new Set<string>();
  let opened = 0;
  for (const w of saved) {
    if (w.project) {
      if (seen.has(w.project)) continue;
      seen.add(w.project);
    }
    createWindow(core, w);
    opened++;
  }
  // No saved windows yet (first launch, or from before multi-window): the UI reopens its last project.
  if (opened === 0) createWindow(core);
}

function saveSession() {
  saveWindows([...windows].map(([win, project]) => ({ project, bounds: win.getNormalBounds() })));
}

function reveal(win: BrowserWindow) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function sendCommand(win: BrowserWindow, command: AppCommand) {
  win.webContents.send(IPC.command, command);
}

function registerIpc() {
  ipcMain.handle(IPC.pickFolder, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = { title: "Open a game folder", properties: ["openDirectory" as const] };
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle(IPC.reveal, (_event, target: unknown) => {
    if (typeof target === "string" && path.isAbsolute(target)) shell.showItemInFolder(target);
  });
  // Without a native title bar (Windows, Linux) the menu bar is hidden: the UI's header shows
  // the top-level menus and opens the real application menu under them.
  ipcMain.handle(IPC.menus, () => {
    if (process.platform === "darwin") return [];
    return (Menu.getApplicationMenu()?.items ?? [])
      .filter((item) => item.visible && item.submenu)
      .map((item) => item.label.replace(/&/g, ""));
  });
  ipcMain.handle(IPC.openMenu, (event, index: unknown, x: unknown, y: unknown) => {
    if (typeof index !== "number" || typeof x !== "number" || typeof y !== "number") return;
    const win = BrowserWindow.fromWebContents(event.sender);
    const items = (Menu.getApplicationMenu()?.items ?? []).filter((i) => i.visible && i.submenu);
    const submenu = items[index]?.submenu;
    if (win && submenu) submenu.popup({ window: win, x: Math.round(x), y: Math.round(y) });
  });
  ipcMain.handle(IPC.newWindow, () => {
    if (core) createWindow(core, { project: null });
  });
  // One window per project, like Cursor: opening a project another window shows focuses that one.
  ipcMain.handle(IPC.showProject, (event, root: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || !windows.has(win)) return true;
    if (root !== null && (typeof root !== "string" || !path.isAbsolute(root))) return true;
    const project = root === null ? null : path.resolve(root);
    const other = project && [...windows].find(([w, p]) => w !== win && p === project)?.[0];
    if (other) {
      reveal(other);
      return false;
    }
    if (windows.get(win) !== project) {
      windows.set(win, project);
      saveSession();
    }
    return true;
  });
  // The UI re-colours the window controls when its theme changes (Windows and Linux).
  // A picture of part of the asking window, for comments (doc 33): only its own pixels.
  ipcMain.handle(IPC.capture, async (event, rect: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || !windows.has(win) || typeof rect !== "object" || rect === null) return null;
    const r = rect as Record<string, unknown>;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : NaN);
    const area = { x: n(r.x), y: n(r.y), width: n(r.width), height: n(r.height) };
    if (Object.values(area).some(Number.isNaN) || area.width < 1 || area.height < 1) return null;
    try {
      const image = await event.sender.capturePage(area);
      return image.isEmpty() ? null : image.toDataURL();
    } catch {
      return null;
    }
  });
  ipcMain.handle(IPC.googleSignIn, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || !windows.has(win)) return null;
    return googleSignIn(win);
  });
  ipcMain.handle(IPC.titleBar, (event, color: unknown, symbolColor: unknown) => {
    if (process.platform === "darwin") return;
    if (typeof color !== "string" || typeof symbolColor !== "string") return;
    if (!HEX.test(color) || !HEX.test(symbolColor)) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    win?.setTitleBarOverlay({ color, symbolColor, height: TITLE_BAR.height });
    win?.setBackgroundColor(color);
  });
}

/** The header's height and colours (the UI's 48px header and --chrome / --muted tokens). */
const TITLE_BAR = { color: "#15111a", symbolColor: "#b5abc3", height: 48 };
const HEX = /^#[0-9a-f]{6}$/i;

/**
 * Opens a window. `project` is the folder it starts on (`null`: none); leaving it out lets the UI
 * reopen its last project. Without saved bounds it cascades from the focused window.
 */
function createWindow(core: CoreSidecar, saved?: Partial<SavedWindow>) {
  const project =
    saved?.project === undefined ? undefined : saved.project && path.resolve(saved.project);
  const win = new BrowserWindow({
    ...(saved?.bounds ?? cascade()),
    minWidth: 960,
    minHeight: 600,
    title: "Mosim",
    ...(DEV_ICON && !DEV_ICON.isEmpty() ? { icon: DEV_ICON } : {}),
    // Matches the UI's --chrome token so the window never flashes another colour.
    backgroundColor: TITLE_BAR.color,
    // No native title bar: the UI's own header is the title bar (one row). macOS keeps its traffic
    // lights inset on the left; Windows and Linux draw their controls over the header's right end.
    titleBarStyle: "hidden",
    ...(process.platform === "darwin"
      ? { trafficLightPosition: { x: 16, y: 16 } }
      : { titleBarOverlay: TITLE_BAR }),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The Game view runs the game in a <webview> of its own, so Mosim's mute is the browser's
      // own (`setAudioMuted`). Locked down in `will-attach-webview` below.
      webviewTag: true,
      additionalArguments: [
        `${CORE_URL_ARG}${core.url}`,
        `${CORE_TOKEN_ARG}${core.token}`,
        ...(project === undefined ? [] : [`${PROJECT_ARG}${project ?? ""}`]),
      ],
    },
  });

  windows.set(win, project ?? null);
  // Closing the last window (not quitting) keeps it as what the next launch reopens.
  win.on("close", () => {
    if (!quitting && windows.size === 1) saveSession();
  });
  win.on("closed", () => {
    windows.delete(win);
    if (!quitting && windows.size > 0) saveSession();
  });
  win.once("ready-to-show", () => win.show());
  // The header drops the traffic lights' inset in full screen (macOS hides them there).
  const sendFullScreen = () => win.webContents.send(IPC.fullScreen, win.isFullScreen());
  win.on("enter-full-screen", sendFullScreen);
  win.on("leave-full-screen", sendFullScreen);
  win.webContents.on("did-finish-load", sendFullScreen);

  const allowedOrigin = app.isPackaged ? APP_ORIGIN : new URL(DEV_SERVER_URL).origin;

  // Open external links in the system browser; never let the window navigate away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== allowedOrigin) event.preventDefault();
  });

  // A game's <webview>: only the game's own dev server, with no preload and no Node.
  win.webContents.on("will-attach-webview", (event, prefs, params) => {
    if (!isGameUrl(params.src)) {
      event.preventDefault();
      return;
    }
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webSecurity = true;
  });
  win.webContents.on("did-attach-webview", (_event, guest) => {
    // A hidden game (its tab isn't showing) is throttled by the browser, never kept at full speed.
    guest.setBackgroundThrottling(true);
    guest.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    guest.on("will-navigate", (event, url) => {
      if (!isGameUrl(url)) event.preventDefault();
    });
  });

  if (app.isPackaged) {
    void win.loadURL(`${APP_ORIGIN}/index.html`);
  } else {
    void win.loadURL(DEV_SERVER_URL);
  }
}

/** A page of a game's local dev server (the only thing a <webview> may show). */
function isGameUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

/** The default window size, offset down-right from the focused window so a new one doesn't hide it. */
function cascade(): Partial<Rectangle> {
  const from = BrowserWindow.getFocusedWindow()?.getNormalBounds();
  if (!from) return { width: 1440, height: 900 };
  return { x: from.x + 28, y: from.y + 28, width: from.width, height: from.height };
}

/** Serves the built web UI from `root` on app://mosim/, with an SPA fallback and a CSP. */
function registerAppProtocol(root: string) {
  protocol.handle(APP_SCHEME, async (request) => {
    const { pathname } = new URL(request.url);
    const filePath = path.resolve(root, `.${decodeURIComponent(pathname)}`);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      return new Response("Forbidden", { status: 403 });
    }
    const target = path.extname(filePath) ? filePath : path.join(root, "index.html");
    const response = await net.fetch(pathToFileURL(target).toString());
    const headers = new Headers(response.headers);
    headers.set("Content-Security-Policy", CSP);
    return new Response(response.body, { status: response.status, headers });
  });
}
