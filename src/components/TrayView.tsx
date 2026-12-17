import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, KeyRound } from "lucide-react";
import { applyGround, readGround } from "../lib/ground";
import type { LoginState, LoginView } from "../types/morph";

const IDLE: LoginState = { loginId: null, label: "", username: "", stage: "idle", expiresAt: 0, durationSec: 0, mode: "auto" };

/** The menu-bar popover: pick a login, watch the Username -> Password -> Cleared strip. */
export function TrayView() {
  const [logins, setLogins] = useState<LoginView[]>([]);
  const [state, setState] = useState<LoginState>(IDLE);
  const [trusted, setTrusted] = useState(true);
  const [filter, setFilter] = useState("");
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const { logins: api, tray } = window.morph;

  // The popover is a long-lived hidden window: refresh whenever it is shown, since
  // logins, the ground and the Accessibility grant can all change while it is away.
  const refresh = useCallback(() => {
    applyGround(readGround());
    api.list().then(setLogins).catch(() => {});
    api.state().then(setState).catch(() => {});
    api.accessibility().then((a) => setTrusted(a.trusted)).catch(() => {});
    setFilter("");
    setError(null);
    search.current?.focus();
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    const off = api.onState(setState);
    return () => { window.removeEventListener("focus", refresh); off(); };
  }, [refresh]);

  const armed = state.stage !== "idle";
  useEffect(() => {
    if (!armed) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [armed, state.expiresAt]);

  const shown = logins.filter((l) => `${l.label} ${l.username}`.toLowerCase().includes(filter.toLowerCase()));

  const pick = async (id: number) => {
    try {
      await api.arm(id);
      await tray.close(); // closing also hands focus back to the app the paste is for
    } catch (err: any) {
      setError(String(err?.message ?? "Could not copy that login").replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, ""));
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return void tray.close();
      // 1-9 pick by position, but only while the filter is empty so digits can still be typed.
      const n = Number(e.key);
      if (!armed && filter === "" && n >= 1 && n <= 9 && shown[n - 1]) {
        e.preventDefault();
        void pick(shown[n - 1].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const leftSec = Math.max(0, Math.ceil((state.expiresAt - now) / 1000));
  const manual = state.mode === "manual";
  const eyebrow =
    state.stage === "username" ? (manual ? "Username copied" : "Next ⌘V: username")
    : state.stage === "password" ? "Next ⌘V: password"
    : "Logins";

  return (
    <div className="pop pop--fill">
      <div className="pop__head">
        <span className={`eyebrow ${armed ? "eyebrow--spot" : ""}`}>{eyebrow}</span>
        <span className="hint">⌘⇧L</span>
      </div>

      {!trusted && (
        <div className="notice notice--perm pop__notice">
          <AlertTriangle size={15} strokeWidth={1.8} className="notice__icon" />
          <span className="notice__text">
            macOS tells no app when another app pastes. Allow Morph in Accessibility to swap the password in after your first ⌘V. Until then, click a login again for its password.
          </span>
          <button className="notice__action" onClick={() => api.openAccessibilitySettings()}>
            Open System Settings
          </button>
        </div>
      )}

      {armed ? (
        <>
          <div className="pop__list">
            {/* Manual mode: clicking the armed login again is how the password gets copied. */}
            {(() => {
              const body = (
                <>
                  <span className="login__mono">{state.label[0]?.toUpperCase()}</span>
                  <span className="login__body">
                    <span className="login__label">{state.label}</span>
                    <span className="login__user">{state.username}</span>
                  </span>
                </>
              );
              return manual && state.stage === "username" ? (
                <button className="login is-armed" onClick={() => state.loginId != null && pick(state.loginId)}>{body}</button>
              ) : (
                <div className="login is-armed">{body}</div>
              );
            })()}
          </div>
          <div className="seq">
            <div className="seq__steps">
              <Step what="Username" val={state.username} stage={state.stage} at="username" />
              <Step what="Password" val={"•".repeat(8)} stage={state.stage} at="password" />
              <div className="step">
                <span className="step__what">Cleared</span>
                <span className="step__val">clipboard empty</span>
              </div>
            </div>
            <div className="seq__timer">
              <i style={{ ["--left" as string]: `${(leftSec / Math.max(1, state.durationSec)) * 100}%` }} />
            </div>
            <div className="seq__meta">
              <span className="hint">
                {manual && state.stage === "username" ? "Click again to copy the password" : `Clears in ${leftSec}s if unused`}
              </span>
              <button className="link-btn link-btn--danger" onClick={() => api.cancel()}>Cancel</button>
            </div>
          </div>
        </>
      ) : logins.length === 0 ? (
        <div className="empty" style={{ flex: 1 }}>
          <span className="empty__mark"><KeyRound size={15} strokeWidth={1.8} /></span>
          <span className="sub" style={{ textAlign: "center", maxWidth: "26ch" }}>
            Save a login and it shows up here, one click from any app.
          </span>
          <button className="btn btn--ghost" onClick={() => tray.manage()}>Add a login</button>
        </div>
      ) : (
        <>
          <input
            ref={search}
            className="input pop__search"
            placeholder="Filter logins"
            aria-label="Filter logins"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="pop__list">
            {shown.map((l, i) => (
              <button key={l.id} className="login" onClick={() => pick(l.id)}>
                <span className="login__mono">{l.label[0]?.toUpperCase()}</span>
                <span className="login__body">
                  <span className="login__label">{l.label}</span>
                  <span className="login__user">{l.username}</span>
                </span>
                {i < 9 && filter === "" && <span className="login__key">{i + 1}</span>}
              </button>
            ))}
          </div>
        </>
      )}

      {error && <p className="hint pop__notice">{error}</p>}

      <div className="rule" />
      <div className="pop__foot">
        {logins.length > 0 || armed ? <button className="link-btn" onClick={() => tray.manage()}>Manage logins</button> : <span />}
        <button className="link-btn" onClick={() => tray.openMain()}>Open Morph</button>
      </div>
    </div>
  );
}

function Step({ what, val, stage, at }: { what: string; val: string; stage: LoginState["stage"]; at: "username" | "password" }) {
  const order = { username: 0, password: 1, idle: 2 };
  const cls = order[stage] > order[at] ? "is-done" : stage === at ? "is-next" : "";
  return (
    <div className={`step ${cls}`}>
      <span className="step__what">{what}</span>
      <span className="step__val">{val}</span>
    </div>
  );
}
