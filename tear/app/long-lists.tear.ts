// Pass 1. A mission with more commands than a session's list holds
// (`apps/stavka/README.md`, the war room), in the built client over the built
// Workers (`../support/owner-tab.ts`): the game collects an order for each of
// 64 new squads at a time, and the owner reads back to the first of them.
//
// - lists-what-was-sent: the Commands tab shows commands the game received,
//   the newest ones at first; each `Older commands` goes on where the page
//   before ended, and at the end every command of the mission has been shown.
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
  /** The decision behind the last command of the page. */
  | { readonly op: "decision" };

interface State {
  tab: string;
  /** How many commands each page before the open one held. */
  before: number[];
  /** The decision asked for, until it is checked. */
  wanted: string | null;
}

const page = ownerTabHost("{session}", 3, { RULE_INTERVAL_SECONDS: "0.1" });

const number = (id: string): number => Number(id.slice(id.indexOf("-") + 1));
const newestFirst = (ids: Iterable<string>): string[] =>
  [...ids].sort((a, b) => number(b) - number(a));
const shownOn = (snap: Snap): string[] =>
  newestFirst(new Set([...snap.look.text.matchAll(/c\d+-\d+(?= · )/g)].map(([id]) => id)));
const lastDecision = (snap: Snap): string | undefined =>
  snap.look.controls.filter((name) => /^decision d\d+-\d+$/.test(name)).at(-1);

export default test<Act, State, { page: typeof page }>({
  id: "app-long-lists",
  maxSteps: 9,
  hosts: { page },
  state: () => ({ tab: "Decisions", before: [], wanted: null }),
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
      for (let at = 0; at < action.count; at += 1) tab.send({ as: "company" });
      return;
    }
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
    if (action.to === "Older") state.before = [...state.before, shownOn(snap).length];
    tab.send({ as: "press", name: `${action.to} commands` });
  },
  check(w) {
    const { state } = w;
    const snap = w.snapshots.page;
    const { look, commands } = snap;
    if (state.wanted !== null) {
      expect(
        { open: look.text.includes(`Decision${state.wanted}Started`), focus: look.focus !== null },
        "opens-what-it-names",
      ).toEqual({ open: true, focus: true });
      return;
    }
    if (state.tab !== "Commands") return;
    const shown = shownOn(snap);
    const all = newestFirst(commands);
    const before = state.before.reduce((sum, count) => sum + count, 0);
    expect(shown, "lists-what-was-sent").toEqual(all.slice(before, before + shown.length));
    const left = all.length - before - shown.length;
    expect(
      {
        said: look.text.includes("Older commands are not listed"),
        older: look.controls.includes("Older commands"),
      },
      "cut-is-said",
    ).toEqual({ said: before === 0 && left > 0, older: left > 0 });
  },
});
