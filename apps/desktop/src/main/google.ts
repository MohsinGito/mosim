import { BrowserWindow } from "electron";
import type { GoogleSignIn } from "../shared/bridge";

const EMBEDDED_SETUP = "https://accounts.google.com/EmbeddedSetup";
/** The signed-in account's email on EmbeddedSetup's consent page. */
const EMAIL_SCRIPT =
  "document.querySelector('[data-profile-identifier][data-email]')?.getAttribute('data-email') || ''";

/**
 * "Sign in with Google" for Fetch (doc 21): Google's own sign-in page in a window of its own, on a
 * fresh in-memory session (nothing the user is signed in to elsewhere, nothing kept). Once the user
 * agrees, EmbeddedSetup sets a one-time `oauth_token` cookie; this reads it and the email, closes
 * the window and resolves. The core exchanges the token for the account's AAS token. `null` when
 * the window is closed first.
 */
export function googleSignIn(parent: BrowserWindow | null): Promise<GoogleSignIn | null> {
  const win = new BrowserWindow({
    ...(parent ? { parent } : {}),
    width: 480,
    height: 720,
    title: "Sign in with Google",
    autoHideMenuBar: true,
    webPreferences: {
      partition: `google-sign-in-${Date.now()}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  return new Promise((resolve) => {
    let done = false;
    const finish = (result: GoogleSignIn | null) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      if (!win.isDestroyed()) win.close();
      void win.webContents.session.clearStorageData().catch(() => undefined);
      resolve(result);
    };
    const timer = setInterval(() => {
      if (win.isDestroyed()) {
        finish(null);
        return;
      }
      void (async () => {
        const cookies = await win.webContents.session.cookies.get({ name: "oauth_token" });
        const token = cookies.find((c) => c.value.startsWith("oauth2_4/"))?.value;
        if (!token || done) return;
        const email = await win.webContents.executeJavaScript(EMAIL_SCRIPT, true).catch(() => "");
        finish({ email: typeof email === "string" ? email : "", oauthToken: token });
      })().catch(() => undefined);
    }, 1000);
    win.on("closed", () => finish(null));
    void win.loadURL(EMBEDDED_SETUP);
  });
}
