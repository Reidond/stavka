// Pass 1. A mission with more commands than a session's list holds
// (`apps/stavka/README.md`, the war room), in the built client over the built
// Workers (`../support/owner-tab.ts`): the game collects an order for each of
// 64 new squads at a time, and the owner reads back to the first of them. The
// game may answer a command while the owner has an older page open.
//
// - lists-what-was-sent: the Commands tab shows commands the game received,
//   the newest ones at first; each `Older commands` goes on where the page
//   before ended, and at the end every command of the mission has been shown.
// - answer-is-shown: a command the game has answered says so, also on an older
//   page that was open when the answer came, and still when the newest list
//   has gone on without it, or the owner was in another tab meanwhile. The
//   page keeps its commands in their places, unless more were answered unseen
//   than the newest list holds.
// - cut-is-said: when commands of the mission are missing from the newest
//   page, it says so, and there is a way to older ones; the last page has none.
// - opens-what-it-names: a command's decision opens in the Decisions tab, with
//   the keyboard on it, however old it is.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "companies"; readonly count: number }
  | { readonly op: "tab"; readonly name: "Commands" | "Decisions" }
  | { readonly op: "turn"; readonly to: "Older" | "Newer" | "Newest" }
  /**
   * The game accepts the first or the last command of the open older page, or
   * as many as the newest list holds, which push all others out of it.
   */
  | { readonly op: "answer"; readonly which: "first" | "last" | "many" }
  /** The first command of the open older page and then as many others, while the owner is in another tab. */
  | { readonly op: "unseen" }
  /** The decision behind the last command of the page. */
  | { readonly op: "decision" };

/** A page of commands as it was when the owner turned to it. */
interface Page {
  readonly ids: ReadonlyArray<string>;
  /** When its last command had changed last: the next page has what is older. */
  readonly end: number;
  readonly older: boolean;
}

interface State {
  tab: string;
  /** The `end` of each page before the open one. */
  before: number[];
  /** The open older page, while the mission goes on under it. */
  kept: Page | null;
  answered: string[];
  /** The decision asked for, until it is checked. */
  wanted: string | null;
}

/** How many commands the newest list holds (`packages/commander-api/README.md`). */
const LISTED = 200;
/**
 * How many the game answers in one tick. On a slow machine the Commander sends
 * up to 64 orders without an answer for 15 s again with the reply, and the
 * newest list has to hold all that changed between two reads of the page.
 */
const AT_ONCE = 100;

const page = ownerTabHost("{session}", 3, { RULE_INTERVAL_SECONDS: "0.1" });

/** Every command, the one that changed last first, with when that was. */
const log = (snap: Snap): ReadonlyArray<readonly [id: string, at: number]> =>
  [...new Map(snap.commands.map((id, at) => [id, at]))].sort(([, a], [, b]) => b - a);
const shownOn = (snap: Snap): string[] =>
  [...snap.look.text.matchAll(/c\d+-\d+(?= · )/g)].map(([id]) => id);
const saysAnswered = (snap: Snap, id: string): boolean =>
  snap.look.text.includes(`Addon answered accepted${id} · `);
/** What the open page has to show; how many commands a page holds is up to the app. */
const pageOf = (
  snap: Snap,
  { before, kept }: { readonly before: ReadonlyArray<number>; readonly kept: Page | null },
): Page => {
  if (kept !== null) return kept;
  const start = before.at(-1) ?? Number.POSITIVE_INFINITY;
  const all = log(snap).filter(([, at]) => at < start);
  const rows = all.slice(0, shownOn(snap).length);
  return {
    ids: rows.map(([id]) => id),
    end: rows.at(-1)?.[1] ?? 0,
    older: all.length > rows.length,
  };
};
const lastDecision = (snap: Snap): string | undefined =>
  snap.look.controls.filter((name) => /^decision d\d+-\d+$/.test(name)).at(-1);

