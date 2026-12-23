// Pass 1. The addon stops for good when a game call is refused, and its log is
// on the game host: the owner's pages say it, and what to do
// (`apps/stavka/README.md`).
//
// - refusal-is-told: after a refused tick the war room and the list of sessions
//   say that the game was refused, with the status, and to restart the server.
// - refused-is-not-in-control: nor do they say that the commander commands it.
// - accepted-again-is-told: after a tick that is accepted, or in a new mission,
//   nothing of it is left.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start" }
  | { readonly op: "refused" }
  | { readonly op: "tick" }
  /** The owner goes to the list of sessions, and back. */
  | { readonly op: "list" }
  | { readonly op: "room" };

const page = ownerTabHost("{session}", 3);
const TOLD = ["The game was refused at", "HTTP 400", "Restart the game server"];
/** What the war room and the list say of a game the rule commander commands. */
const COMMANDS = ["The rule commander commands", "In controlRules"];

export default test<Act, { refused: boolean }, { page: typeof page }>({
  id: "app-refusal-told",
  maxSteps: 7,
  hosts: { page },
  state: () => ({ refused: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) return [choice<Act>({ op: "start" })];
    const inRoom = snap.look.path.startsWith("/sessions/");
    return [
      choice<Act>({ op: "refused" }, w.state.refused ? 1 : 4),
      choice<Act>({ op: inRoom ? "list" : "room" }, 2),
      ...(inRoom ? [choice<Act>({ op: "tick" }, 2), choice<Act>({ op: "start" })] : []),
    ];
  },
  act(w, action) {
    const { page: tab } = w.hosts;
    switch (action.op) {
      case "start":
        w.state.refused = false;
        return void tab.send({ as: "mission", seat: "squads" });
      case "refused":
        w.state.refused = true;
        return void tab.send({ as: "refused" });
      case "tick":
        w.state.refused = false;
        return void tab.send({ as: "accept", commands: [] });
      case "list":
        tab.send({ as: "press", name: "Sessions" });
        return void tab.send({ as: "shows", text: "Live sessions" });
      case "room":
        tab.send({ as: "press", name: "Open war room" });
        return void tab.send({ as: "shows", text: "on the roster" });
    }
  },
  check(w) {
    const { look, epoch } = w.snapshots.page;
    if (epoch === 0) return;
    const { text } = look;
    const told = TOLD.filter((each) => text.includes(each));
    if (!w.state.refused) return expect(told, "accepted-again-is-told").toEqual([]);
    expect(told, "refusal-is-told").toEqual(TOLD);
    expect(
      COMMANDS.filter((each) => text.includes(each)),
      "refused-is-not-in-control",
    ).toEqual([]);
  },
});
