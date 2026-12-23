// Pass 1. `Stop all AI` as the owner finds it on the Sessions page and above the
// war room (`apps/stavka/README.md`, "Actions on a mission"; `PRODUCT.md`
// section 5.3): the built client over the built Workers
// (`../support/owner-tab.ts`), with a session, or a list of sessions, that can
// fail every call.
//
// - offered-while-live: once the page has read the list of sessions again, the
//   button is there when a grant is live, or when that read failed, and only
//   then, on both pages. A grant made while the list cannot be read is one the
//   page does not know of.
// - sent-when-confirmed: one stop is sent for each confirmation, none before.
// - says-what-goes-on: the dialog says that the game goes on, and what is still paid for.
// - told-what-stopped: after a stop the dialog names the session with the
//   requests its grant had used, and the session has no grant and is in `rule`.
//   When no grant was live it says that no AI was running.
// - told-what-did-not: a session that failed is named apart, with `Try again`,
//   and nothing says that AI stopped. When the whole stop failed, the dialog
//   says so and what helps without the Commander.
// - the-keyboard-keeps-a-place: from the first control the owner pressed on, the
//   focus is on something, also when the button that had it has gone.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, ownerTabHost, type Seat, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start"; readonly seat: Seat }
  | { readonly op: "grant" }
  /** From another tab or a terminal. */
  | { readonly op: "revoke" }
  /** To the other of the two pages. */
  | { readonly op: "go" }
  | { readonly op: "broken"; readonly broken: Broken }
  | { readonly op: "press"; readonly name: string }
  /** The page reads the list of sessions again. */
  | { readonly op: "wait" };

type Broken = "session" | "list" | null;

interface State {
  broken: Broken;
  /** A grant stands, as the answers so far tell. */
  granted: boolean;
  /** Confirmations the dialog took. */
  confirmed: number;
  /** What the open dialog must say, from what the last confirmation found. */
  result: "stopped" | "nothing" | "failed" | "refused" | null;
  /** The last read of the list may have failed. */
  missed: boolean;
  /** The page has read the list since a change that it must show. */
  read: boolean;
  /** The owner has pressed a control. */
  pressed: boolean;
}

const STOP = "Stop all AI";
/** The link on each of the two pages that leads to the other. */
const other = (path: string): string => (path === "/" ? "Open war room" : "Sessions");
/** What the Sessions page says when its last read of the list failed; the bar's chip shows a dash. */
const UNREAD = /Session data is out of date|Sessions could not be read/;
/** Above the bar's ten seconds between two reads. */
const READ_AGAIN_MS = 12_000;
/** Above the longest pause after reads that failed. */
const TRIED_AGAIN_MS = 33_000;

const page = ownerTabHost("/", 6);

