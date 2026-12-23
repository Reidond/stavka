// Pass 1. The war room when requests get no answer (`apps/stavka/README.md`,
// "Actions on a mission" and "Live view"): a write has a time limit like a
// read, 30 s, after which its controls can be used again; a write whose answer
// was lost, by that limit or by a broken connection, may have been made and is
// not called failed; and an alert, which a screen reader reads out at every
// change, does not change with the clock while nothing else does.
//
// The tab is the built client in happy-dom (`../support/owner-tab.ts`) with
// its clock ten times as fast as the wall, so that its limits come in a test.
//
// - write-gives-up: a write that got no answer for longer than its limit no
//   longer blocks its controls.
// - lost-is-not-failed: the page then says that the change may still have been
//   made, and nowhere that it was not.
// - alerts-hold-still: over a wait with the link cut the page's alerts change
//   only as the failure itself does, not every second.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, ownerTabHost, type Snap } from "../support/owner-tab.ts";

type Write = "revoke" | "renew";

type Act =
  | { readonly op: "start" }
  | { readonly op: "write"; readonly write: Write }
  /** From now on writes get no answer: they hang, or their connection breaks. */
  | { readonly op: "lose-writes"; readonly how: "hold" | "refuse" }
  | { readonly op: "cut" }
  | { readonly op: "heal" }
  | { readonly op: "wait" };

interface State {
  link: "up" | "hold" | "refuse" | "cut";
  /** The write that got no answer, and for how long at least, by the tab's clock. */
  lost: { readonly write: Write; readonly ms: number } | null;
  /** The last action was a wait with every request refused. */
  waitedCut: boolean;
}

/** A write's limit, and how much later the page must have said so. */
const WRITE_LIMIT_MS = 30_000;
const MARGIN_MS = 15_000;
const WAIT_MS = 20_000;
/** What the alerts of a cut link may say in one wait: that a read failed, and how. */
const MAX_ALERTS = 4;

/** The buttons of each write: the one of the strip, and the one of its dialog. */
const BUTTONS: Readonly<Record<Write, readonly [open: string, confirm: string]>> = {
  revoke: ["Revoke AI", "Revoke AI"],
  renew: ["Renew grant", "Grant"],
};

/** The page must have given up on the write: soon when its connection broke, else after the limit. */
const givenUp = ({ link, lost }: State): boolean =>
  lost !== null && lost.ms >= (link === "refuse" ? 0 : WRITE_LIMIT_MS) + MARGIN_MS;

const page = ownerTabHost("{session}", 10);

export default test<Act, State, { page: typeof page }>({
  id: "app-lost-answers",
  maxSteps: 7,
  hosts: { page },
  state: () => ({ link: "up", lost: null, waitedCut: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) return [choice<Act>({ op: "start" })];
    const { link, lost } = w.state;
    if (lost !== null) {
      return givenUp(w.state)
        ? [choice<Act>({ op: "write", write: lost.write }), choice<Act>({ op: "heal" })]
        : [choice<Act>({ op: "wait" })];
    }
    if (link === "cut") return [choice<Act>({ op: "wait" }, 3), choice<Act>({ op: "heal" })];
    if (link === "up") {
      return [
        choice<Act>({ op: "lose-writes", how: "hold" }, 2),
        choice<Act>({ op: "lose-writes", how: "refuse" }),
        choice<Act>({ op: "cut" }),
      ];
    }
    return [
      choice<Act>({ op: "write", write: "revoke" }),
      choice<Act>({ op: "write", write: "renew" }),
    ];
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
      case "lose-writes":
        state.link = action.how;
        return send({ as: "fault", requests: "writes", link: action.how });
      case "cut":
        state.link = "cut";
        return send({ as: "fault", requests: "all", link: "refuse" });
      case "heal":
        // The dialog of a renewal stays open over its failure.
        if (state.lost?.write === "renew") send({ as: "press", name: "Cancel" });
        state.link = "up";
        state.lost = null;
        return send({ as: "fault", requests: "all", link: "up" });
      case "write":
        state.lost = { write: action.write, ms: 0 };
        for (const name of BUTTONS[action.write]) send({ as: "press", name });
        return;
      case "wait":
        if (state.lost !== null) {
          state.lost = { write: state.lost.write, ms: state.lost.ms + WAIT_MS };
        }
        return send({ as: "wait", ms: WAIT_MS });
    }
  },
  check(w) {
    const { look } = w.snapshots.page;
    const { state } = w;
    if (state.waitedCut) {
      assert(
        look.alerts.length <= MAX_ALERTS,
        "alerts-hold-still",
        `over ${WAIT_MS / 1000} s the alerts said ${look.alerts.length} things: ${JSON.stringify(look.alerts.slice(0, 6))}`,
      );
    }
    if (state.lost !== null && givenUp(state)) {
      const { write, ms } = state.lost;
      assert(
        look.controls.includes(BUTTONS[write][1]),
        "write-gives-up",
        `${ms / 1000} s after a ${write} without an answer, the controls to use are ${JSON.stringify(look.controls)}`,
      );
      const said = look.dialog?.text ?? look.text;
      assert(
        said.includes("may still have been made") && !/was not (saved|made|done)/.test(said),
        "lost-is-not-failed",
        `after a ${write} without an answer the page says "${/[^.]*(was not (saved|made|done)|did not complete|No answer).*/.exec(said)?.[0].slice(0, 300) ?? "nothing"}"`,
      );
    }
  },
});
