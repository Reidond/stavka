// Pass 1. A tick is answered with its own id, and a repeated tick gets the
// same reply (`PRODUCT.md` section 5.2, "Idempotent by `tick_id`"). A tick the
// Commander refuses changes nothing: the epoch that is running keeps its
// orders and its replies.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, errorCode, fullTick, tickReply } from "../support/wire.ts";
import { type Game, newGame, SQUADS, tick } from "./game.ts";

type Act =
  | { readonly op: "full" }
  | { readonly op: "delta" }
  /** One of the last ticks again, byte for byte, as the addon retries one: `back` 1 is the last. */
  | { readonly op: "repeat"; readonly back: 1 | 3 }
  /**
   * A tick of the next mission epoch that reports the native HQ seat. Only a
   * connect turns that path on, so the tick is refused, and it starts no epoch.
   */
  | { readonly op: "ahead" };

interface State {
  game: Game;
  /** The ticks answered, the last one first. */
  answered: { tickId: number; call: Call; reply: unknown }[];
}

// The rule commander decides a quarter second after a tick instead of 45 s.
const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-ticks",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), answered: [] }),
  choices(w): Choice<Act>[] {
    const { answered } = w.state;
    if (answered.length === 0) return [choice<Act>({ op: "full" })];
    return [
      choice<Act>({ op: "delta" }, 3),
      choice<Act>({ op: "full" }),
      choice<Act>({ op: "repeat", back: 1 }, 2),
      ...(answered.length < 3 ? [] : [choice<Act>({ op: "repeat", back: 3 }, 2)]),
      choice<Act>({ op: "ahead" }, 2),
    ];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "repeat") {
      const again = state.answered[action.back - 1];
      if (again !== undefined) w.hosts.stavka.send(again.call);
      return;
    }
    if (action.op === "ahead") {
      const full = fullTick({ epoch: state.game.epoch + 1, tickId: 0, groups: SQUADS });
      const hq = { revision: 1, seat: "vacant", options: [] };
      const body = { ...full, snapshot: { ...full.snapshot, hq } };
      w.hosts.stavka.send({ as: "game", call: "tick", body });
      return;
    }
    w.hosts.stavka.send(tick(state.game, action.op === "full" ? { groups: SQUADS } : {}));
  },
  reply(w, sent, reply) {
    const call = sent.action as Extract<Call, { as: "game" }>;
    const answer = reply as { status: number; body: unknown };
    const { answered: before, game } = w.state;
    if (call.body["mission_epoch"] !== game.epoch) {
      assert(
        answer.status === 400 && errorCode(answer) === "BAD_REQUEST",
        "hq-tick-ahead-refused",
        `an hq tick of an epoch no connect started was answered ${answer.status}`,
      );
      return;
    }
    const tickId = call.body["tick_id"] as number;
    const answered = tickReply(answer);
    assert(
      answered !== null && answered.tick_id === tickId,
      "tick-echo",
      `tick ${tickId} was answered ${answer.status} with tick ${String(answered?.tick_id)}`,
    );
    const first = before.find((one) => one.tickId === tickId);
    if (first !== undefined) {
      expect(answer.body, "repeat-same-reply").toEqual(first.reply);
      return;
    }
    game.acked = tickId;
    w.state.answered = [{ tickId, call, reply: answer.body }, ...before];
  },
  check(w) {
    // The game never leaves its first epoch here, so no order of it may end with the epoch.
    const detail = w.snapshots.stavka.detail as Detail | null;
    const ended = (detail?.receipts ?? []).filter((receipt) => receipt.reason === "epoch_ended");
    assert(
      ended.length === 0,
      "refused-tick-ends-no-order",
      `${ended.map((receipt) => receipt.command_id).join(", ")} ended with an epoch the game is still in`,
    );
  },
});