export default test<Act, State, { page: typeof page }>({
  id: "app-long-lists",
  maxSteps: 9,
  hosts: { page },
  state: () => ({
    tab: "Decisions",
    before: [],
    kept: null,
    answered: [],
    wanted: null,
  }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    const controls = snap?.look.controls ?? [];
    if (snap === undefined || snap.epoch === 0) {
      return [
        choice<Act>({ op: "companies", count: 1 }),
        choice<Act>({ op: "companies", count: 5 }, 3),
      ];
    }
    if (w.state.tab !== "Commands") return [choice<Act>({ op: "tab", name: "Commands" })];
    return [
      ...(w.state.before.length === 0
        ? []
        : [
            ...(["first", "last", "many"] as const).map((which) =>
              choice<Act>({ op: "answer", which }, 2),
            ),
            choice<Act>({ op: "unseen" }, 2),
          ]),
      ...(["Older", "Newer", "Newest"] as const)
        .filter((to) => controls.includes(`${to} commands`))
        .map((to) => choice<Act>({ op: "turn", to }, to === "Older" ? 6 : 1)),
      ...(lastDecision(snap) === undefined ? [] : [choice<Act>({ op: "decision" }, 2)]),
      choice<Act>({ op: "tab", name: "Decisions" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { page: tab } = w.hosts;
    const snap = w.snapshots.page as Snap;
    state.wanted = null;
    if (action.op === "companies") {
      tab.send({ as: "mission", seat: "squads" });
      // One call: Tear's limit for a step covers all its calls, and each of
      // them waits for the page.
      return void tab.send({ as: "companies", count: action.count });
    }
    const open = pageOf(snap, state);
    const waits = (id: string): boolean => !state.answered.includes(id);
    const left = open.ids.filter(waits);
    if (action.op === "unseen") {
      const [first] = left;
      const others = log(snap)
        .map(([id]) => id)
        .filter((id) => waits(id) && id !== first)
        .slice(0, LISTED);
      if (first === undefined || others.length < LISTED) return;
      state.kept = null;
      state.answered = [...state.answered, first, ...others];
      return void tab.send({ as: "accept-unseen", ticks: [[first], others.reverse()] });
    }
    if (action.op === "answer") {
      const commands = {
        first: left.slice(0, 1),
        last: left.slice(-1),
        many: log(snap)
          .map(([id]) => id)
          .filter(waits)
          .slice(0, LISTED),
      }[action.which];
      if (commands.length === 0) return;
      state.kept = open;
      state.answered = [...state.answered, ...commands];
      for (let at = 0; at < commands.length; at += AT_ONCE) {
        tab.send({ as: "accept", commands: commands.slice(at, at + AT_ONCE) });
      }
      return;
    }
    state.kept = null;
    if (action.op === "tab") {
      state.tab = action.name;
      const name = snap.look.controls.find((each) => each.startsWith(`${action.name} `));
      return void tab.send({ as: "press", name: name ?? action.name });
    }
    if (action.op === "decision") {
      const name = lastDecision(snap) ?? "";
      state.wanted = name.slice("decision ".length);
      state.tab = "Decisions";
      return void tab.send({ as: "press", name });
    }
    if (action.to === "Newest") state.before = [];
    if (action.to === "Newer") state.before = state.before.slice(0, -1);
    if (action.to === "Older") state.before = [...state.before, open.end];
    tab.send({ as: "press", name: `${action.to} commands` });
  },
  check(w) {
    const { state } = w;
    const snap = w.snapshots.page;
    const { look } = snap;
    if (state.wanted !== null) {
      expect(
        { open: look.text.includes(`Decision${state.wanted}Started`), focus: look.focus !== null },
        "opens-what-it-names",
      ).toEqual({ open: true, focus: true });
      return;
    }
    if (state.tab !== "Commands") return;
    const shown = shownOn(snap);
    const { ids, older } = pageOf(snap, state);
    expect(shown, "lists-what-was-sent").toEqual([...ids]);
    expect(
      shown.filter((id) => state.answered.includes(id) && !saysAnswered(snap, id)),
      "answer-is-shown",
    ).toEqual([]);
    expect(
      {
        said: look.text.includes("Older commands are not listed"),
        older: look.controls.includes("Older commands"),
      },
      "cut-is-said",
    ).toEqual({ said: state.before.length === 0 && older, older });
  },
});
