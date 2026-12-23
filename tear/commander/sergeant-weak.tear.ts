// Pass 1. "A squad at or below half strength is not sent against an objective
// with known defenders, nor by its sergeant at an enemy within 300 m of one"
// (`PRODUCT.md` section 5.3). The squad here fought for the airport and the
// general pulls it back to the headquarters; its standing order still lets the
// sergeant press, and every sergeant wants to. At half strength the withdrawal
// stands. A squad that is still strong may press: that is what the standing
// order is for.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  type Detail,
  fullTick,
  group,
  OBJECTIVES,
  type Receipt,
  type Vector3,
} from "../support/wire.ts";
import { contact } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { script } from "./scripted.ts";

type Act =
  /** The provider's answers for the whole trial: the first action of every trial. */
  | { readonly op: "script" }
  /** What is left of the squad's six soldiers, for the whole trial. */
  | { readonly op: "tick"; readonly soldiers: number }
  | { readonly op: "grant" };

interface State {
  game: Game;
  scripted: boolean;
  granted: boolean;
  soldiers: number | null;
  /** Ticks with the enemy in sight since the grant. */
  fought: number;
  /** Commands the game received and has not accepted yet. */
  unaccepted: string[];
}

const [HQ, AIRPORT] = OBJECTIVES;
const from = (place: Vector3, east: number): Vector3 => [place[0] + east, place[1], place[2]];
/** Three defenders of the airport, 200 m from it and 100 m from the squad. */
const DEFENDERS = [0, 1, 2].map((index) =>
  contact(`e${index}`, "g-alpha", from(AIRPORT.position, 200 + index)),
);

const WITHDRAW = {
  intent: "Pull the squad back.",
  orders: [{ action: "defend", group_id: "g-alpha", objective_id: HQ.id, intent: "Come back." }],
  standing_orders: [
    {
      group_id: "g-alpha",
      allowed: ["press", "hold", "fall_back"],
      anchor_objective_id: AIRPORT.id,
      leash_m: 500,
    },
  ],
};

// A sergeant round with every tick; the other intervals are the defaults.
const stack = stavkaHost({ SERGEANT_ROUND_SECONDS: "0" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeant-weak",
  maxSteps: 7,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    scripted: false,
    granted: false,
    soldiers: null,
    fought: 0,
    unaccepted: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.scripted) return [choice<Act>({ op: "script" })];
    const strengths = state.soldiers === null ? [2, 3, 5] : [state.soldiers];
    const out = strengths.map((soldiers) => choice<Act>({ op: "tick", soldiers }, 2));
    if (state.game.acked !== null && !state.granted) out.push(choice<Act>({ op: "grant" }, 8));
    return out;
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "script":
        state.scripted = true;
        return send({ as: "wait", ms: 0, provider: script(WITHDRAW, "press") });
      case "grant":
        state.granted = true;
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: { mission_epoch: state.game.epoch, request_budget: 40, expires_in_ms: 600_000 },
        });
      case "tick": {
        state.soldiers = action.soldiers;
        if (state.granted) state.fought += 1;
        const tickId = state.game.next;
        state.game.next += 1;
        const receipts: Receipt[] = state.unaccepted.map((id) => ({
          command_id: id,
          status: "accepted",
        }));
        state.unaccepted = [];
        const squad = {
          ...group("g-alpha"),
          position: from(AIRPORT.position, 300),
          strength: { current: action.soldiers, max: 6 },
          status: "engaged" as const,
        };
        const body = fullTick({ epoch: state.game.epoch, tickId, groups: [squad], receipts });
        const snapshot = { ...body.snapshot, known_enemies: DEFENDERS };
        return send({ as: "game", call: "tick", body: { ...body, snapshot } });
      }
    }
  },
  reply(w, sent, answer) {
    const { state } = w;
    const answered = acknowledged(
      state.game,
      sent.action as Call,
      answer as { status: number; body: unknown },
    );
    for (const command of answered?.commands ?? []) state.unaccepted.push(command.command_id);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.soldiers === null) return;
    // A sergeant's decision is listed as "press" only when its order was taken. The
    // order itself may be gone again: the general's withdrawal takes its place while
    // it waits to leave.
    const pressed = detail.decisions.filter(
      (entry) => entry.actor === "sergeant" && entry.intent === "press",
    );
    if (state.soldiers <= 3) {
      assert(
        pressed.length === 0,
        "a-weak-squad-is-not-turned-round",
        `${pressed.map((entry) => entry.id).join(", ")} sends ${state.soldiers} soldiers of 6 at the airport's defenders`,
      );
    } else {
      // A sergeant round fits in three ticks of a fight.
      assert(
        state.fought < 3 || pressed.length > 0,
        "a-strong-squad-may-press",
        `after ${state.fought} ticks in a fight no sergeant pressed: ${JSON.stringify(detail.decisions.map((entry) => [entry.actor, entry.intent]))}`,
      );
    }
  },
});
