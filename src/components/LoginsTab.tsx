import { useEffect, useState } from "react";
import { Eye, EyeOff, Lock, Pencil, Plus, X } from "lucide-react";
import type { LoginView } from "../types/morph";

const CLEAR_CHOICES = [
  [30, "30s"],
  [60, "60s"],
  [120, "2 min"],
] as const;

const NEW = -1;
const clean = (err: any) =>
  String(err?.message ?? "Something went wrong").replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, "");

/** Settings -> Logins. Passwords are typed in and sent to main; they are never read back. */
export function LoginsTab({ clearSeconds, setClearSeconds }: { clearSeconds: number; setClearSeconds: (s: number) => void }) {
  const [logins, setLogins] = useState<LoginView[]>([]);
  const [editing, setEditing] = useState<number | null>(null); // login id, NEW, or none
  const [label, setLabel] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => window.morph.logins.list().then(setLogins).catch(() => {});
  useEffect(() => { void load(); }, []);

  const open = (id: number, l?: LoginView) => {
    setEditing(id);
    setLabel(l?.label ?? "");
    setUsername(l?.username ?? "");
    setPassword("");
    setReveal(false);
    setConfirming(null);
    setError(null);
  };

  const save = async () => {
    try {
      await window.morph.logins.save({ id: editing === NEW ? undefined : editing!, label, username, password });
      setEditing(null);
      setPassword("");
      await load();
    } catch (err) {
      setError(clean(err));
    }
  };

  const remove = async (id: number) => {
    try {
      await window.morph.logins.remove(id);
      setConfirming(null);
      await load();
    } catch (err) {
      setError(clean(err));
    }
  };

  const form = (
    <div className="cred is-editing">
      <div className="pair">
        <label className="field">
          <span className="eyebrow">Name</span>
          <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="GitHub" autoFocus />
        </label>
        <label className="field">
          <span className="eyebrow">Username</span>
          <input className="input input--mono" value={username} onChange={(e) => setUsername(e.target.value)} />
        </label>
      </div>
      <label className="field">
        <span className="eyebrow">Password</span>
        <span className="pw">
          <input
            className="input input--mono"
            type={reveal ? "text" : "password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={editing === NEW ? "" : "Leave blank to keep the current password"}
            autoComplete="off"
          />
          <button type="button" className="icon-btn pw__eye" onClick={() => setReveal(!reveal)} aria-label={reveal ? "Hide password" : "Show password"}>
            {reveal ? <EyeOff size={15} strokeWidth={1.8} /> : <Eye size={15} strokeWidth={1.8} />}
          </button>
        </span>
      </label>
      {error && (
        <div className="notice">
          <span className="notice__icon">!</span>
          {error}
        </div>
      )}
      <div className="overlay-foot__actions" style={{ justifyContent: "flex-end" }}>
        <button className="btn btn--ghost" onClick={() => setEditing(null)}>Cancel</button>
        <button className="btn btn--brand" onClick={save}>Save login</button>
      </div>
    </div>
  );

  return (
    <>
      <div className="lock">
        <Lock size={15} strokeWidth={1.8} />
        <p className="sub">
          Saved on this computer only, encrypted with the system keychain. Morph never sends them anywhere, including to the AI provider.
        </p>
      </div>

      {logins.length > 0 || editing === NEW ? (
        <div className="creds">
          {logins.map((l) =>
            editing === l.id ? (
              <div key={l.id}>{form}</div>
            ) : (
              <div className="cred" key={l.id}>
                <span className="login__mono">{l.label[0]?.toUpperCase()}</span>
                <span>
                  <span className="login__label">{l.label}</span>
                  <span className="login__user">{l.username}</span>
                </span>
                {confirming === l.id ? (
                  <span className="cred__acts">
                    <span className="hint">Delete {l.label}? It can't be undone.</span>
                    <button className="link-btn link-btn--danger" onClick={() => remove(l.id)}>Delete</button>
                    <button className="link-btn" onClick={() => setConfirming(null)}>Cancel</button>
                  </span>
                ) : (
                  <span className="cred__acts">
                    <span className="cred__secret">••••••••</span>
                    <button className="icon-btn" onClick={() => open(l.id, l)} aria-label={`Edit ${l.label}`}>
                      <Pencil size={15} strokeWidth={1.8} />
                    </button>
                    <button className="icon-btn" onClick={() => { setConfirming(l.id); setEditing(null); }} aria-label={`Delete ${l.label}`}>
                      <X size={15} strokeWidth={1.8} />
                    </button>
                  </span>
                )}
              </div>
            )
          )}
          {editing === NEW && form}
        </div>
      ) : (
        <p className="hint">No logins yet.</p>
      )}

      {editing !== NEW && (
        <button className="choice choice--block" style={{ justifyContent: "center" }} onClick={() => open(NEW)}>
          <Plus size={15} strokeWidth={1.8} />
          Add a login
        </button>
      )}

      <div className="field">
        <span className="eyebrow">Clear the clipboard after</span>
        <span className="choice-row">
          {CLEAR_CHOICES.map(([s, text]) => (
            <button key={s} className={`choice choice--sm ${clearSeconds === s ? "is-on" : ""}`} onClick={() => { setClearSeconds(s); void window.morph.setConfig({ loginClearSeconds: s }); }}>
              {text}
            </button>
          ))}
        </span>
        <span className="hint">If you never paste the password, Morph empties the clipboard anyway.</span>
      </div>
    </>
  );
}
