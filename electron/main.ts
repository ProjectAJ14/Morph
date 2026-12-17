import {
  app,
  BrowserWindow,
  clipboard,
  globalShortcut,
  ipcMain,
  Menu,
  screen,
  shell,
} from "electron";
import * as path from "path";
import * as os from "os";
import { readConfig, writeConfig, saveWindowBounds, DEFAULT_PROMPTS, MorphConfig, Target } from "./config";
import { getDb, insertRewrite, getHistory, deleteRewrite, clearHistory, closeDb } from "./database";
import { complete, PROVIDER_MODELS, PROVIDER_LABELS } from "./providers";
import { writeFormatted } from "./clipboard-format";
import { errorChain, issueUrl, Failure } from "./report";
import { registerLoginIpc, disarm, isArmedSecret } from "./logins";
import { createTray, hidePopover, getPopover } from "./tray";
import { startUpdates, checkForUpdates, getReadyVersion, installUpdate } from "./updates";

process.on("uncaughtException", (err) => console.error("[Morph] Uncaught exception:", err));
process.on("unhandledRejection", (reason) => console.error("[Morph] Unhandled rejection:", reason));

const APP_NAME = "Morph";
app.setName(APP_NAME);
app.setAboutPanelOptions({
  applicationName: APP_NAME,
  applicationVersion: require("../package.json").version,
  copyright: "Copy. Click. Paste.",
  iconPath: path.join(__dirname, "..", "resources", "icon.png"),
});

const isDev = !app.isPackaged;
let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
/** Context of the most recent failed format run, for the report button. */
let lastFailure: Failure | null = null;

// Enforce single instance
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  console.log("[Morph] Another instance is already running, quitting");
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

/** The Morph window shortcut currently held, so changing it never unregisters the tray's. */
let morphShortcut: string | null = null;

function registerGlobalShortcut(shortcut: string): boolean {
  if (morphShortcut) globalShortcut.unregister(morphShortcut);
  morphShortcut = null;
  try {
    const ok = globalShortcut.register(shortcut, () => {
      if (!mainWindow) return;
      if (mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide();
      } else {
        mainWindow.show();
        mainWindow.focus();
      }
    });
    if (ok) morphShortcut = shortcut;
    return ok;
  } catch (err) {
    console.error("[Morph] Failed to register global shortcut:", err);
    return false;
  }
}

