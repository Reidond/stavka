// Pass 1. The war room's Decisions tab as the owner reads it
// (`apps/stavka/README.md`, the war room), in the built client over the built
// Workers (`../support/owner-tab.ts`). The rules decide here as often as the
// Commander wakes, four times a second, whenever squads join or the bases
// change hands, so a mission without a grant soon has many rule rounds in a
// row. A trial is one mission: of the Commander's own squads, which the rules
// command, or of the game's commander seat, where a grant lets the general
// decide. A mission of squads may be a long one: before anything else its
// bases change hands until it has more rule rounds than the hundred the list
// keeps, so that every new round drops the oldest.
//
// - why-in-words: a decision says why it ran in words. The Commander's own
//   code for it (`hq:look`, `hq:revision:3`, `heartbeat`) is not on the page.
// - rounds-are-one-line: among every decider's, three rule rounds in a row or
//   more are one line that counts them, until the owner opens it; then each
//   round is listed, also the ones that come after, and the line closes them
//   again. Open or closed, the line is there and counts as many rounds as the
//   tab says the list has decisions: without a grant every decision is a rule
//   round.
// - the-line-keeps-the-keyboard: the keyboard stays on the line the owner
//   pressed while rounds join its run and while the list drops the run's oldest.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Seat, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start"; readonly seat: Seat; readonly long: boolean }
  | { readonly op: "grant" }
  | { readonly op: "company" }
  | { readonly op: "wait" }
  /** The bases change hands 42 times. */
  | { readonly op: "changes" }
  | { readonly op: "press" };

interface State {
  /** Whether the owner has the line of rule rounds open: the page does not say it apart from listing them. */
  opened: boolean;
  /** The owner pressed the line, and nothing else since. */
  pressed: boolean;
  /** How often the bases of a long mission have still to change hands 42 times. */
  changes: number;
}

const page = ownerTabHost("{session}", 3, { RULE_INTERVAL_SECONDS: "0.1" });

/** The triggers the Commander stores, as its engine writes them. */
const CODES = ["hq:look", "hq:revision:", "hq:task_ended:", "fallback:", "heartbeat"];
/** The line that stands for a run of rule rounds; its count and its times change as rounds join. */
const LINE = String.raw`^\d+ rule rounds · `;
/** A rule round's own row: who decided, what became of it and when. */
const ROUND = /^Rules(applied|discarded)\d/;
const RUN = 3;
/** Who holds the three bases, one way and the other: the rules order the squads anew at each change. */
const TAKEN = ["enemy", "enemy", "enemy"] as const;
const HELD = ["friendly", "neutral", "enemy"] as const;
/** Each change as far from the last as two wakes of the Commander are; three times these are more than the list keeps. */
const CHANGES = Array.from({ length: 42 }, (_, at) => (at % 2 === 0 ? TAKEN : HELD));

const lines = (snap: Snap): number =>
  snap.look.controls.filter((name) => new RegExp(LINE).test(name)).length;

/** How many rounds each line of rule rounds says it stands for. */
const counted = (snap: Snap): ReadonlyArray<number> =>
  snap.look.controls.flatMap((name) => {
    const count = /^(\d+) rule rounds · /.exec(name)?.[1];
    return count === undefined ? [] : [Number(count)];
  });

/** How many decisions the Decisions tab says the list has ("Decisions 12", "Decisions 100+"); `null` when it is not there. */
const listed = (snap: Snap): number | null => {
  const count = snap.look.controls.flatMap((name) => /^Decisions (\d+)\+?$/.exec(name)?.[1] ?? []);
  return count[0] === undefined ? null : Number(count[0]);
};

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
  state: () => ({ opened: false, pressed: false, changes: 0 }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) {
      return [
        choice<Act>({ op: "start", seat: "squads", long: false }),
        choice<Act>({ op: "start", seat: "squads", long: true }),
        choice<Act>({ op: "start", seat: "native", long: false }),
      ];
    }
    if (w.state.changes > 0) return [choice<Act>({ op: "changes" })];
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
      if (action.long) {
        w.state.changes = 3;
        tab.send({ as: "companies", count: 1 });
      }
    } else if (action.op === "changes") {
      w.state.changes -= 1;
      tab.send({ as: "holders-in-turn", turns: CHANGES, everyMs: 250 });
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
      w.state.pressed = true;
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
    const all = listed(snap);
    if (snap.summary?.hq_mode !== true && all !== null) {
      const want = all < RUN ? [] : [all];
      assert(
        counted(snap).join() === want.join(),
        "rounds-are-one-line",
        `the list has ${all} rule rounds, and the lines that count them say ${counted(snap).join(", ") || "nothing: there is none"}: ${look.controls.join(" | ")}`,
      );
    }
    if (w.state.opened) {
      assert(
        row >= RUN && (all === null || row === all),
        "rounds-are-one-line",
        `the line of rule rounds is open and ${row} of ${all ?? "?"} rounds are listed: ${look.controls.join(" | ")}`,
      );
    } else {
      assert(
        row < RUN,
        "rounds-are-one-line",
        `${row} rule rounds stand in a row, each on its own: ${look.controls.join(" | ")}`,
      );
    }
    if (w.state.pressed && lines(snap) > 0) {
      assert(
        look.focus !== null && new RegExp(LINE).test(look.focus),
        "the-line-keeps-the-keyboard",
        `the owner pressed the line of rule rounds, and the keyboard is on ${look.focus ?? "nothing"}: ${look.controls.filter((name) => new RegExp(LINE).test(name)).join(" | ")}`,
      );
    }
  },
});