export default test<Act, State, { page: typeof page }>({
  id: "app-stop-all-ai",
  maxSteps: 12,
  hosts: { page },
  state: () => ({
    broken: null,
    granted: false,
    confirmed: 0,
    result: null,
    missed: false,
    read: false,
    pressed: false,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) {
      return [
        choice<Act>({ op: "start", seat: "squads" }),
        choice<Act>({ op: "start", seat: "native" }),
      ];
    }
    const { dialog, controls } = snap.look;
    const breaks = (["session", "list", null] as const)
      .filter((broken) => broken !== state.broken)
      .map((broken) => choice<Act>({ op: "broken", broken }));
    if (dialog !== null) {
      return [
        ...breaks,
        ...[STOP, "Try again", "Cancel", "Close"]
          .filter((name) => controls.includes(name))
          .map((name) => choice<Act>({ op: "press", name }, 4)),
      ];
    }
    if (!state.read) return [choice<Act>({ op: "wait" })];
    if (snap.look.focus === STOP && (state.broken !== null || state.granted)) {
      // After "Cancel" the button has the focus: above all what makes it go.
      const goes: Act = state.broken === null ? { op: "revoke" } : { op: "broken", broken: null };
      return [choice(goes, 6), choice<Act>({ op: "press", name: STOP }, 2)];
    }
    return [
      ...(state.broken === "session" || state.granted ? [] : [choice<Act>({ op: "grant" }, 6)]),
      ...(state.broken !== "session" && state.granted ? [choice<Act>({ op: "revoke" })] : []),
      ...(controls.includes(STOP) ? [choice<Act>({ op: "press", name: STOP }, 6)] : []),
      ...(state.broken !== "session" && controls.includes(other(snap.look.path))
        ? [choice<Act>({ op: "go" }, snap.look.path === "/" ? 8 : 1)]
        : []),
      ...breaks,
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.page.send(call);
    };
    switch (action.op) {
      case "start":
        // Without a grant there is nothing yet that a read would bring.
        state.read = true;
        return send({ as: "mission", seat: action.seat });
      case "grant":
        state.granted = true;
        state.read = false;
        return send({ as: "grant", ...(state.broken === "list" ? { unseen: true } : {}) });
      case "revoke":
        state.granted = false;
        state.read = false;
        return send({ as: "revoke" });
      case "go":
        state.read = !state.granted && state.broken !== "list";
        return send({ as: "press", name: other((w.snapshots.page as Snap).look.path) });
      case "broken":
        state.broken = action.broken;
        state.missed ||= action.broken === "list";
        state.read = false;
        return send({ as: "broken", broken: action.broken });
      case "wait": {
        const ms = state.missed && state.broken !== "list" ? TRIED_AGAIN_MS : READ_AGAIN_MS;
        state.missed = state.broken === "list";
        state.read = true;
        return send({ as: "wait", ms });
      }
      case "press": {
        state.pressed = true;
        const { dialog } = (w.snapshots.page as Snap).look;
        if (dialog !== null && [STOP, "Try again"].includes(action.name)) {
          state.confirmed += 1;
          state.read = false;
          if (state.broken === "session") state.result = "failed";
          else if (state.broken === "list") state.result = "refused";
          else {
            state.result = state.granted ? "stopped" : "nothing";
            state.granted = false;
          }
        } else {
          state.result = null;
        }
        return send({ as: "press", name: action.name });
      }
    }
  },
  check(w) {
    const { state } = w;
    const { look, writes, summary } = w.snapshots.page;
    const { dialog, controls } = look;
    const stops = writes.filter(({ path }) => path === "/api/operator/sessions/grants");
    expect(
      { methods: [...new Set(stops.map(({ method }) => method))].join(), stops: stops.length },
      "sent-when-confirmed",
    ).toEqual({ methods: state.confirmed === 0 ? "" : "DELETE", stops: state.confirmed });
    if (state.read && dialog === null) {
      const offered = controls.includes(STOP);
      const wanted = state.granted || state.broken === "list";
      // On a slow machine a read can also fail by the page's own time limit.
      const failed = UNREAD.test(look.text) || controls.includes("Sessions—");
      assert(
        offered === wanted || (offered && failed),
        "offered-while-live",
        `on ${look.path} a grant ${state.granted ? "is" : "is not"} live, the list ${state.broken === "list" ? "cannot" : "can"} be read, and the page offers ${controls.join(", ")}`,
      );
    }
    assert(
      !state.pressed || look.focus !== null,
      "the-keyboard-keeps-a-place",
      `nothing has the focus; the page has ${controls.join(", ")}`,
    );
    if (dialog === null || !dialog.text.includes(STOP)) return;
    if (state.result === null) {
      for (const said of ["The game goes on", "server keeps running", "still paid for"]) {
        assert(dialog.text.includes(said), "says-what-goes-on", `the dialog says: ${dialog.text}`);
      }
      return;
    }
    if (state.result === "refused") {
      for (const said of ["AI was not stopped", "spend caps to 0"]) {
        assert(dialog.text.includes(said), "told-what-did-not", `the dialog says: ${dialog.text}`);
      }
      return;
    }
    if (state.result === "nothing") {
      assert(
        dialog.text.includes("No AI was running") && !dialog.text.includes("AI stopped"),
        "told-what-stopped",
        `no grant was live, and the dialog says: ${dialog.text}`,
      );
      return;
    }
    const names = / · OPFOR: \d+ of 100 requests used/.test(dialog.text);
    const failed = dialog.text.includes("1 session did not stop");
    if (state.result === "failed") {
      assert(
        names && failed && controls.includes("Try again") && !dialog.text.includes("AI stopped"),
        "told-what-did-not",
        `the session failed, and the dialog says: ${dialog.text}`,
      );
      return;
    }
    assert(
      names && !failed && dialog.text.includes("AI stopped in 1 session"),
      "told-what-stopped",
      `the session stopped, and the dialog says: ${dialog.text}`,
    );
    if (summary !== null) {
      expect({ grant: summary.grant, mode: summary.mode }, "told-what-stopped").toEqual({
        grant: null,
        mode: "rule",
      });
    }
  },
});
