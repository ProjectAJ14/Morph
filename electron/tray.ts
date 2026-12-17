import { app, BrowserWindow, globalShortcut, nativeImage, screen, Tray } from "electron";
import * as path from "path";

const WIDTH = 340;
const HEIGHT = 440;
const SHORTCUT = "CommandOrControl+Shift+L";
const IS_MAC = process.platform === "darwin";

let tray: Tray | null = null;
let popover: BrowserWindow | null = null;
/** Clicking the tray while the popover is open blurs it first; without this the same click reopens it. */
let lastBlurHide = 0;

const isDev = !app.isPackaged;

function iconPath(): string {
  return isDev
    ? path.join(__dirname, "..", "resources", "trayTemplate.png")
    : path.join(process.resourcesPath, "trayTemplate.png");
}

function position(): void {
  if (!popover) return;
  const b = tray?.getBounds();
  // Linux trays often report 0x0 bounds; fall back to the cursor.
  const anchor = b && (b.width || b.height) ? b : { ...screen.getCursorScreenPoint(), width: 0, height: 0 };
  const area = screen.getDisplayNearestPoint({ x: anchor.x, y: anchor.y }).workArea;
  const x = Math.round(anchor.x + anchor.width / 2 - WIDTH / 2);
  // Menu bar on top (macOS): drop below it. Taskbar at the bottom (Windows): sit above it.
  const below = anchor.y < area.y + area.height / 2;
  const y = below ? anchor.y + anchor.height + 4 : anchor.y - HEIGHT - 4;
  popover.setPosition(
    Math.min(Math.max(x, area.x), area.x + area.width - WIDTH),
    Math.min(Math.max(y, area.y), area.y + area.height - HEIGHT),
  );
}

function createPopover(): BrowserWindow {
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    // First paint only; the renderer pushes the live --bg via window:set-background.
    backgroundColor: "#17171a",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.on("blur", () => {
    if (win.isVisible()) {
      lastBlurHide = Date.now();
      win.hide();
    }
  });
  win.on("closed", () => { popover = null; });
  if (isDev) void win.loadURL("http://localhost:5173/#tray");
  else void win.loadFile(path.join(__dirname, "..", "dist-renderer", "index.html"), { hash: "tray" });
  return win;
}

export function togglePopover(): void {
  if (popover?.isVisible()) return hidePopover();
  if (Date.now() - lastBlurHide < 250) return;
  popover ??= createPopover();
  position();
  popover.show();
  popover.focus();
}

/** `restoreFocus`: after picking a login the next ⌘V must land in the app the user came from, not in Morph (or its main window, if open). */
export function hidePopover(restoreFocus = false): void {
  popover?.hide();
  if (restoreFocus && IS_MAC) app.hide(); // hands focus back to the previously active app
}

export function getPopover(): BrowserWindow | null {
  return popover;
}

/** The verdigris dot of the mockup. */
// ponytail: macOS only (menu-bar title text); Windows/Linux get no armed indicator.
export function setTrayArmed(on: boolean): void {
  if (IS_MAC) tray?.setTitle(on ? "•" : "");
}

export function createTray(): void {
  const img = nativeImage.createFromPath(iconPath());
  img.setTemplateImage(true);
  // ponytail: the glyph is black for macOS template rendering; on a dark Windows/Linux tray it is hard to see.
  tray = new Tray(img);
  tray.setToolTip("Morph logins");
  tray.on("click", togglePopover);
  if (!globalShortcut.register(SHORTCUT, togglePopover)) {
    console.warn(`[Morph] Failed to register shortcut: ${SHORTCUT}`);
  }
}