async function createWindow(): Promise<void> {
  const config = readConfig();

  // Validate saved window bounds against connected displays
  if (config.window.x !== undefined && config.window.y !== undefined) {
    const isOnScreen = screen.getAllDisplays().some((display) => {
      const { x, y, width, height } = display.bounds;
      return (
        config.window.x! >= x - 100 &&
        config.window.x! < x + width &&
        config.window.y! >= y - 100 &&
        config.window.y! < y + height
      );
    });
    if (!isOnScreen) {
      delete config.window.x;
      delete config.window.y;
    }
  }

  const iconPath = isDev
    ? path.join(__dirname, "..", "resources", "icon.png")
    : path.join(process.resourcesPath, "icon.png");

  mainWindow = new BrowserWindow({
    width: config.window.width,
    height: config.window.height,
    x: config.window.x,
    y: config.window.y,
    minWidth: 500,
    minHeight: 400,
    icon: iconPath,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 16 },
    // The ink ground's --bg (src/styles/tokens.css). Only the first paint
    // uses it; the renderer pushes the live value via window:set-background.
    backgroundColor: "#17171a",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Application menu
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: APP_NAME,
      submenu: [
        { role: "about", label: `About ${APP_NAME}` },
        { label: "Check for Updates…", click: () => { void checkForUpdates(true); } },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide", label: `Hide ${APP_NAME}` },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { label: `Quit ${APP_NAME}`, accelerator: "CmdOrCtrl+Q", role: "quit" },
      ],
    },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));

  // Show window when ready
  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  // Open external links in browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  // Save window bounds on close — macOS: closing hides, Cmd+Q quits
  mainWindow.on("close", (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow?.hide();
      return;
    }
    if (mainWindow) {
      try {
        saveWindowBounds(mainWindow.getBounds());
      } catch (err) {
        console.error("[Morph] Failed to save window bounds:", err);
      }
    }
  });

  mainWindow.on("hide", () => {
    if (mainWindow) {
      try {
        saveWindowBounds(mainWindow.getBounds());
      } catch (err) {
        console.error("[Morph] Failed to save window bounds:", err);
      }
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // Load the app
  if (isDev) {
    await mainWindow.loadURL("http://localhost:5173");
  } else {
    await mainWindow.loadFile(path.join(__dirname, "..", "dist-renderer", "index.html"));
  }
}

// Deep links the desktop clients register — opening one launches or focuses the app.
// Generic has no app to bring up.
const TARGET_URLS: Partial<Record<Target, string>> = {
  slack: "slack://open",
  teams: "msteams://",
};

/** Bring the target chat app to the front so the formatted text can go straight in. */
function activateTarget(target: Target): void {
  const url = TARGET_URLS[target];
  if (!url) return;
  shell.openExternal(url).catch((err) =>
    console.warn(`[Morph] Could not open ${target}:`, err)
  );
}

function maskKey(key: string): string {
  return key ? "\u2022\u2022\u2022\u2022" + key.slice(-4) : "";
}

function showMain(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/** Only Morph's own two windows (main + tray popover) may use the logins and tray IPC. */
const isOwnWindow = (wc: Electron.WebContents) =>
  wc === mainWindow?.webContents || wc === getPopover()?.webContents;

function setupIpcHandlers(): void {
  registerLoginIpc(isOwnWindow);
  ipcMain.handle("tray:close", (e) => { if (isOwnWindow(e.sender)) hidePopover(true); });
  ipcMain.handle("tray:open-main", (e) => {
    if (!isOwnWindow(e.sender)) return;
    hidePopover();
    showMain();
  });
  // "Manage logins": show the main window and have it open Settings on the Logins tab.
  ipcMain.handle("tray:manage", (e) => {
    if (!isOwnWindow(e.sender)) return;
    hidePopover();
    showMain();
    mainWindow?.webContents.send("settings:open", "logins");
  });

  // Clipboard in -> formatted for the target -> clipboard out
  ipcMain.handle("format:run", async (_event, target: Target) => {
    const config = readConfig();
    const input = clipboard.readText();
    try {
      // Inside the try so every exit from this handler lands in `lastFailure`:
      // the Report button must describe the error it is sitting next to. An
      // empty clipboard is usually user error, but a clipboard Morph *cannot
      // read* looks identical from here, and that one is a bug.
      if (!input.trim()) {
        throw new Error("Clipboard is empty. Copy the message you want to format first.");
      }
      // A login's password is on the clipboard mid-sequence: never send it to a provider or history.
      if (isArmedSecret(input)) {
        throw new Error("The clipboard holds a saved login's password. Paste it or cancel the login first.");
      }
      const systemPrompt = config.prompts[target];
      const output = await complete(config, systemPrompt, input);
      writeFormatted(output, target, config.blockSpacing[target]);
      insertRewrite(input, output, systemPrompt, config.providers[config.activeProvider].model, target);
      activateTarget(target);
      return output;
    } catch (err) {
      // Caught here because this is the only place the cause chain still exists:
      // IPC flattens an Error to its message on the way to the renderer.
      console.error("[Morph] Format failed:", err);
      lastFailure = {
        detail: errorChain(err),
        target,
        provider: PROVIDER_LABELS[config.activeProvider],
        model: config.providers[config.activeProvider].model,
        inputLength: input.length,
        version: require("../package.json").version,
        platform: `${process.platform} ${os.release()} ${process.arch}`,
        electron: process.versions.electron,
      };
      throw err;
    }
  });

  // Report the run that just failed. Nothing to report until one does.
  ipcMain.handle("report:open", () => {
    if (lastFailure) shell.openExternal(issueUrl(lastFailure));
  });

  // Hide the window once the renderer has shown its confirmation
  ipcMain.handle("window:hide", () => mainWindow?.hide());
  // Rail "update ready" tile: ask on mount (the push may predate it), install on click.
  ipcMain.handle("updates:ready-version", () => getReadyVersion());
  // Installing quits the app, so only our own window may ask for it.
  ipcMain.handle("updates:install", (e) => { if (e.sender === mainWindow?.webContents) installUpdate(); });
  // Keeps the native frame (corners, resize repaint) on the active ground.
  ipcMain.handle("window:set-background", (_e, color: string) => {
    if (/^#[0-9a-fA-F]{3,8}$/.test(color) && isOwnWindow(_e.sender)) {
      BrowserWindow.fromWebContents(_e.sender)?.setBackgroundColor(color);
    }
  });

  // Re-copy a past result, formatted for its original target
  ipcMain.handle("clipboard:write-formatted", (_event, markdown: string, target: Target) =>
    writeFormatted(markdown, target, readConfig().blockSpacing[target])
  );

  // Database
  ipcMain.handle("db:get-history", (_event, limit?: number, offset?: number) =>
    getHistory(limit ?? 50, offset ?? 0)
  );
  ipcMain.handle("db:delete-history", (_event, id: number) => deleteRewrite(id));
  ipcMain.handle("db:clear-history", () => clearHistory());

  // Config — API keys are masked on the way out, never sent to the renderer in full
  ipcMain.handle("config:get", () => {
    const config = readConfig();
    return {
      ...config,
      providers: Object.fromEntries(
        Object.entries(config.providers).map(([id, p]) => [
          id,
          {
            model: p.model,
            apiKey: maskKey(p.apiKey),
            apiKeySet: !!p.apiKey,
            // Not secrets, so they go out in full.
            endpoint: p.endpoint ?? "",
            apiVersion: p.apiVersion ?? "",
          },
        ])
      ),
      defaultPrompts: DEFAULT_PROMPTS,
      providerModels: PROVIDER_MODELS,
      providerLabels: PROVIDER_LABELS,
    };
  });

  ipcMain.handle("config:set", (_event, partial: Partial<MorphConfig>) => {
    const config = readConfig();

    // Nested maps need merging, not replacing — the renderer sends only what changed.
    const providers = { ...config.providers };
    for (const [id, incoming] of Object.entries(partial.providers ?? {})) {
      const current = providers[id as keyof typeof providers];
      providers[id as keyof typeof providers] = {
        model: incoming.model ?? current.model,
        // An empty apiKey means "leave it alone" — the renderer only ever sees a mask.
        apiKey: incoming.apiKey ? incoming.apiKey : current.apiKey,
        endpoint: incoming.endpoint ?? current.endpoint,
        apiVersion: incoming.apiVersion ?? current.apiVersion,
      };
    }

    const updated: MorphConfig = {
      ...config,
      ...partial,
      providers,
      prompts: { ...config.prompts, ...partial.prompts },
      blockSpacing: { ...config.blockSpacing, ...partial.blockSpacing },
    };

    if (partial.globalShortcut && partial.globalShortcut !== config.globalShortcut) {
      if (!registerGlobalShortcut(partial.globalShortcut)) {
        registerGlobalShortcut(config.globalShortcut);
        throw new Error(`Failed to register shortcut: ${partial.globalShortcut}`);
      }
    }

    writeConfig(updated);
  });
}

async function startApp(): Promise<void> {
  console.log(`[Morph] v${require("../package.json").version} starting`);

  // Initialize database
  getDb();

  // Setup IPC handlers
  setupIpcHandlers();

  // Create window
  await createWindow();
  startUpdates({
    onReady: (version) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("updates:ready", version); },
    onBeforeRestart: () => { isQuitting = true; },
    onRestartAborted: () => { isQuitting = false; },
  });

  createTray();

  // Register global shortcut
  const config = readConfig();
  const registered = registerGlobalShortcut(config.globalShortcut);
  if (!registered) {
    console.warn(`[Morph] Failed to register shortcut: ${config.globalShortcut}`);
  }
}

// macOS lifecycle
app.on("before-quit", () => {
  isQuitting = true;
});

app.on("will-quit", () => {
  disarm(); // never leave a password on the clipboard
  globalShortcut.unregisterAll();
  closeDb();
});

app.on("window-all-closed", () => {
  // macOS: keep app alive when window closed
});

app.on("activate", () => {
  if (mainWindow) {
    mainWindow.show();
  }
});

app.whenReady().then(startApp).catch((err) => {
  console.error("[Morph] Failed to start app:", err);
  app.quit();
});
