// Pass 1. What the war room says of the game's commander seat and of the
// players (`mods/Stavka/README.md`, "When the seat goes back to the game" and
// "What it reads"), in the built client over the built Workers
// (`../support/owner-tab.ts`). A Commander whose model does not answer lends
// the seat to the game and takes it again under the same grant; a revoke or a
// switch to rules gives it up for the rest of the mission.
//
// - lent-is-not-lost: while the session is degraded under its grant, nothing
//   says that the seat is gone, or that the rules play a native one.
// - rules-play-squads: of a degraded mission with squads of its own, the page
//   says that the rule commander has it.
// - lost-is-not-open: once the page says that a new grant does not take the
//   seat back, it does not say that the model may select under one.
// - unknown-is-not-zero: the game reports no count of the other side's
//   players, and the page does not say there are none.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Seat, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start"; readonly seat: Seat }
  /** The owner grants AI, to a model that answers or one that refuses every call. */
  | { readonly op: "grant"; readonly model: "answers" | "refuses" }
  | { readonly op: "press"; readonly name: string }
  /** The owner looks up who plays. */
  | { readonly op: "players" };

const page = ownerTabHost("{session}", 3);
const GONE = "a new grant does not take it back";
const RULES = "The rule commander has the session.";

interface State {
  seat: Seat;
  players: boolean;
  granted: boolean;
}

export default test<Act, State, { page: typeof page }>({
  id: "app-seat-told",
  maxSteps: 7,
  hosts: { page },
  state: () => ({ seat: "native", players: false, granted: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) {
      return [
        choice<Act>({ op: "start", seat: "native" }),
        choice<Act>({ op: "start", seat: "squads" }),
      ];
    }
    const { dialog, controls } = snap.look;
    if (dialog !== null) {
      return ["Revoke AI", "Switch to rules", "Cancel"]
        .filter((name) => controls.includes(name))
        .map((name) => choice<Act>({ op: "press", name }, name === "Cancel" ? 1 : 3));
    }
    return [
      ...(snap.summary?.grant === null
        ? [
            // Only the first grant asks the general at once: the next ones wait for its pace.
            ...(w.state.granted ? [] : [choice<Act>({ op: "grant", model: "refuses" }, 5)]),
            choice<Act>({ op: "grant", model: "answers" }),
          ]
        : []),
      ...["Revoke AI", "Switch to rules"]
        .filter((name) => controls.includes(name))
        .map((name) => choice<Act>({ op: "press", name })),
      choice<Act>({ op: "start", seat: w.state.seat }),
      choice<Act>({ op: "players" }),
    ];
  },
  act(w, action) {
    const { page: tab } = w.hosts;
    w.state.players = action.op === "players";
    if (action.op === "start") {
      w.state.seat = action.seat;
      tab.send({ as: "mission", seat: action.seat });
    } else if (action.op === "grant") {
      w.state.granted = true;
      tab.send({ as: "model", refuses: action.model === "refuses" });
      tab.send({ as: "grant" });
      if (action.model === "refuses") tab.send({ as: "shows", text: "Degraded:" });
    } else if (action.op === "press") {
      tab.send({ as: "press", name: action.name });
    } else {
      tab.send({ as: "shows", text: "Players" });
    }
  },
  check(w) {
    const { look, epoch } = w.snapshots.page;
    if (epoch === 0 || look.dialog !== null) return;
    const { text } = look;
    if (text.includes("Degraded: ")) {
      const native = w.state.seat === "native";
      assert(native || text.includes(RULES), "rules-play-squads", "the page names nobody");
      const untrue = [GONE, ...(native ? [RULES] : [])].filter((each) => text.includes(each));
      if (untrue.length > 0) {
        knownBug("a-lent-seat-is-not-lost", {
          issue: "https://github.com/Reidond/stavka/issues/189",
        });
        assert(false, "lent-is-not-lost", `the seat is lent, and the page says: ${untrue}`);
      }
    }
    if (text.includes(GONE) && text.includes("the model may select under a grant")) {
      knownBug("a-lent-seat-is-not-lost", {
        issue: "https://github.com/Reidond/stavka/issues/189",
      });
      assert(
        false,
        "lost-is-not-open",
        "the page says both that the seat is gone and that it is open",
      );
    }
    if (w.state.players && text.includes("friendly, 0 enemy")) {
      knownBug("an-unknown-count-is-not-zero", {
        issue: "https://github.com/Reidond/stavka/issues/190",
      });
      assert(false, "unknown-is-not-zero", "the page counts 0 players of the other side");
    }
  },
});
