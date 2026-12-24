// Pass 1. A war room that is opened on a mission that is over
// (`apps/stavka/README.md`, the war room), in the built client over the built
// Workers (`../support/owner-tab.ts`). Such a mission is there to be read, so
// the page opens on its debrief; one that ends under the owner's eyes changes
// nothing they were looking at.
//
// - ended-opens-on-debrief: a war room opened on an ended mission has the
//   Debrief tab in front, no map and no list of decisions; it offers the map
//   instead.
// - the-map-is-kept: a map that is shown stays: through the end of the
//   mission, and once the owner asked for it or a new mission began.
// - the-tab-is-kept: the tab in front is the one the room opened on or the
//   owner pressed last: the end of a mission, the start of the next and the
//   map do not change it.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start" }
  | { readonly op: "ends" }
  /** The owner goes to the list of sessions, and back into the war room of the ended mission. */
  | { readonly op: "list" }
  | { readonly op: "room" }
  | { readonly op: "show" }
  /** The owner presses another tab. */
  | { readonly op: "tab"; readonly tab: (typeof TABS)[number] };

interface State {
  /** Whether this war room shows the map: the page cannot say how it was opened. */
  map: boolean;
  /** The tab that is in front, by the first word of its name, and whether the owner pressed it: the page cannot say who put it there. */
  tab: string;
  pressed: boolean;
  /** The session the owner left for the list, which shows those of every run. */
  session: string;
}

const page = ownerTabHost("{session}", 3);

const SHOW = "Show the map";
/** Three of the war room's tabs, by the first word of their names ("Decisions 12", "Commands 3", "Debrief"). */
const TABS = ["Decisions", "Commands", "Debrief"] as const;
/** The first word of the name of the tab in front. */
const front = (snap: Snap): string => /^\S+/.exec(snap.look.tab ?? "")?.[0] ?? "none";
/** The map's own legend. */
const MAP = /Grid \d+ m/;
/** The Decisions tab's choice of decider, which only that tab has. */
const DECISIONS = "Everything";
/** The session of a war room's address. */
const sessionOf = (path: string) => path.split("/")[2] ?? "";

export default test<Act, State, { page: typeof page }>({
  id: "app-ended-read",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ map: true, tab: "Decisions", pressed: false, session: "" }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) return [choice<Act>({ op: "start" })];
    const ended = snap.summary?.mission_ended === true;
    if (!snap.look.path.startsWith("/sessions/")) return [choice<Act>({ op: "room" })];
    return [
      ...(ended
        ? [choice<Act>({ op: "list" }, 2), choice<Act>({ op: "start" }, 2)]
        : [choice<Act>({ op: "ends" }, 3)]),
      ...(snap.look.controls.includes(SHOW) ? [choice<Act>({ op: "show" }, 2)] : []),
      ...TABS.filter((tab) => tab !== w.state.tab).map((tab) => choice<Act>({ op: "tab", tab })),
    ];
  },
  act(w, action) {
    const { page: tab } = w.hosts;
    const snap = w.snapshots.page as Snap | undefined;
    switch (action.op) {
      case "start":
        w.state.map = true;
        return void tab.send({ as: "mission", seat: "squads" });
      case "ends":
        return void tab.send({ as: "mission-ends" });
      case "list":
        w.state.session = sessionOf(snap?.look.path ?? "");
        return void tab.send({ as: "press", name: "Sessions" });
      case "room":
        w.state.map = false;
        w.state.tab = "Debrief";
        w.state.pressed = false;
        // Its row among the earlier ones, by its id.
        tab.send({ as: "press", name: String.raw`^${w.state.session}(?!\d)`, like: true });
        return void tab.send({ as: "shows", text: "Forget session" });
      case "show":
        w.state.map = true;
        return void tab.send({ as: "press", name: SHOW });
      case "tab":
        w.state.tab = action.tab;
        w.state.pressed = true;
        return void tab.send({ as: "press", name: String.raw`^${action.tab}( \d|$)`, like: true });
    }
  },
  check(w) {
    const snap = w.snapshots.page;
    const { look, epoch } = snap;
    if (epoch === 0 || !look.path.startsWith("/sessions/") || look.dialog !== null) return;
    const shown = MAP.test(look.text);
    if (w.state.map) {
      assert(shown, "the-map-is-kept", `the map was shown and is gone: ${look.text}`);
    } else {
      assert(
        !shown && look.controls.includes(SHOW),
        "ended-opens-on-debrief",
        `the war room was opened on an ended mission and shows: ${look.controls.join(" | ")}`,
      );
    }
    assert(
      front(snap) === w.state.tab &&
        (w.state.tab === "Decisions" || !look.controls.includes(DECISIONS)),
      // The tab a room of an ended mission opens on is the room's doing; kept from then on.
      w.state.tab === "Debrief" && !w.state.pressed ? "ended-opens-on-debrief" : "the-tab-is-kept",
      `${w.state.tab} should be in front, and it is ${front(snap)}: ${look.controls.join(" | ")}`,
    );
  },
});
