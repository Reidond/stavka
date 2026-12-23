// Pass 1. The war room's Decisions tab as the owner reads it
// (`apps/stavka/README.md`, the war room), in the built client over the built
// Workers (`../support/owner-tab.ts`). The rules decide twice a second here,
// so a mission without a grant soon has many rule rounds in a row. A trial is
// one mission: of the Commander's own squads, which the rules command, or of
// the game's commander seat, where a grant lets the general decide.
//
// - why-in-words: a decision says why it ran in words. The Commander's own
//   code for it (`hq:look`, `hq:revision:3`, `heartbeat`) is not on the page.
// - rounds-are-one-line: among every decider's, three rule rounds in a row or
//   more are one line that counts them, until the owner opens it; then each
//   round is listed, also the ones that come after, and the line closes them
//   again.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Seat, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start"; readonly seat: Seat }
  | { readonly op: "grant" }
  | { readonly op: "company" }
  | { readonly op: "wait" }
  | { readonly op: "press" };

/** Whether the owner has the line of rule rounds open: the page does not say it apart from listing them. */
interface State {
  opened: boolean;
}

const page = ownerTabHost("{session}", 3, { RULE_INTERVAL_SECONDS: "0.5" });

/** The triggers the Commander stores, as its engine writes them. */
const CODES = ["hq:look", "hq:revision:", "hq:task_ended:", "fallback:", "heartbeat"];
/** The line that stands for a run of rule rounds; its count and its times change as rounds join. */
const LINE = String.raw`^\d+ rule rounds · `;
/** A rule round's own row: who decided, what became of it and when. */
const ROUND = /^Rules(applied|discarded)\d/;
const RUN = 3;

const lines = (snap: Snap): number =>
  snap.look.controls.filter((name) => new RegExp(LINE).test(name)).length;

/** The longest run of rule rounds that stand as rows of their own, one after the other. */
const inARow = (snap: Snap): number => {
  let longest = 0;
  let run = 0;
  for (const name of snap.look.controls) {
    if (new RegExp(LINE).test(name)) continue;
    run = ROUND.test(name) ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return longest;
};

export default test<Act, State, { page: typeof page }>({
  id: "app-decisions-read",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ opened: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) {
      return (["squads", "native"] as const).map((seat) => choice<Act>({ op: "start", seat }));
    }
    if (snap.summary?.hq_mode === true) {
      // A commander seat has no squads of the Commander's, so no rule rounds.
      return [
        ...(snap.summary.grant === null ? [choice<Act>({ op: "grant" }, 3)] : []),
        choice<Act>({ op: "wait" }),
      ];
    }
    return [
      choice<Act>({ op: "company" }, 2),
      choice<Act>({ op: "wait" }, 2),
      ...(lines(snap) === 1 ? [choice<Act>({ op: "press" }, 4)] : []),
    ];
  },
  act(w, action) {
    const { page: tab } = w.hosts;
    if (action.op === "start") {
      tab.send({ as: "mission", seat: action.seat });
      tab.send({ as: "shows", text: "(tick 0)" });
    } else if (action.op === "grant") {
      tab.send({ as: "grant" });
      tab.send({ as: "accept", commands: [] });
    } else if (action.op === "company") {
      tab.send({ as: "companies", count: 1 });
    } else if (action.op === "wait") {
      tab.send({ as: "wait", ms: 3_000 });
      tab.send({ as: "accept", commands: [] });
    } else {
      w.state.opened = !w.state.opened;
      tab.send({ as: "press", name: LINE, like: true });
    }
  },
  check(w) {
    const snap = w.snapshots.page;
    const { look, epoch } = snap;
    if (epoch === 0 || look.dialog !== null) return;
    const shown = CODES.filter((code) => look.text.includes(code));
    assert(
      shown.length === 0,
      "why-in-words",
      `the page shows the Commander's code ${shown.join(", ")}: ${look.text}`,
    );
    const row = inARow(snap);
    if (w.state.opened) {
      assert(
        row >= RUN,
        "rounds-are-one-line",
        `the line of rule rounds is open and ${row} rounds are listed: ${look.controls.join(" | ")}`,
      );
    } else {
      assert(
        row < RUN,
        "rounds-are-one-line",
        `${row} rule rounds stand in a row, each on its own: ${look.controls.join(" | ")}`,
      );
    }
  },
});
