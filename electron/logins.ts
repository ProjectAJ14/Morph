import { ChildProcess, execFile } from "child_process";
import { BrowserWindow, clipboard, ipcMain, safeStorage, shell, systemPreferences, WebContents } from "electron";
import { listLogins, getLoginSecret, insertLogin, updateLogin, deleteLogin } from "./database";
import { readConfig } from "./config";
import { IDLE, Seq, SeqEvent, step } from "./paste-sequence";
import { setTrayArmed } from "./tray";

/**
 * Saved logins and the copy-once-paste-twice sequence.
 * Passwords never leave this process: the renderer gets {id, label, username} and
 * state pushes, never a password (same rule as API keys in config:get).
 */

// ponytail: calibration knob. Target apps read the clipboard a beat after the key hook
// sees the keydown, so swapping instantly would paste the wrong half. 300ms covers slow
// Electron/web targets; raise it if a username lands where a password should.
const SWAP_DELAY_MS = 300;

const IS_MAC = process.platform === "darwin";
// ponytail: V is matched by physical keycode (uiohook's layout-independent code), so Dvorak
// users' ⌘V is the key labelled "." there. Fine until someone remaps paste.
const ACCESSIBILITY_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

export type LoginMode = "auto" | "manual";
export interface LoginState {
  loginId: number | null;
  label: string;
  username: string;
  stage: Seq["stage"];
  expiresAt: number;
  /** Total seconds of this arming, for the timer bar. */
  durationSec: number;
  mode: LoginMode;
}

let seq: Seq = IDLE;
let armed: { label: string; username: string; password: string; expiresAt: number; durationSec: number; mode: LoginMode } | null = null;
/** What we last put on the clipboard, so we only clear our own text. */
let ours = "";
let timeout: NodeJS.Timeout | null = null;
let pasteTimer: NodeJS.Timeout | null = null;
let hook: typeof import("uiohook-napi").uIOhook | null = null;
let hookRunning = false;
/** V is down since the last counted paste; cleared on keyup. */
let vHeld = false;

const trusted = () => !IS_MAC || systemPreferences.isTrustedAccessibilityClient(false);

function currentState(): LoginState {
  return {
    loginId: seq.loginId,
    label: armed?.label ?? "",
    username: armed?.username ?? "",
    stage: seq.stage,
    expiresAt: armed?.expiresAt ?? 0,
    durationSec: armed?.durationSec ?? 0,
    mode: armed?.mode ?? (trusted() ? "auto" : "manual"),
  };
}

function push(): void {
  const state = currentState();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("logins:state", state);
  }
  setTrayArmed(seq.stage !== "idle");
}

function copy(text: string): void {
  ours = text;
  clipboard.writeText(text);
}

// Electron can't put two flavours on the clipboard in one write, so the password goes through
// AppKit: plain text plus org.nspasteboard.ConcealedType, the marker clipboard-history apps
// (Maccy, Raycast, Alfred, Paste) honour by not recording the entry. The secret travels on
// stdin, never argv, so it never shows up in a process listing.
const CONCEALED_WRITE = `ObjC.import('AppKit');
const d = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
const pb = $.NSPasteboard.generalPasteboard;
pb.clearContents;
pb.setStringForType($.NSString.alloc.initWithDataEncoding(d, $.NSUTF8StringEncoding), $.NSPasteboardTypeString);
pb.setStringForType($(''), 'org.nspasteboard.ConcealedType');`;

/** The in-flight concealed write; killed by clearIfOurs so it can't land after a clear. */
let pendingWrite: ChildProcess | null = null;

function copySecret(text: string): void {
  if (!IS_MAC) return copy(text);
  ours = text;
  const child = execFile("osascript", ["-l", "JavaScript", "-e", CONCEALED_WRITE], (err) => {
    if (pendingWrite === child) pendingWrite = null;
    if (ours !== text) {
      // Cancelled, timed out or quit while the write was in flight: don't leave the secret behind.
      if (clipboard.readText() === text) clipboard.clear();
      return;
    }
    if (!err) return;
    console.warn("[Morph] Concealed clipboard write failed, writing plain text:", err.message);
    clipboard.writeText(text);
  });
  pendingWrite = child;
  child.stdin?.end(text);
}

/** True while `text` is the armed login's password: format:run must not send it to a provider or history. */
export function isArmedSecret(text: string): boolean {
  return !!armed && text === armed.password;
}

/** Empty the clipboard, but never something the user copied since. */
function clearIfOurs(): void {
  pendingWrite?.kill();
  pendingWrite = null;
  if (ours && clipboard.readText() === ours) clipboard.clear();
  ours = "";
}

function stopHook(): void {
  if (hook && hookRunning) {
    try { hook.stop(); } catch (err) { console.warn("[Morph] uiohook stop failed:", err); }
  }
  hookRunning = false;
  vHeld = false; // a keyup missed while stopped must not block the next arming
}

