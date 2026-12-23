// Pass 1. `Stop all AI` as the owner finds it on the Sessions page and above the
// war room (`apps/stavka/README.md`, "Actions on a mission"; `PRODUCT.md`
// section 5.3): the built client over the built Workers
// (`../support/owner-tab.ts`), with a session, or a list of sessions, that can
// fail every call.
//
// - offered-while-live: once the page has read the list of sessions again, the
//   button is there when a grant is live and only then, on both pages. While
//   the list cannot be read it may be there without one.
// - sent-when-confirmed: one stop is sent for each confirmation, none before.
// - says-what-goes-on: the dialog says that the game goes on, and what is still paid for.
// - told-what-stopped: after a stop the dialog names the session with the
//   requests its grant had used, and the session has no grant and is in `rule`.
// - told-what-did-not: a session that failed is named apart, with `Try again`,
//   and nothing says that AI stopped. When the whole stop failed, the dialog
//   says so and what helps without the Commander.
// - the-keyboard-keeps-a-place: a dialog that closes leaves the focus somewhere,
//   also when the button that opened it has gone.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, ownerTabHost, type Seat, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start"; readonly seat: Seat }
  | { readonly op: "grant" }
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
  result: "stopped" | "failed" | "refused" | null;
  /** The page has read the list since anything changed. */
  read: boolean;
  /** The dialog was closed in the last step. */
  closed: boolean;
}

const STOP = "Stop all AI";
/** The link on each of the two pages that leads to the other. */
const other = (path: string): string => (path === "/" ? "Open war room" : "Sessions");
/** Above the bar's ten seconds between two reads. */
const READ_AGAIN_MS = 12_000;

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
    read: false,
    closed: false,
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
          .map((name) => choice<Act>({ op: "press", name }, name === "Cancel" ? 1 : 4)),
      ];
    }
    if (!state.read) return [choice<Act>({ op: "wait" })];
    return [
      ...(state.broken !== null || state.granted ? [] : [choice<Act>({ op: "grant" }, 6)]),
      ...(controls.includes(STOP) ? [choice<Act>({ op: "press", name: STOP }, 6)] : []),
      ...(state.broken !== "session" && controls.includes(other(snap.look.path))
        ? [choice<Act>({ op: "go" }, 3)]
        : []),
      ...breaks,
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.page.send(call);
    };
    state.closed = false;
    state.read = action.op === "wait";
    switch (action.op) {
      case "start":
        return send({ as: "mission", seat: action.seat });
      case "grant":
        state.granted = true;
        return send({ as: "grant" });
      case "go":
        return send({ as: "press", name: other((w.snapshots.page as Snap).look.path) });
      case "broken":
        state.broken = action.broken;
        return send({ as: "broken", broken: action.broken });
      case "wait":
        return send({ as: "wait", ms: READ_AGAIN_MS });
      case "press": {
        const { dialog } = (w.snapshots.page as Snap).look;
        if (dialog !== null && [STOP, "Try again"].includes(action.name)) {
          state.confirmed += 1;
          state.result =
            state.broken === "session" ? "failed" : state.broken === "list" ? "refused" : "stopped";
          if (state.result === "stopped") state.granted = false;
        } else {
          state.closed = dialog !== null;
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
      assert(
        offered === state.granted || (offered && state.broken === "list"),
        "offered-while-live",
        `on ${look.path} a grant ${state.granted ? "is" : "is not"} live, and the page offers ${controls.join(", ")}`,
      );
    }
    if (state.closed) {
      assert(look.focus !== null, "the-keyboard-keeps-a-place", "the focus is nowhere");
    }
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
