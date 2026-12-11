// Pass 1. A delta that does not follow the last acknowledged tick is answered
// with `request_full_snapshot` and no commands (`PRODUCT.md` section 5.2).
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { deltaTick, tickReply } from "../support/wire.ts";
import { type Game, newGame, SQUADS, tick } from "./game.ts";

type Act =
  | { readonly op: "full" }
  | { readonly op: "delta" }
  /** A delta that skips a tick id, so its `since_tick` was never acknowledged. */
  | { readonly op: "gap" };

interface State {
  game: Game;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-tick-gaps",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame() }),
  choices(w): Choice<Act>[] {
    if (w.state.game.acked === null) return [choice<Act>({ op: "full" })];
    return [
      choice<Act>({ op: "delta" }, 3),
      choice<Act>({ op: "full" }),
      choice<Act>({ op: "gap" }, 2),
    ];
  },
  act(w, action) {
    const { game } = w.state;
    if (action.op === "gap") {
      const body = deltaTick({ epoch: game.epoch, tickId: game.next + 1, sinceTick: game.next });
      game.next += 2;
      w.hosts.stavka.send({ as: "game", call: "tick", body });
      return;
    }
    w.hosts.stavka.send(tick(game, action.op === "full" ? { groups: SQUADS } : {}));
  },
  reply(w, sent, reply) {
    const call = sent.action as Extract<Call, { as: "game" }>;
    const answered = tickReply(reply as { status: number; body: unknown });
    if (answered === null) return;
    const { game } = w.state;
    if (call.body["type"] === "delta" && call.body["since_tick"] !== game.acked) {
      assert(
        answered.request_full_snapshot && answered.commands.length === 0,
        "gap-requests-full",
        `a delta since tick ${String(call.body["since_tick"])} after tick ${String(game.acked)} was applied`,
      );
    }
    game.acked = call.body["tick_id"] as number;
  },
});
