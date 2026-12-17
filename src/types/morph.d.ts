export type ProviderId = "anthropic" | "groq" | "azure";
export type Target = "slack" | "teams" | "generic";

export interface RewriteRecord {
  id: number;
  input_text: string;
  output_text: string;
  system_prompt: string;
  model: string;
  target: string;
  created_at: string;
}

export interface ProviderView {
  /** Masked, e.g. "••••1a2b". Never the real key. */
  apiKey: string;
  apiKeySet: boolean;
  /** For "azure" this is the deployment name, not a catalog model id. */
  model: string;
  /** Azure only. Not a secret, so it arrives unmasked. */
  endpoint: string;
  apiVersion: string;
}

export interface MorphConfig {
  version: number;
  activeProvider: ProviderId;
  providers: Record<ProviderId, ProviderView>;
  providerModels: Record<ProviderId, { id: string; label: string }[]>;
  providerLabels: Record<ProviderId, string>;
  prompts: Record<Target, string>;
  defaultPrompts: Record<Target, string>;
  blockSpacing: Record<Target, number>;
  globalShortcut: string;
  loginClearSeconds: number;
  window: { width: number; height: number; x?: number; y?: number };
}

/** Never carries a password: those stay in the main process. */
export interface LoginView {
  id: number;
  label: string;
  username: string;
}

export interface LoginState {
  loginId: number | null;
  label: string;
  username: string;
  stage: "idle" | "username" | "password";
  expiresAt: number;
  durationSec: number;
  /** auto: Morph sees the pastes. manual: no Accessibility, so the user clicks the login again for the password. */
  mode: "auto" | "manual";
}

export interface MorphBridge {
  isElectron: true;
  format: (target: Target) => Promise<string>;
  hideWindow: () => Promise<void>;
  reportIssue: () => Promise<void>;
  setWindowBackground: (color: string) => Promise<void>;
  updates: {
    readyVersion: () => Promise<string | null>;
    install: () => Promise<void>;
    onReady: (cb: (version: string | null) => void) => () => void;
  };
  logins: {
    list: () => Promise<LoginView[]>;
    /** An empty password on an existing login keeps the stored one. */
    save: (login: { id?: number; label: string; username: string; password: string }) => Promise<void>;
    remove: (id: number) => Promise<void>;
    arm: (id: number) => Promise<void>;
    cancel: () => Promise<void>;
    state: () => Promise<LoginState>;
    onState: (cb: (state: LoginState) => void) => () => void;
    accessibility: () => Promise<{ trusted: boolean; platform: string }>;
    openAccessibilitySettings: () => Promise<void>;
    onOpenSettings: (cb: (tab: string) => void) => () => void;
  };
  tray: {
    close: () => Promise<void>;
    openMain: () => Promise<void>;
    manage: () => Promise<void>;
  };
  writeClipboardFormatted: (markdown: string, target: Target) => Promise<void>;
  getHistory: (limit?: number, offset?: number) => Promise<RewriteRecord[]>;
  deleteHistoryItem: (id: number) => Promise<void>;
  clearHistory: () => Promise<void>;
  getConfig: () => Promise<MorphConfig>;
  setConfig: (config: Record<string, unknown>) => Promise<void>;
}

declare global {
  interface Window {
    morph: MorphBridge;
  }
}

// -webkit-app-region isn't in React's CSSProperties
declare module "react" {
  interface CSSProperties {
    WebkitAppRegion?: "drag" | "no-drag";
  }
}
