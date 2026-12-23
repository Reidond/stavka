// Pass 1. The war room by keyboard (`apps/stavka/README.md`, "Actions on a
// mission"): a control that is gone once it has done its work, such as
// `Revoke AI` or `End mission`, does not take the keyboard with it. The tab
// is the built client in happy-dom (`../support/owner-tab.ts`).
//
// - focus-stays: from the first control the owner pressed on, the focus is on
//   something of the page, in a dialog or out of it. With no focus the next
//   Tab starts at the top of the page, and a screen reader says nothing.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Seat, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start"; readonly seat: Seat }
  | { readonly op: "grant" }
  | { readonly op: "press"; readonly name: string };

const page = ownerTabHost("{session}", 3);

/** Each opens a dialog, or acts at once and gives its place to another. */
const ACTIONS = [
  "Revoke AI",
  "End mission",
  "Switch to rules",
  "Switch to LLM",
  "Grant AI",
  "Renew grant",
];

/** What confirms each dialog. */
const CONFIRMS = ["Revoke AI", "End mission and write the debrief", "Switch to rules", "Grant"];

export default test<Act, { pressed: boolean }, { page: typeof page }>({
  id: "app-focus-kept",
  maxSteps: 9,
  hosts: { page },
  state: () => ({ pressed: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) {
      return (["squads", "native"] as const).map((seat) => choice<Act>({ op: "start", seat }));
    }
    const { dialog, controls } = snap.look;
    const there = (names: ReadonlyArray<string>) => names.filter((name) => controls.includes(name));
    if (dialog !== null) {
      return [
        ...there(CONFIRMS).map((name) => choice<Act>({ op: "press", name }, 4)),
        choice<Act>({ op: "press", name: "Cancel" }),
      ];
    }
    const ended = snap.summary?.mission_ended === true;
    return [
      ...there(ACTIONS).map((name) =>
        choice<Act>({ op: "press", name }, name.includes("rant") ? 1 : 3),
      ),
      ...(snap.summary?.grant === null && !ended ? [choice<Act>({ op: "grant" }, 6)] : []),
    ];
  },
  act(w, action) {
    if (action.op === "start") return void w.hosts.page.send({ as: "mission", seat: action.seat });
    if (action.op === "grant") return void w.hosts.page.send({ as: "grant" });
    w.state.pressed = true;
    w.hosts.page.send({ as: "press", name: action.name });
  },
  check(w) {
    const { look } = w.snapshots.page;
    if (!w.state.pressed || look.focus !== null) return;
    knownBug("focus-goes-with-the-control", {
      issue: "https://github.com/Reidond/stavka/issues/191",
    });
    assert(false, "focus-stays", `nothing has the focus; the page has ${look.controls.join(", ")}`);
  },
});
