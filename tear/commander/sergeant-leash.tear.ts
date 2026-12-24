// Pass 1. A sergeant may hold where its squad stands and may fall back
// (`PRODUCT.md` section 5.2): the default standing order allows both, and the
// leash (400 m from the objective of the squad's order) bounds where a press
// or a flank may lead, not whether the squad may stop or withdraw. The squad
// here was ordered by the general to take the airport and meets the enemy
// 420 m short of it, farther from the airport than the leash; the headquarters
// it would fall back to is farther still from the airport, and farther from
// the squad than the airport is. Its sergeant answers "hold" or "fall back"
// with confidence; the provider's answers are scripted, because a sergeant's
// call is cancelled after 2 s.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { FACTION } from "../support/stack.ts";
import { type Detail, fullTick, type Group, OBJECTIVES, type Receipt } from "../support/wire.ts";
import { type GameEvent, ordered } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { script } from "./scripted.ts";

type Label = "hold" | "fall_back";

type Act =
  /** The provider's answers for the whole trial: the first action of every trial. */
  | { readonly op: "script"; readonly label: Label }
  | { readonly op: "tick"; readonly contact: boolean }
  | { readonly op: "grant" }
  /** The Commander asks its sergeants a second after the news. */
  | { readonly op: "wait" };

interface State {
  game: Game;
  scripted: boolean;
  granted: boolean;
  /** Commands the game received and has not accepted yet. */
  unaccepted: string[];
}

const [HQ, { position: AIRPORT }] = OBJECTIVES;

/** One squad on its way to the airport, 420 m west of it, in a fight. */
const SQUAD: Group = {
  id: "g-alpha",
  faction: FACTION,
  template: "infantry_squad",
  position: [526.642, AIRPORT[1], AIRPORT[2]],
  strength: { current: 6, max: 6 },
  behavior: "native",
  status: "engaged",
};

/** Three enemies 100 m from the squad, away from the airport. */
const ENEMIES = [0, 1, 2].map((index) => ({
  id: `e${index}`,
  reported_by: SQUAD.id,
  type: "infantry",
  estimated_count: 1,
  last_known_position: [
    SQUAD.position[0] - 80 - index * 4,
    SQUAD.position[1],
    SQUAD.position[2] - 60,
  ],
  confidence: "confirmed",
  age_seconds: 2,
}));

const loss = (tickId: number): GameEvent => ({
  id: `loss-${tickId}`,
  type: "casualty",
  timestamp: 5,
  significance: "urgent",
  group_id: SQUAD.id,
  position: SQUAD.position,
});

/** The general orders the attack once and then changes nothing. */
const ATTACK = {
  intent: "Take the airport.",
  orders: [
    {
      action: "attack",
      group_id: SQUAD.id,
      objective_id: "base-AirportNorth",
      intent: "Take the airport.",
    },
  ],
  standing_orders: [],
};

// A sergeant round with every tick; the other intervals are the defaults.
const stack = stavkaHost({ SERGEANT_ROUND_SECONDS: "0" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeant-leash",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), scripted: false, granted: false, unaccepted: [] }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.scripted) {
      return [
        choice<Act>({ op: "script", label: "hold" }),
        choice<Act>({ op: "script", label: "fall_back" }),
      ];
    }
    const quiet = choice<Act>({ op: "tick", contact: false });
    if (state.game.acked === null) return [quiet];
    // The general orders the attack first; the enemy is met on the way.
    if (!state.granted) return [quiet, choice<Act>({ op: "grant" }, 4)];
    return [quiet, choice<Act>({ op: "tick", contact: true }, 4), choice<Act>({ op: "wait" }, 2)];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "script":
        state.scripted = true;
        return send({ as: "wait", ms: 0, provider: script(ATTACK, action.label) });
      case "wait":
        return send({ as: "wait", ms: 1_050 });
      case "grant":
        state.granted = true;
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: { mission_epoch: state.game.epoch, request_budget: 40, expires_in_ms: 600_000 },
        });
      case "tick": {
        const tickId = state.game.next;
        state.game.next += 1;
        const receipts: Receipt[] = state.unaccepted.map((id) => ({
          command_id: id,
          status: "accepted",
        }));
        state.unaccepted = [];
        const body = fullTick({ epoch: state.game.epoch, tickId, groups: [SQUAD], receipts });
        const snapshot = { ...body.snapshot, known_enemies: action.contact ? ENEMIES : [] };
        // A contact alone is news only after 5 s, longer than most trials last.
        const events = action.contact ? [loss(tickId)] : [];
        return send({ as: "game", call: "tick", body: { ...body, snapshot, events } });
      }
    }
  },
  reply(w, sent, answer) {
    const { state } = w;
    const call = sent.action as Call;
    const answered = acknowledged(state.game, call, answer as { status: number; body: unknown });
    for (const command of answered?.commands ?? []) state.unaccepted.push(command.command_id);
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    // Only a sergeant moves a squad here.
    for (const { command_id: id, order } of ordered(detail)) {
      if (order.command.type !== "move_group") continue;
      const to = JSON.stringify(order.command.params["destination"]);
      assert(
        to === JSON.stringify(HQ.position),
        "a-squad-falls-back-to-ground-the-faction-holds",
        `${id} withdraws the squad to ${to}`,
      );
    }
    for (const decision of detail.decisions) {
      if (decision.actor !== "sergeant") continue;
      const refusal = /outside_leash: (hold|fall_back)/.exec(JSON.stringify(decision));
      assert(
        refusal === null,
        "sergeant-may-hold-and-fall-back",
        `${decision.id}: the sergeant chose ${refusal?.[1]} and the leash refused it`,
      );
    }
  },
});
