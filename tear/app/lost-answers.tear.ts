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
// - a-write-keeps-its-dialog: the dialog that sent a write is still there when
//   the owner tried to leave it while the write was under way: the write goes
//   on, and its failure is said nowhere else.
// - then-it-closes: once the write was given up, the dialog closes as ever.
// - alerts-hold-still: over a wait with the link cut the page's alerts change
//   only as the failure itself does, not every second.
// - cut-is-told: the View cell then says DISCONNECTED, does not call the last
//   good read younger than the cut, and tries again within 8 s, however long
//   the cut.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, ownerTabHost, type Snap } from "../support/owner-tab.ts";

type Write = "revoke" | "renew" | "end" | "forget" | "stop";

/** How the owner tries to leave a dialog. */
type Leave = "Cancel" | "Escape";

type Act =
  | { readonly op: "start" }
  /** `leave`: and tries to leave its dialog at once. */
  | { readonly op: "write"; readonly write: Write; readonly leave?: Leave }
  /** From now on writes get no answer: they hang, or their connection breaks. */
  | { readonly op: "lose-writes"; readonly how: "hold" | "refuse" }
  | { readonly op: "cut" }
  | { readonly op: "heal" }
  | { readonly op: "wait" };

interface State {
  link: "up" | "hold" | "refuse" | "cut";
  /** The write that got no answer, and for how long at least, by the tab's clock. */
  lost: { readonly write: Write; readonly ms: number } | null;
  /** How long every request has been refused at least, by the tab's clock, when the last action was a wait. */
  waitedCut: number;
}

/** A write's limit, and how much later the page must have said so. */
const WRITE_LIMIT_MS = 30_000;
const MARGIN_MS = 15_000;
const WAIT_MS = 20_000;
/** What the alerts of a cut link may say in one wait: that a read failed, and how. */
const MAX_ALERTS = 4;
/** The longest pause of the war room between two tries. */
const MAX_PAUSE_MS = 8_000;

/** The page draws an age once a second. */
const DRAWN_WITHIN_MS = 2_000;

/** The most a duration the page writes, rounded to `22 s` or `2 min`, can stand for. */
const mostOf = (text: string | undefined): number | null => {
  const [, amount, unit] = /^(\d+) (s|min)$/.exec(text ?? "") ?? [];
  if (amount === undefined) return null;
  return unit === "s" ? Number(amount) * 1000 : (Number(amount) + 0.5) * 60_000;
};

/** The buttons of each write: the one of the strip, and the one of its dialog. */
const BUTTONS: Readonly<Record<Write, readonly [open: string, confirm: string]>> = {
  revoke: ["Revoke AI", "Revoke AI"],
  renew: ["Renew grant", "Grant"],
  end: ["End mission", "End mission and write the debrief"],
  forget: ["Forget session", "Forget session"],
  stop: ["Stop all AI", "Stop all AI"],
};

/** The dialog of a revoke closes before it is sent: the page says what came of it. */
const inDialog = (write: Write): boolean => write !== "revoke";

/** What a dialog calls its write when the Commander refused it. */
const NOT_DONE = /was not (saved|made|done|ended|forgotten|stopped)/;

/** The page must have given up on the write: soon when its connection broke, else after the limit. */
const givenUp = ({ link, lost }: State): boolean =>
  lost !== null && lost.ms >= (link === "refuse" ? 0 : WRITE_LIMIT_MS) + MARGIN_MS;

const page = ownerTabHost("{session}", 10);

export default test<Act, State, { page: typeof page }>({
  id: "app-lost-answers",
  maxSteps: 7,
  hosts: { page },
  state: () => ({ link: "up", lost: null, waitedCut: 0 }),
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
    // The top bar offers "Stop all AI" once it has read of the grant.
    const offered = (write: Write): boolean => snap.look.controls.includes(BUTTONS[write][0]);
    return [
      ...(offered("revoke") ? [choice<Act>({ op: "write", write: "revoke" }, 2)] : []),
      ...(["renew", "end", "stop", "forget"] as const)
        .filter((write) => write === "forget" || offered(write))
        .flatMap((write) =>
          link === "refuse"
            ? [choice<Act>({ op: "write", write })]
            : (["Cancel", "Escape"] as const).map((leave) =>
                choice<Act>({ op: "write", write, leave }),
              ),
        ),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.page.send(call);
    };
    state.waitedCut = action.op === "wait" && state.link === "cut" ? state.waitedCut + WAIT_MS : 0;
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
        // Its dialog stays open over its failure.
        if (state.lost !== null && inDialog(state.lost.write)) {
          send({ as: "press", name: "Cancel" });
        }
        state.link = "up";
        state.lost = null;
        return send({ as: "fault", requests: "all", link: "up" });
      case "write": {
        const [open, confirm] = BUTTONS[action.write];
        // A session can be forgotten once its game is not connected.
        const { summary } = w.snapshots.page as Snap;
        if (action.write === "forget" && summary?.mission_ended === false) {
          send({ as: "mission-ends" });
        }
        // After a write that was given up its dialog is still open, and sends it again.
        if (state.lost === null || !inDialog(action.write)) send({ as: "press", name: open });
        send({ as: "press", name: confirm });
        state.lost = { write: action.write, ms: 0 };
        if (action.leave === "Cancel") send({ as: "press", name: "Cancel" });
        if (action.leave === "Escape") send({ as: "keys", to: [confirm], keys: ["Escape"] });
        return;
      }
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
    if (state.waitedCut > 0) {
      assert(
        look.alerts.length <= MAX_ALERTS,
        "alerts-hold-still",
        `over ${WAIT_MS / 1000} s the alerts said ${look.alerts.length} things: ${JSON.stringify(look.alerts.slice(0, 6))}`,
      );
      const view = look.view ?? "";
      const age = mostOf(/read from ([^,]*) ago/.exec(view)?.[1]);
      const pause = mostOf(/Trying again in ([^.]*)\./.exec(view)?.[1]);
      assert(
        view.startsWith("DISCONNECTED") &&
          age !== null &&
          age + DRAWN_WITHIN_MS >= state.waitedCut &&
          (pause === null || pause <= MAX_PAUSE_MS),
        "cut-is-told",
        `every request was refused for ${state.waitedCut / 1000} s, and the page says "${view}"`,
      );
    }
    if (state.lost !== null && inDialog(state.lost.write)) {
      assert(
        look.dialog !== null,
        "a-write-keeps-its-dialog",
        `the owner tried to leave the dialog of a ${state.lost.write} without an answer, and it closed; the page says: ${look.text}`,
      );
    }
    if (state.link === "up") {
      assert(look.dialog === null, "then-it-closes", `still open: ${look.dialog?.text}`);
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
        said.includes("may still have been made") && !NOT_DONE.test(said),
        "lost-is-not-failed",
        `after a ${write} without an answer the page says "${/[^.]*(was not (saved|ended|forgotten|stopped)|did not complete|No answer).*/.exec(said)?.[0].slice(0, 300) ?? "nothing"}"`,
      );
    }
  },
});
