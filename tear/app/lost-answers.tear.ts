// Pass 1. The war room when requests get no answer (`apps/stavka/README.md`,
// "Actions on a mission" and "Live view"): a write has a time limit like a read, 30 s, after which its
// controls can be used again and the page says that the change may have been
// made; and an alert, which a screen reader reads out at every change, does
// not change with the clock while nothing else does.
//
// The tab is the built client in happy-dom (`../support/owner-tab.ts`) with
// its clock ten times as fast as the wall, so that its limits come in a test.
//
// - write-gives-up: a write that got no answer for longer than its limit no
//   longer blocks the session's controls, and an alert says so.
// - alerts-hold-still: over a wait with the link cut the page's alerts change
//   only as the failure itself does, not every second.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, ownerTabHost, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start" }
  | { readonly op: "revoke" }
  | { readonly op: "hold-writes" }
  | { readonly op: "cut" }
  | { readonly op: "heal" }
  | { readonly op: "wait" };

interface State {
  link: "up" | "writes-held" | "cut";
  /** How long, by the tab's clock, a write has been without an answer at least; `null` when none is. */
  unanswered: number | null;
  /** The last action was a wait with every request refused. */
  waitedCut: boolean;
}

/** A write's limit, and how much later the page must have said so. */
const WRITE_LIMIT_MS = 30_000;
const MARGIN_MS = 5_000;
const WAIT_MS = 20_000;
/** What the alerts of a cut link may say in one wait: that a read failed, and how. */
const MAX_ALERTS = 4;

const page = ownerTabHost("{session}", 10);

const UNANSWERED = "https://github.com/Reidond/stavka/issues/123";
const UNREACHABLE = "https://github.com/Reidond/stavka/issues/127";

export default test<Act, State, { page: typeof page }>({
  id: "app-lost-answers",
  maxSteps: 7,
  hosts: { page },
  state: () => ({ link: "up", unanswered: null, waitedCut: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) return [choice<Act>({ op: "start" })];
    const { link, unanswered } = w.state;
    if (unanswered !== null) {
      return unanswered < WRITE_LIMIT_MS + MARGIN_MS
        ? [choice<Act>({ op: "wait" })]
        : [choice<Act>({ op: "revoke" }), choice<Act>({ op: "heal" })];
    }
    if (link === "cut") return [choice<Act>({ op: "wait" }, 3), choice<Act>({ op: "heal" })];
    if (link === "writes-held") return [choice<Act>({ op: "revoke" })];
    return [choice<Act>({ op: "hold-writes" }, 2), choice<Act>({ op: "cut" })];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.page.send(call);
    };
    state.waitedCut = action.op === "wait" && state.link === "cut";
    switch (action.op) {
      case "start":
        send({ as: "mission", seat: "squads" });
        return send({ as: "grant" });
      case "hold-writes":
        state.link = "writes-held";
        return send({ as: "fault", requests: "writes", link: "hold" });
      case "cut":
        state.link = "cut";
        return send({ as: "fault", requests: "all", link: "refuse" });
      case "heal":
        state.link = "up";
        state.unanswered = null;
        return send({ as: "fault", requests: "all", link: "up" });
      case "revoke":
        state.unanswered = 0;
        send({ as: "press", name: "Revoke AI" });
        return send({ as: "press", name: "Revoke AI" });
      case "wait":
        if (state.unanswered !== null) state.unanswered += WAIT_MS;
        return send({ as: "wait", ms: WAIT_MS });
    }
  },
  check(w) {
    const { look } = w.snapshots.page;
    const { state } = w;
    if (state.waitedCut) {
      if (look.alerts.length > MAX_ALERTS) {
        knownBug("alerts-every-second", { issue: UNREACHABLE });
      }
      assert(
        look.alerts.length <= MAX_ALERTS,
        "alerts-hold-still",
        `over ${WAIT_MS / 1000} s the alerts said ${look.alerts.length} things: ${JSON.stringify(look.alerts.slice(0, 6))}`,
      );
    }
    if (state.unanswered !== null && state.unanswered >= WRITE_LIMIT_MS + MARGIN_MS) {
      if (!look.controls.includes("Revoke AI")) {
        knownBug("write-waits-for-good", { issue: UNANSWERED });
      }
      assert(
        look.controls.includes("Revoke AI") && look.controls.includes("Renew grant"),
        "write-gives-up",
        `${state.unanswered / 1000} s after a revoke without an answer, the controls to use are ${JSON.stringify(look.controls)}`,
      );
      assert(
        look.text.includes("may still have been made"),
        "write-gives-up",
        "the page does not say that the change may still have been made",
      );
    }
  },
});
