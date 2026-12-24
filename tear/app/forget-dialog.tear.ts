// Pass 1. `Forget session` in the war room (`apps/stavka/README.md`, "Actions
// on a mission"): it removes what the Commander stored of a session whose game
// is away, only after the owner confirmed a dialog that says what goes.
//
// The tab is the built client in happy-dom (`../support/owner-tab.ts`); the
// game can come back while the dialog is open.
//
// - forgotten-only-confirmed: the tab sends one forget for each confirmation
//   in the dialog, and none before.
// - says-why-not: the dialog always opens; opened while the game is connected,
//   it says so and has no button that forgets the session.
// - says-what-goes: the dialog names the decisions, the debrief and the
//   earlier matches.
// - gone-when-confirmed: confirmed while the game is away, the session is
//   gone from the Commander and the tab has left its page.
// - connected-is-kept: confirmed after the game came back, the session is
//   still there and the dialog says the Commander's reason.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, ownerTabHost, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start" }
  /** The game ends the mission and leaves. */
  | { readonly op: "leave" }
  | { readonly op: "open" }
  | { readonly op: "confirm" }
  | { readonly op: "cancel" }
  /** Of the dialog that only says why not. */
  | { readonly op: "close" }
  /** The tab has a second to take in the answer. */
  | { readonly op: "wait" };

interface State {
  /** Confirmations the dialog took. */
  confirmed: number;
  /** What the last confirmation must have done, until the tab had time for the answer. */
  due: "gone" | "kept" | null;
  /** Whether that time has passed. */
  answered: boolean;
  /** Whether the game was connected when the dialog was opened. */
  connected: boolean;
}

const FORGET = "Forget session";

const page = ownerTabHost("{session}", 3);

export default test<Act, State, { page: typeof page }>({
  id: "app-forget-dialog",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ confirmed: 0, due: null, answered: false, connected: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) return [choice<Act>({ op: "start" })];
    if (w.state.due !== null && !w.state.answered) return [choice<Act>({ op: "wait" })];
    const { dialog, controls, path } = snap.look;
    // Off the session's page there is nothing to press: the game goes on.
    if (!path.startsWith("/sessions/")) return [choice<Act>({ op: "start" })];
    if (dialog !== null) {
      return [
        ...(controls.includes(FORGET) ? [choice<Act>({ op: "confirm" }, 3)] : []),
        choice<Act>({ op: "start" }),
        ...(controls.includes("Cancel") ? [choice<Act>({ op: "cancel" })] : []),
        ...(controls.includes("Close") ? [choice<Act>({ op: "close" })] : []),
      ];
    }
    return [
      choice<Act>({ op: "open" }, snap.summary?.connected === true ? 1 : 4),
      ...(snap.summary?.mission_ended === false ? [choice<Act>({ op: "leave" }, 3)] : []),
      choice<Act>({ op: "start" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.page.send(call);
    };
    if (action.op !== "wait") {
      state.due = null;
      state.answered = false;
    }
    switch (action.op) {
      case "start":
        return send({ as: "mission", seat: "squads" });
      case "leave":
        return send({ as: "mission-ends" });
      case "open":
        state.connected = (w.snapshots.page as Snap).summary?.connected === true;
        return send({ as: "press", name: FORGET });
      case "cancel":
        return send({ as: "press", name: "Cancel" });
      case "close":
        return send({ as: "press", name: "Close" });
      case "wait":
        state.answered = true;
        return send({ as: "wait", ms: 3_000 });
      case "confirm":
        state.due = (w.snapshots.page as Snap).summary?.connected === true ? "kept" : "gone";
        return send({ as: "press", name: FORGET });
    }
  },
  reply(w, sent, pressed) {
    const call = sent.action as Call;
    if (call.as !== "press") return;
    if (call.name === FORGET && w.state.due === null) {
      assert(pressed === true, "says-why-not", `${FORGET} cannot be pressed`);
    }
    if (w.state.due === null) return;
    if (pressed === true) w.state.confirmed += 1;
    else w.state.due = null;
  },
  check(w) {
    const { look, writes, summary } = w.snapshots.page;
    const { confirmed, due, answered } = w.state;
    const forgets = writes.filter(
      (write) => write.method === "DELETE" && !write.path.endsWith("/grant"),
    ).length;
    // A forget is at the edge a moment after the press, and at the latest when the tab had its time.
    assert(
      forgets <= confirmed && (!answered || forgets === confirmed),
      "forgotten-only-confirmed",
      `${forgets} forget(s) were sent and ${confirmed} confirmed`,
    );
    if (look.dialog !== null && w.state.connected) {
      assert(
        look.dialog.text.includes("The game of this session is connected") &&
          !look.controls.includes(FORGET),
        "says-why-not",
        `the game is connected and the dialog says: ${look.dialog.text}`,
      );
    }
    if (look.dialog !== null && !w.state.connected) {
      assert(
        ["decisions", "debrief", "earlier matches"].every((lost) =>
          look.dialog?.text.includes(lost),
        ),
        "says-what-goes",
        `the dialog says: ${look.dialog.text}`,
      );
    }
    if (!answered) return;
    if (due === "gone") {
      expect(
        { stored: summary !== null, onItsPage: look.path.startsWith("/sessions/") },
        "gone-when-confirmed",
      ).toEqual({ stored: false, onItsPage: false });
    }
    if (due === "kept") {
      assert(
        summary !== null && look.dialog?.text.includes("SESSION_CONNECTED") === true,
        "connected-is-kept",
        `the session is ${summary === null ? "gone" : "there"} and the dialog says: ${look.dialog?.text}`,
      );
    }
  },
});