function startHook(): boolean {
  if (hookRunning) return true;
  try {
    if (!hook) {
      // Lazy: a missing native binary must not take the whole app down at launch.
      hook = require("uiohook-napi").uIOhook as typeof hook;
      const { UiohookKey } = require("uiohook-napi") as typeof import("uiohook-napi");
      hook!.on("keyup", (e) => { if (e.keycode === UiohookKey.V) vHeld = false; });
      hook!.on("keydown", (e) => {
        if (e.keycode !== UiohookKey.V || !(IS_MAC ? e.metaKey : e.ctrlKey)) return;
        // One press = one swap: a held ⌘V auto-repeats keydown, and those repeats must not
        // count as the second paste once the swap timer has fired.
        if (vHeld || pasteTimer) return;
        vHeld = true;
        pasteTimer = setTimeout(() => {
          pasteTimer = null;
          dispatch({ type: "paste" });
        }, SWAP_DELAY_MS);
      });
    }
    hook!.start(); // passive: it never swallows the key
    hookRunning = true;
    return true;
  } catch (err) {
    console.warn("[Morph] Paste detection unavailable, using manual mode:", err);
    return false;
  }
}

function dispatch(ev: SeqEvent): void {
  const { state, effect } = step(seq, ev);
  seq = state;
  if (effect === "copy-username" && armed) copy(armed.username);
  else if (effect === "copy-password" && armed) copySecret(armed.password);
  else if (effect === "clear") clearIfOurs();

  if (seq.stage === "idle") {
    if (timeout) clearTimeout(timeout);
    if (pasteTimer) clearTimeout(pasteTimer);
    timeout = pasteTimer = null;
    stopHook();
    armed = null;
  }
  push();
}

function arm(id: number): void {
  if (seq.stage === "username" && seq.loginId === id && armed?.mode === "manual") {
    dispatch({ type: "rearm-same-login", loginId: id });
    return;
  }
  const row = getLoginSecret(id);
  if (!row) throw new Error("That login no longer exists.");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Secure storage is unavailable on this system, so logins can't be used.");
  const password = safeStorage.decryptString(row.password_enc);

  if (seq.stage !== "idle") dispatch({ type: "cancel" }); // clean up the previous login first
  const configured = readConfig().loginClearSeconds;
  const durationSec = typeof configured === "number" && configured > 0 ? configured : 60;
  const mode: LoginMode = trusted() && startHook() ? "auto" : "manual";
  armed = { label: row.label, username: row.username, password, expiresAt: Date.now() + durationSec * 1000, durationSec, mode };
  timeout = setTimeout(() => dispatch({ type: "timeout" }), durationSec * 1000);
  dispatch({ type: "arm", loginId: id });
}

/** Quit path: don't leave a secret on the clipboard. */
export function disarm(): void {
  if (seq.stage !== "idle") dispatch({ type: "cancel" });
}

/** Shared by every IPC below: only Morph's own windows may touch logins. */
export function registerLoginIpc(isOwn: (wc: WebContents) => boolean): void {
  const guard = <A extends unknown[], R>(fn: (...a: A) => R) => (e: Electron.IpcMainInvokeEvent, ...a: A): R => {
    if (!isOwn(e.sender)) throw new Error("Not allowed");
    return fn(...a);
  };

  ipcMain.handle("logins:list", guard(() => listLogins()));

  ipcMain.handle("logins:save", guard((input: { id?: number; label: string; username: string; password: string }) => {
    const label = String(input.label ?? "").trim();
    const username = String(input.username ?? "").trim();
    const password = String(input.password ?? "");
    if (!label || !username) throw new Error("Name and username are required.");
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("Secure storage is unavailable on this system, so Morph won't save passwords.");
    }
    if (input.id == null) {
      if (!password) throw new Error("Password is required.");
      insertLogin(label, username, safeStorage.encryptString(password));
    } else {
      // An empty password means "keep the existing one": the renderer never has it.
      updateLogin(input.id, label, username, password ? safeStorage.encryptString(password) : null);
      if (seq.loginId === input.id) dispatch({ type: "cancel" }); // armed copy is stale now
    }
  }));

  ipcMain.handle("logins:remove", guard((id: number) => {
    if (seq.loginId === id) dispatch({ type: "cancel" });
    deleteLogin(id);
  }));

  ipcMain.handle("logins:arm", guard((id: number) => arm(id)));
  ipcMain.handle("logins:cancel", guard(() => disarm()));
  ipcMain.handle("logins:state", guard(() => currentState()));
  ipcMain.handle("logins:accessibility", guard(() => ({ trusted: trusted(), platform: process.platform })));
  ipcMain.handle("logins:open-accessibility", guard(() => {
    if (IS_MAC) void shell.openExternal(ACCESSIBILITY_URL);
  }));
}
