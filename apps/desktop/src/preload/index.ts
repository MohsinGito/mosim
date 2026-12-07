import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { AppCommand, GoogleSignIn, MosimBridge } from "../shared/bridge";

// Sandboxed preloads can only require "electron", so these mirror the constants in
// ../shared/bridge.ts instead of importing them.
const CORE_URL_ARG = "--mosim-core-url=";
const CORE_TOKEN_ARG = "--mosim-core-token=";
const PROJECT_ARG = "--mosim-project=";
const IPC = {
  pickFolder: "mosim:pick-folder",
  reveal: "mosim:reveal",
  titleBar: "mosim:title-bar",
  menus: "mosim:menus",
  openMenu: "mosim:open-menu",
  newWindow: "mosim:new-window",
  showProject: "mosim:show-project",
  command: "mosim:command",
  fullScreen: "mosim:full-screen",
  googleSignIn: "mosim:google-sign-in",
  capture: "mosim:capture",
} as const;

function optionalArg(prefix: string): string | undefined {
  // Chromium passes an empty value as the bare switch (`--name=` arrives as `--name`).
  const bare = prefix.slice(0, -1);
  const found = process.argv.find((a) => a.startsWith(prefix) || a === bare);
  return found === undefined ? undefined : found.slice(prefix.length);
}

function arg(prefix: string): string {
  return optionalArg(prefix) ?? "";
}

const bridge: MosimBridge = {
  coreUrl: arg(CORE_URL_ARG),
  coreToken: arg(CORE_TOKEN_ARG),
  platform: process.platform,
  initialProject: optionalArg(PROJECT_ARG),
  pickFolder: () => ipcRenderer.invoke(IPC.pickFolder) as Promise<string | null>,
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  reveal: (path: string) => ipcRenderer.invoke(IPC.reveal, String(path)) as Promise<void>,
  setTitleBar: (color: string, symbolColor: string) =>
    ipcRenderer.invoke(IPC.titleBar, String(color), String(symbolColor)) as Promise<void>,
  menus: () => ipcRenderer.invoke(IPC.menus) as Promise<string[]>,
  openMenu: (index: number, x: number, y: number) =>
    ipcRenderer.invoke(IPC.openMenu, Number(index), Number(x), Number(y)) as Promise<void>,
  newWindow: () => ipcRenderer.invoke(IPC.newWindow) as Promise<void>,
  showProject: (root: string | null) =>
    ipcRenderer.invoke(IPC.showProject, root === null ? null : String(root)) as Promise<boolean>,
  onFullScreen: (listener: (fullScreen: boolean) => void) => {
    const handler = (_event: unknown, fullScreen: boolean) => listener(Boolean(fullScreen));
    ipcRenderer.on(IPC.fullScreen, handler);
    return () => {
      ipcRenderer.removeListener(IPC.fullScreen, handler);
    };
  },
  onCommand: (listener: (command: AppCommand) => void) => {
    const handler = (_event: unknown, command: AppCommand) => listener(command);
    ipcRenderer.on(IPC.command, handler);
    return () => {
      ipcRenderer.removeListener(IPC.command, handler);
    };
  },
  googleSignIn: () => ipcRenderer.invoke(IPC.googleSignIn) as Promise<GoogleSignIn | null>,
  capture: (rect) =>
    ipcRenderer.invoke(IPC.capture, {
      x: Number(rect.x),
      y: Number(rect.y),
      width: Number(rect.width),
      height: Number(rect.height),
    }) as Promise<string | null>,
};

contextBridge.exposeInMainWorld("mosim", bridge);
