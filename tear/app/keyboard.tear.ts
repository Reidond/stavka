// Pass 1. The war room without a mouse (`apps/stavka/README.md`, "Pages"),
// with a company of 64 new squads at a time on the map, on the roster and in
// the lists of decisions and commands. The tab is the built client in
// happy-dom (`../support/owner-tab.ts`), which does for a key what a browser
// does: Tab goes to the next control, Enter presses a button.
//
// - few-stops: Tab gets round the page in a few presses, however many squads,
//   decisions and commands it shows.
// - keys-go-through: Tab finds the map's markers and the roster, and Home, End
//   and the arrow keys go through all of either, one at a time.
// - choice-gives-back: Enter chooses the marker the keyboard is on, `Clear
//   selection` is the next stop, and pressing it leads back to the marker.
// - loss-keeps-place: when the squad the keyboard is on is lost, the keyboard
//   is on another marker, not nowhere.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start" }
  | { readonly op: "company" }
  | { readonly op: "tab"; readonly name: "Commands" | "Decisions" }
  | { readonly op: "walk"; readonly list: "map" | "roster" }
  | { readonly op: "choose" }
  | { readonly op: "lose" };

interface State {
  companies: number;
  /** The list walked through last, until it is checked. */
  walked: ReadonlyArray<string> | null;
  /** The marker chosen and given back last, until it is checked. */
  chosen: string | null;
  lost: boolean;
}

/** The head of the page has about ten controls, and the page a dozen parts. */
const FEW = 30;

const WALK = ["Home", "ArrowDown", "ArrowDown", "End", "ArrowDown", "ArrowUp", "ArrowUp"];

const page = ownerTabHost("{session}", 3, { RULE_INTERVAL_SECONDS: "0.1" });

const markers = (snap: Snap): ReadonlyArray<string> =>
  snap.look.controls.filter((name) => /^(Group|Objective|Contact) /.test(name));
const roster = (snap: Snap): ReadonlyArray<string> =>
  snap.look.controls.filter((name) => /^g-[\w-]+$/.test(name));

/** Where `WALK` leads in a list of these. */
const steps = (names: ReadonlyArray<string>): Array<string | null> => {
  const last = names.length - 1;
  let at = 0;
  return WALK.map((key) => {
    if (key === "Home") at = 0;
    if (key === "End") at = last;
    if (key === "ArrowDown") at = Math.min(at + 1, last);
    if (key === "ArrowUp") at = Math.max(at - 1, 0);
    return names[at] ?? null;
  });
};

export default test<Act, State, { page: typeof page }>({
  id: "app-keyboard",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ companies: 0, walked: null, chosen: null, lost: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) return [choice<Act>({ op: "start" })];
    return [
      ...(w.state.companies < 2 ? [choice<Act>({ op: "company" }, 3)] : []),
      ...(w.state.companies > 0 ? [choice<Act>({ op: "lose" })] : []),
      choice<Act>({ op: "tab", name: "Commands" }),
      choice<Act>({ op: "tab", name: "Decisions" }),
      choice<Act>({ op: "walk", list: "map" }, 2),
      choice<Act>({ op: "walk", list: "roster" }, 2),
      choice<Act>({ op: "choose" }, 2),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { page: tab } = w.hosts;
    const snap = w.snapshots.page as Snap;
    state.walked = null;
    state.chosen = null;
    state.lost = false;
    if (action.op === "start") {
      tab.send({ as: "mission", seat: "squads" });
      // The first snapshot may come a read after the mission itself.
      return void tab.send({ as: "shows", text: "1 on the roster" });
    }
    if (action.op === "company") {
      state.companies += 1;
      return void tab.send({ as: "companies", count: 1 });
    }
    if (action.op === "tab") {
      const name = snap.look.controls.find((each) => each.startsWith(`${action.name} `));
      return void tab.send({ as: "press", name: name ?? action.name });
    }
    if (action.op === "walk") {
      state.walked = action.list === "map" ? markers(snap) : roster(snap);
      return void tab.send({ as: "keys", to: state.walked, keys: WALK });
    }
    // The last marker is a squad's, and of a company one that `losses` takes.
    const to = markers(snap);
    if (action.op === "choose") {
      state.chosen = to.at(-1) ?? "";
      return void tab.send({ as: "keys", to, keys: ["End", "Enter", "Tab", "Enter"] });
    }
    state.companies = 0;
    state.lost = true;
    tab.send({ as: "keys", to, keys: ["End"] });
    tab.send({ as: "losses" });
  },
  check(w) {
    const { state } = w;
    const { look, walked } = w.snapshots.page;
    assert(
      look.stops.length <= FEW,
      "few-stops",
      `Tab stops ${look.stops.length} times: ${look.stops.join(", ").slice(0, 1500)}`,
    );
    if (state.walked !== null) {
      expect(walked.slice(1), "keys-go-through").toEqual(steps(state.walked));
    }
    if (state.chosen !== null) {
      expect(walked.slice(1), "choice-gives-back").toEqual([
        state.chosen,
        state.chosen,
        "Clear selection",
        state.chosen,
      ]);
    }
    assert(
      !state.lost || (look.focus !== null && markers(w.snapshots.page).includes(look.focus)),
      "loss-keeps-place",
      `the keyboard is on ${look.focus ?? "nothing"}`,
    );
  },
});
