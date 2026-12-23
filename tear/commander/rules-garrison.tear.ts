// Pass 1. "A garrison above the doctrine's share returns its newest defenders
// to the attack" (`PRODUCT.md` section 5.3). While nothing can be taken every
// squad holds the headquarters. Once the airport can be, and home is quiet,
// some go and some stay; with an enemy at home nobody has to leave. The game
// here opens and closes the airport under squads that carry out what they are
// told.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  type Detail,
  fullTick,
  group,
  OBJECTIVES,
  type Receipt,
  sequence,
} from "../support/wire.ts";
import { contact, ordered } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";

const [HQ, AIRPORT] = OBJECTIVES;

/** On the march 240 m from the headquarters. */
const SQUADS = Array.from({ length: 5 }, (_, index) => ({
  ...group(`g-${index}`),
  position: [1400 + index * 10, 1.2, 3282] as const,
  status: "moving" as const,
}));

interface Act {
  readonly op: "report";
  /** The airport can be taken now. */
  readonly open: boolean;
  /** A squad sees an enemy 100 m from the headquarters. */
  readonly atHome: boolean;
}

interface State {
  game: Game;
  last: Act | null;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rules-garrison",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), last: null }),
  choices: (): Choice<Act>[] => [
    choice<Act>({ op: "report", open: false, atHome: false }, 3),
    choice<Act>({ op: "report", open: true, atHome: false }, 3),
    choice<Act>({ op: "report", open: true, atHome: true }, 1),
  ],
  act(w, action) {
    const { state } = w;
    state.last = action;
    const detail = w.snapshots.stavka.detail as Detail | null;
    // The squads accept whatever was sent to them.
    const receipts: Receipt[] = (detail === null ? [] : ordered(detail))
      .filter((row) => row.order.state === "sent" && row.order.group_id !== null)
      .map((row) => ({ command_id: row.command_id, status: "accepted" }));
    const tickId = state.game.next;
    state.game.next += 1;
    const body = fullTick({ epoch: state.game.epoch, tickId, groups: SQUADS, receipts });
    const { position } = HQ;
    w.hosts.stavka.send({
      as: "game",
      call: "tick",
      body: {
        ...body,
        snapshot: {
          ...body.snapshot,
          objectives: [HQ, { ...AIRPORT, capturable: action.open }],
          known_enemies: action.atHome
            ? [contact("e-home", "g-0", [position[0] - 100, position[1], position[2]])]
            : [],
        },
      },
    });
  },
  reply(w, sent, reply) {
    acknowledged(
      w.state.game,
      sent.action as Call,
      reply as { readonly status: number; readonly body: unknown },
    );
  },
  check(w) {
    const { last } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || last === null) return;
    const orders = SQUADS.map(
      ({ id }) =>
        ordered(detail)
          .filter((row) => row.order.group_id === id)
          .sort((left, right) => sequence(right.command_id) - sequence(left.command_id))[0]?.order
          .command.type,
    );
    const holding = orders.filter((type) => type === "defend_group").length;
    const shown = `the squads' newest orders are ${orders.map(String).join(", ")}`;
    assert(holding > 0, "somebody-holds-the-headquarters", shown);
    assert(
      !last.open || last.atHome || orders.includes("attack_group"),
      "a-garrison-gives-its-spare-squads-back",
      `the airport can be taken and nobody is near the headquarters, and ${shown}`,
    );
  },
});
