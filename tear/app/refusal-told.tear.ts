// Pass 1. The addon stops for good when a game call is refused, but for a tick
// the app could not read, which it builds again. Its log is on the game host:
// the owner's pages say which of the two it is, and what to do
// (`apps/stavka/README.md`).
//
// - refusal-is-told: after a refused call the war room and the list of sessions
//   say that the game was refused, with the status, and to restart the server:
//   at once when the addon has stopped, and else only if nothing changes.
// - refused-is-not-in-control: nor do they say that the commander commands it.
// - accepted-again-is-told: after a tick that is accepted, or in a new mission,
//   nothing of it is left.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Snap } from "../support/owner-tab.ts";

/** What was refused, by whom: the addon stops on each but the app's refusal of a tick. */
type Refused = "tick by app" | "tick by commander" | "connect by app";

type Act =
  | { readonly op: "start" }
  | { readonly op: "refused"; readonly what: Refused }
  | { readonly op: "tick" }
  /** The owner goes to the list of sessions, and back. */
  | { readonly op: "list" }
  | { readonly op: "room" };

const page = ownerTabHost("{session}", 3);
const TOLD = ["The game was refused", "The game was last refused at", "HTTP 400"];
const STOPPED = ["The addon stops on that", "Restart the game server"];
const TRIES = ["builds the tick again by itself", "within a few minutes, restart the game server"];
const ALL = [...TOLD, ...STOPPED, ...TRIES];
/** What the war room and the list say of a game the rule commander commands. */
const COMMANDS = ["The rule commander commands", "In controlRules"];

export default test<Act, { refused: Refused | null }, { page: typeof page }>({
  id: "app-refusal-told",
  maxSteps: 7,
  hosts: { page },
  state: () => ({ refused: null }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) return [choice<Act>({ op: "start" })];
    const inRoom = snap.look.path.startsWith("/sessions/");
    return [
      ...(["tick by app", "tick by commander", "connect by app"] as const).map((what) =>
        choice<Act>({ op: "refused", what }, w.state.refused === null ? 2 : 1),
      ),
      choice<Act>({ op: inRoom ? "list" : "room" }, 2),
      ...(inRoom ? [choice<Act>({ op: "tick" }, 2), choice<Act>({ op: "start" })] : []),
    ];
  },
  act(w, action) {
    const { page: tab } = w.hosts;
    switch (action.op) {
      case "start":
        w.state.refused = null;
        return void tab.send({ as: "mission", seat: "squads" });
      case "refused":
        w.state.refused = action.what;
        return void tab.send({
          as: "refused",
          call: action.what === "connect by app" ? "connect" : "tick",
          by: action.what === "tick by commander" ? "commander" : "app",
        });
      case "tick":
        w.state.refused = null;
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
    const { refused } = w.state;
    const told = ALL.filter((each) => text.includes(each));
    if (refused === null) return expect(told, "accepted-again-is-told").toEqual([]);
    expect(told, "refusal-is-told").toEqual([
      ...TOLD,
      ...(refused === "tick by app" ? TRIES : STOPPED),
    ]);
    expect(
      COMMANDS.filter((each) => text.includes(each)),
      "refused-is-not-in-control",
    ).toEqual([]);
  },
});
