// Pass 1. A tick is answered with its own id, and a repeated tick gets the
// same reply (`PRODUCT.md` section 5.2, "Idempotent by `tick_id`").
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { tickReply } from "../support/wire.ts";
import { type Game, newGame, SQUADS, tick } from "./game.ts";

type Act =
  | { readonly op: "full" }
  | { readonly op: "delta" }
  /** The last tick again, byte for byte, as the addon retries one. */
  | { readonly op: "repeat" };

interface State {
  game: Game;
  last: { tickId: number; call: Call; reply: unknown } | null;
}

// The rule commander decides a quarter second after a tick instead of 45 s.
const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-ticks",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), last: null }),
  choices(w): Choice<Act>[] {
    if (w.state.last === null) return [choice<Act>({ op: "full" })];
    return [
      choice<Act>({ op: "delta" }, 3),
      choice<Act>({ op: "full" }),
      choice<Act>({ op: "repeat" }, 2),
    ];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "repeat" && state.last !== null) {
      w.hosts.stavka.send(state.last.call);
      return;
    }
    w.hosts.stavka.send(tick(state.game, action.op === "full" ? { groups: SQUADS } : {}));
  },
  reply(w, sent, reply) {
    const call = sent.action as Extract<Call, { as: "game" }>;
    const answer = reply as { status: number; body: unknown };
    const tickId = call.body["tick_id"] as number;
    const answered = tickReply(answer);
    assert(
      answered !== null && answered.tick_id === tickId,
      "tick-echo",
      `tick ${tickId} was answered ${answer.status} with tick ${String(answered?.tick_id)}`,
    );
    const { last, game } = w.state;
    if (last !== null && last.tickId === tickId) {
      expect(answer.body, "repeat-same-reply").toEqual(last.reply);
      return;
    }
    game.acked = tickId;
    w.state.last = { tickId, call, reply: answer.body };
  },
});
