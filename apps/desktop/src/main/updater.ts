import { app, BrowserWindow, dialog } from "electron";
import { autoUpdater } from "electron-updater";

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/**
 * Checks the update feed (the `publish` URL in electron-builder.yml, baked into the installed app as
 * `app-update.yml`) on startup and every few hours. Updates download in the background (only the
 * changed blocks) and install on the next quit, or right away if the user picks "Restart now".
 *
 * Only runs in packaged builds. Set `MOSIM_DISABLE_UPDATES=1` to turn it off, or `MOSIM_UPDATE_URL`
 * to use a different feed.
 */
export function startAutoUpdates(): void {
  if (!app.isPackaged || process.env.MOSIM_DISABLE_UPDATES === "1") return;

  // Point an installed build at another feed, e.g. a local folder from `npm run release` served
  // over HTTP, to test updates without touching the real feed.
  const feedUrl = process.env.MOSIM_UPDATE_URL;
  if (feedUrl) autoUpdater.setFeedURL({ provider: "generic", url: feedUrl });

  autoUpdater.logger = console;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  let prompted: string | undefined;
  autoUpdater.on("update-downloaded", ({ version }) => {
    if (prompted === version) return;
    prompted = version;
    void promptRestart(version);
  });
  autoUpdater.on("error", (err) => console.error("[updater]", err.message));

  const check = () => {
    autoUpdater.checkForUpdates().catch((err: unknown) => console.error("[updater]", err));
  };
  check();
  setInterval(check, CHECK_INTERVAL_MS);
}

async function promptRestart(version: string): Promise<void> {
  const options: Electron.MessageBoxOptions = {
    type: "info",
    buttons: ["Restart now", "Later"],
    defaultId: 0,
    cancelId: 1,
    title: "Update ready",
    message: `Mosim ${version} is ready to install.`,
    detail: "Restart now to update, or it will install the next time you quit Mosim.",
  };
  const [win] = BrowserWindow.getAllWindows();
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  if (response === 0) autoUpdater.quitAndInstall();
}
