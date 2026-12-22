// Pass 1. The war room's actions on a mission (`apps/stavka/README.md`, "Actions
// on a mission"): what the owner confirms in a dialog is what happens, to the mission
// the dialog was opened for, and an ended mission is not shown as a live one.
//
// The tab is the built client in happy-dom (`../support/owner-tab.ts`); the
// game can start the next mission or end this one while a dialog is open.
//
// - names-the-confirmed-mission: `End mission` and a grant are sent for the
//   mission epoch that was running when their dialog was opened, whatever has
//   started since. The Commander refuses the epoch that is over.
// - seat-given-up-only-confirmed: on a native seat, whose switch to rules
//   cannot be taken back in this mission, no switch is sent before a
//   confirmation in a dialog.
// - ended-claims-no-control: once the mission has ended, the strip says
//   ENDED, the view is not LIVE and nothing offers to switch the mode.
import { assert, choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, ownerTabHost, type Seat, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start"; readonly seat: Seat }
  | { readonly op: "grant" }
  | { readonly op: "open"; readonly dialog: string }
  | { readonly op: "confirm"; readonly button: string }
  | { readonly op: "cancel" }
  | { readonly op: "restart" }
  | { readonly op: "end" };

/** What the owner did; the page forgets which mission a dialog was opened for. */
interface State {
  seat: Seat;
  /** The epoch that was running when the open dialog was opened. */
  asked: number;
  /** For each write that names a mission, the epoch its dialog was opened for. */
  confirmed: number[];
  /** Confirmed switches to rules. */
  switches: number;
}

const page = ownerTabHost("{session}", 3);

const UNCONFIRMED = "https://github.com/Reidond/stavka/issues/118";
const OVER = "https://github.com/Reidond/stavka/issues/121";

/** The buttons that open a dialog, and the one that confirms it there. */
const DIALOGS: Readonly<Record<string, ReadonlyArray<string>>> = {
  "End mission": ["End mission and write the debrief"],
  "Grant AI": ["Grant"],
  "Renew grant": ["Grant"],
  "Switch to rules": ["Switch to rules"],
};

export default test<Act, State, { page: typeof page }>({
  id: "app-mission-dialogs",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ seat: "squads", asked: 0, confirmed: [], switches: 0 }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) {
      return [
        choice<Act>({ op: "start", seat: "squads" }),
        choice<Act>({ op: "start", seat: "native" }),
      ];
    }
    const { dialog, controls } = snap.look;
    if (dialog !== null) {
      const button = Object.values(DIALOGS)
        .flat()
        .find((name) => controls.includes(name));
      return [
        ...(button === undefined ? [] : [choice<Act>({ op: "confirm", button }, 3)]),
        choice<Act>({ op: "restart" }, snap.epoch === w.state.asked ? 3 : 1),
        choice<Act>({ op: "cancel" }),
      ];
    }
    return [
      ...Object.keys(DIALOGS)
        .filter((name) => controls.includes(name))
        .map((name) => choice<Act>({ op: "open", dialog: name }, 4)),
      ...(snap.summary?.grant === null && !snap.summary.mission_ended
        ? [choice<Act>({ op: "grant" }, 4)]
        : []),
      ...(snap.summary?.mission_ended === true ? [] : [choice<Act>({ op: "end" })]),
      choice<Act>({ op: "restart" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.page.send(call);
    };
    switch (action.op) {
      case "start":
        state.seat = action.seat;
        return send({ as: "mission", seat: action.seat });
      case "restart":
        return send({ as: "mission", seat: state.seat });
      case "end":
        return send({ as: "mission-ends" });
      case "grant":
        return send({ as: "grant" });
      case "cancel":
        return send({ as: "press", name: "Cancel" });
      case "open":
        state.asked = (w.snapshots.page as Snap).epoch;
        return send({ as: "press", name: action.dialog });
      case "confirm":
        if (action.button === "Switch to rules") state.switches += 1;
        else state.confirmed.push(state.asked);
        return send({ as: "press", name: action.button });
    }
  },
  check(w) {
    const { look, writes, summary } = w.snapshots.page;
    const { seat, confirmed, switches } = w.state;
    const missions = writes
      .filter((write) => /\/(grant|end)$/.test(write.path))
      .map((write) => (write.body as { mission_epoch: number }).mission_epoch);
    if (missions.some((epoch, at) => epoch > (confirmed[at] ?? epoch))) {
      knownBug("confirms-the-next-mission", { issue: UNCONFIRMED });
    }
    expect(missions, "names-the-confirmed-mission").toEqual(confirmed.slice(0, missions.length));
    if (seat === "native") {
      const sent = writes.filter((write) => write.path.endsWith("/mode")).length;
      if (sent > switches) knownBug("seat-given-up-unasked", { issue: UNCONFIRMED });
      assert(
        sent <= switches,
        "seat-given-up-only-confirmed",
        `${sent} switch(es) to rules were sent and ${switches} confirmed`,
      );
    }
    if (summary?.mission_ended === true && look.text.includes("Mission ended")) {
      if (seat === "squads" && look.control?.startsWith("ENDED") !== true) {
        knownBug("ended-squads-in-control", { issue: OVER });
      }
      assert(
        look.control?.startsWith("ENDED") === true && look.view?.startsWith("LIVE") === false,
        "ended-claims-no-control",
        `the mission has ended, and the strip says "${look.control}", its view "${look.view}"`,
      );
      expect(
        look.controls.filter((name) => name.startsWith("Switch to")),
        "ended-claims-no-control",
      ).toEqual([]);
    }
  },
});
