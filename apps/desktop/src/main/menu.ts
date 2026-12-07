import { app, Menu, type MenuItemConstructorOptions } from "electron";

export interface MenuActions {
  newWindow(): void;
  openProject(): void;
}

/**
 * The application menu. On Windows and Linux the UI's header shows it (no native menu bar), and
 * the renderer handles the shortcuts itself, so accelerators there are labels only.
 */
export function setAppMenu(actions: MenuActions) {
  const mac = process.platform === "darwin";
  const file: MenuItemConstructorOptions[] = [
    {
      label: "New Window",
      accelerator: "CmdOrCtrl+Shift+N",
      registerAccelerator: mac,
      click: () => actions.newWindow(),
    },
    {
      label: "Open Game Folder…",
      // The renderer owns ⌘O (it can be rebound in Settings · Shortcuts).
      accelerator: "CmdOrCtrl+O",
      registerAccelerator: false,
      click: () => actions.openProject(),
    },
    { type: "separator" },
    { role: "close", label: "Close Window" },
    ...(mac ? [] : [{ role: "quit" } as const]),
  ];
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{ role: "appMenu" } as const] : []),
    { label: "&File", submenu: file },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));

  app.dock?.setMenu(
    Menu.buildFromTemplate([{ label: "New Window", click: () => actions.newWindow() }]),
  );
}
