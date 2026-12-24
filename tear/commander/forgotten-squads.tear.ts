// Pass 1. The owner forgets a session whose game went on without a word for a
// while. The game comes back in the same mission epoch, and "it knows the
// squads that its own spawns of that epoch raised" (`packages/commander-api/README.md`,
// "`forgetSession`"). With the cap full of them, worn, one goes for a new one as
// before (`PRODUCT.md` section 5.3, "A spent squad makes room for a new one").
// A squad the mission put there is never sent away.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, type Snap, stavkaHost } from "../support/host.ts";
import {
  type Command,
  type Detail,
  disconnect,
  group,
  OBJECTIVES,
  type Receipt,
  type Vector3,
} from "../support/wire.ts";
import type { Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { report } from "./standing.ts";

/** The faction holds the headquarters and the farm; the airport cannot be taken. */
const [, AIRPORT, FARM] = OBJECTIVES;
/** So many squads the Commander raises; the mission puts one more there while it is away. */
const RAISED = 2;
const MISSION = "g-mission";

type Act =
  /** The game reports, and has carried out the orders of the last reply. */
  | { readonly op: "tick" }
  /** The game says that it stops. */
  | { readonly op: "leave" }
  | { readonly op: "forget" }
  /** The same game goes on, every squad worn down, the mission's own beside them. */
  | { readonly op: "return" };

interface State {
  game: Game;
  squads: { readonly id: string; readonly position: Vector3 }[];
  arrived: Command[];
  left: boolean;
  forgotten: boolean;
  /** Reports since the game came back. */
  back: number;
  retired: string[];
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-forgotten-squads",
  maxSteps: 16,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    squads: [],
    arrived: [],
    left: false,
    forgotten: false,
    back: 0,
    retired: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.back > 0) return [choice<Act>({ op: "tick" })];
    if (state.left) {
      const return_ = choice<Act>({ op: "return" });
      return state.forgotten ? [return_] : [choice<Act>({ op: "forget" }, 5), return_];
    }
    return [choice<Act>({ op: state.squads.length < RAISED ? "tick" : "leave" })];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    if (action.op === "leave") {
      state.left = true;
      state.arrived = [];
      const body = disconnect(game.epoch, "shutdown");
      w.hosts.stavka.send({ as: "game", call: "disconnect", body });
      return;
    }
    if (action.op === "forget") {
      state.forgotten = true;
      // The game's ticks start again with the session.
      game.next = 0;
      game.acked = null;
      w.hosts.stavka.send({ as: "operator", method: "DELETE", path: "{session}" });
      return;
    }
    const receipts: Receipt[] = [];
    for (const { command_id, type, params } of state.arrived) {
      if (type === "spawn_group") {
        state.squads.push({ id: `g-${command_id}`, position: params["position"] as Vector3 });
        receipts.push({ command_id, status: "completed" });
      } else if (type === "despawn_group") {
        const squad = String(params["group_id"]);
        state.retired.push(squad);
        state.squads = state.squads.filter(({ id }) => id !== squad);
        receipts.push({ command_id, status: "completed" });
      } else receipts.push({ command_id, status: "accepted" });
    }
    state.arrived = [];
    if (action.op === "return")
      state.squads.push({ id: MISSION, position: group(MISSION).position });
    if (action.op === "return" || state.back > 0) state.back += 1;
    // The weakest goes first, so the mission's own would be it.
    const left = (id: string) => (id === MISSION ? 1 : 2);
    const groups = state.squads.map(({ id, position }): Row => ({
      ...group(id),
      position,
      strength: { current: state.back > 0 ? left(id) : 6, max: 6 },
      // The rules raise the next squad once those there have work.
      status: "moving",
    }));
    const cap = state.back > 0 ? RAISED + 1 : RAISED;
    const resources = { manpower: 100, max_active_units: cap };
    const bases = {
      [AIRPORT.id]: { capturable: false },
      [FARM.id]: { status: "friendly" },
    } as const;
    w.hosts.stavka.send(report(game, { groups, receipts, resources }, bases));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    const answered = acknowledged(state.game, call, answer);
    if (answered !== null) state.arrived = [...answered.commands];
  },
  check(w) {
    const { state } = w;
    const detail = (w.snapshots.stavka as Snap | undefined)?.detail as Detail | null | undefined;
    if (detail === null || detail === undefined) return;
    assert(
      !state.retired.includes(MISSION),
      "a-squad-of-the-mission-stays",
      "the mission's own squad was sent away",
    );
    assert(
      state.back < 3 || state.retired.length > 0,
      "a-worn-squad-of-its-own-makes-room",
      `${state.back} reports after the game came back${state.forgotten ? ", its session forgotten," : ""} none of ${state.squads.map(({ id }) => id).join()} was sent away, with ${RAISED + 1} squads allowed`,
    );
  },
});
