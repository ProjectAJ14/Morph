/**
 * The paste sequence as a pure state machine: idle -> username -> password -> idle.
 * No electron imports, so the self-check below runs under plain node. logins.ts
 * owns the clipboard, the key hook and the timers; it only asks this file what
 * should happen next.
 */

export type Stage = "idle" | "username" | "password";

export interface Seq {
  stage: Stage;
  loginId: number | null;
}

export type SeqEvent =
  | { type: "arm"; loginId: number }
  | { type: "paste" }
  | { type: "timeout" }
  | { type: "cancel" }
  /** Manual mode: the same login clicked again while armed. */
  | { type: "rearm-same-login"; loginId: number };

export type Effect = "none" | "copy-username" | "copy-password" | "clear";

export const IDLE: Seq = { stage: "idle", loginId: null };

export function step(s: Seq, ev: SeqEvent): { state: Seq; effect: Effect } {
  const none = { state: s, effect: "none" as Effect };
  switch (ev.type) {
    case "arm": // arming over an armed login just starts that login's sequence
      return { state: { stage: "username", loginId: ev.loginId }, effect: "copy-username" };
    case "paste":
      if (s.stage === "username") return { state: { ...s, stage: "password" }, effect: "copy-password" };
      if (s.stage === "password") return { state: IDLE, effect: "clear" };
      return none;
    case "rearm-same-login":
      // Only meaningful at the username step of that very login; anything else is ignored.
      if (s.stage === "username" && s.loginId === ev.loginId) {
        return { state: { ...s, stage: "password" }, effect: "copy-password" };
      }
      return none;
    case "timeout":
    case "cancel":
      return s.stage === "idle" ? none : { state: IDLE, effect: "clear" };
  }
}

if (require.main === module) {
  const assert: typeof import("assert") = require("assert");
  const run = (s: Seq, ...evs: SeqEvent[]) => {
    const effects: Effect[] = [];
    for (const ev of evs) {
      const r = step(s, ev);
      s = r.state;
      effects.push(r.effect);
    }
    return { s, effects };
  };

  // Happy path: arm, paste, paste.
  let r = run(IDLE, { type: "arm", loginId: 1 }, { type: "paste" }, { type: "paste" });
  assert.deepStrictEqual(r.effects, ["copy-username", "copy-password", "clear"]);
  assert.strictEqual(r.s.stage, "idle");

  // A paste while idle does nothing.
  assert.deepStrictEqual(run(IDLE, { type: "paste" }).effects, ["none"]);

  // Timeout and cancel clear from either stage, and are no-ops when idle.
  for (const ev of ["timeout", "cancel"] as const) {
    assert.deepStrictEqual(run(IDLE, { type: "arm", loginId: 1 }, { type: ev }).effects, ["copy-username", "clear"]);
    assert.deepStrictEqual(run(IDLE, { type: "arm", loginId: 1 }, { type: "paste" }, { type: ev }).effects, ["copy-username", "copy-password", "clear"]);
    assert.deepStrictEqual(run(IDLE, { type: ev }).effects, ["none"]);
  }

  // Arming another login restarts at the username step.
  r = run(IDLE, { type: "arm", loginId: 1 }, { type: "paste" }, { type: "arm", loginId: 2 });
  assert.deepStrictEqual(r.s, { stage: "username", loginId: 2 });

  // Manual mode: same login again copies the password; another login or a later stage is ignored.
  r = run(IDLE, { type: "arm", loginId: 1 }, { type: "rearm-same-login", loginId: 1 });
  assert.deepStrictEqual(r.effects, ["copy-username", "copy-password"]);
  assert.strictEqual(r.s.stage, "password");
  assert.strictEqual(run(IDLE, { type: "arm", loginId: 1 }, { type: "rearm-same-login", loginId: 2 }).effects[1], "none");
  assert.strictEqual(run(r.s, { type: "rearm-same-login", loginId: 1 }).effects[0], "none");

  console.log("paste-sequence: all assertions passed");
}
