// Pass 1. A war room that is opened on a mission that is over
// (`apps/stavka/README.md`, the war room), in the built client over the built
// Workers (`../support/owner-tab.ts`). Such a mission is there to be read, so
// the page opens on its debrief; one that ends under the owner's eyes changes
// nothing they were looking at.
//
// - ended-opens-on-debrief: a war room opened on an ended mission has no map
//   and no list of decisions in front; it offers the map instead.
// - the-map-is-kept: a map that is shown stays: through the end of the
//   mission, and once the owner asked for it or a new mission began.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start" }
  | { readonly op: "ends" }
  /** The owner goes to the list of sessions, and back into the war room of the ended mission. */
  | { readonly op: "list" }
  | { readonly op: "room" }
  | { readonly op: "show" };

interface State {
  /** Whether this war room shows the map: the page cannot say how it was opened. */
  map: boolean;
  /** The session the owner left for the list, which shows those of every run. */
  session: string;
}

const page = ownerTabHost("{session}", 3);

const SHOW = "Show the map";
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
  state: () => ({ map: true, session: "" }),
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
        // Its row among the earlier ones, by its id.
        tab.send({ as: "press", name: String.raw`^${w.state.session}(?!\d)`, like: true });
        return void tab.send({ as: "shows", text: "Forget session" });
      case "show":
        w.state.map = true;
        return void tab.send({ as: "press", name: SHOW });
    }
  },
  check(w) {
    const { look, epoch } = w.snapshots.page;
    if (epoch === 0 || !look.path.startsWith("/sessions/") || look.dialog !== null) return;
    const shown = MAP.test(look.text);
    if (w.state.map) {
      assert(shown, "the-map-is-kept", `the map was shown and is gone: ${look.text}`);
    } else {
      assert(
        !shown && look.controls.includes(SHOW) && !look.controls.includes(DECISIONS),
        "ended-opens-on-debrief",
        `the war room was opened on an ended mission and shows: ${look.controls.join(" | ")}`,
      );
    }
  },
});
