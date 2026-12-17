import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("morph", {
  isElectron: true,

  // Clipboard in -> formatted -> clipboard out
  format: (target: string): Promise<string> => ipcRenderer.invoke("format:run", target),
  hideWindow: (): Promise<void> => ipcRenderer.invoke("window:hide"),
  /** Opens a GitHub issue prefilled from the last failed run. */
  reportIssue: (): Promise<void> => ipcRenderer.invoke("report:open"),
  /** The native frame can't read CSS — the renderer hands it the resolved --bg. */
  setWindowBackground: (color: string): Promise<void> =>
    ipcRenderer.invoke("window:set-background", color),

  // Updates: the rail tile lights once a download is ready and installs on click
  updates: {
    readyVersion: (): Promise<string | null> => ipcRenderer.invoke("updates:ready-version"),
    install: (): Promise<void> => ipcRenderer.invoke("updates:install"),
    onReady: (cb: (version: string | null) => void) => {
      const listener = (_e: unknown, version: string | null) => cb(version);
      ipcRenderer.on("updates:ready", listener);
      return () => { ipcRenderer.removeListener("updates:ready", listener); };
    },
  },

  // Logins: passwords go in (save) and never come back out
  logins: {
    list: (): Promise<unknown[]> => ipcRenderer.invoke("logins:list"),
    save: (login: { id?: number; label: string; username: string; password: string }): Promise<void> =>
      ipcRenderer.invoke("logins:save", login),
    remove: (id: number): Promise<void> => ipcRenderer.invoke("logins:remove", id),
    arm: (id: number): Promise<void> => ipcRenderer.invoke("logins:arm", id),
    cancel: (): Promise<void> => ipcRenderer.invoke("logins:cancel"),
    state: (): Promise<unknown> => ipcRenderer.invoke("logins:state"),
    onState: (cb: (state: unknown) => void) => {
      const listener = (_e: unknown, state: unknown) => cb(state);
      ipcRenderer.on("logins:state", listener);
      return () => { ipcRenderer.removeListener("logins:state", listener); };
    },
    accessibility: (): Promise<{ trusted: boolean; platform: string }> => ipcRenderer.invoke("logins:accessibility"),
    openAccessibilitySettings: (): Promise<void> => ipcRenderer.invoke("logins:open-accessibility"),
    /** Main window: "Manage logins" in the tray popover jumps to a Settings tab. */
    onOpenSettings: (cb: (tab: string) => void) => {
      const listener = (_e: unknown, tab: string) => cb(tab);
      ipcRenderer.on("settings:open", listener);
      return () => { ipcRenderer.removeListener("settings:open", listener); };
    },
  },

  // Menu-bar popover
  tray: {
    close: (): Promise<void> => ipcRenderer.invoke("tray:close"),
    openMain: (): Promise<void> => ipcRenderer.invoke("tray:open-main"),
    manage: (): Promise<void> => ipcRenderer.invoke("tray:manage"),
  },

  // Clipboard
  writeClipboardFormatted: (markdown: string, target: string): Promise<void> =>
    ipcRenderer.invoke("clipboard:write-formatted", markdown, target),

  // History
  getHistory: (limit?: number, offset?: number): Promise<unknown[]> =>
    ipcRenderer.invoke("db:get-history", limit, offset),
  deleteHistoryItem: (id: number): Promise<void> =>
    ipcRenderer.invoke("db:delete-history", id),
  clearHistory: (): Promise<void> => ipcRenderer.invoke("db:clear-history"),

  // Config
  getConfig: (): Promise<unknown> => ipcRenderer.invoke("config:get"),
  setConfig: (config: Record<string, unknown>): Promise<void> =>
    ipcRenderer.invoke("config:set", config),
});
