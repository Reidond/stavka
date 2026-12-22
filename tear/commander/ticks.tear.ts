// Pass 1. A tick is answered with its own id, and a repeated tick gets the
// same reply (`PRODUCT.md` section 5.2, "Idempotent by `tick_id`"). A tick the
// Commander refuses changes nothing: the epoch that is running keeps its
// orders and its replies.
import { assert, choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, errorCode, fullTick, tickReply } from "../support/wire.ts";
import { type Game, newGame, SQUADS, tick } from "./game.ts";

type Act =
  | { readonly op: "full" }
  | { readonly op: "delta" }
  /** The last tick again, byte for byte, as the addon retries one. */
  | { readonly op: "repeat" }
  /**
   * A tick of the next mission epoch that reports the native HQ seat. Only a
   * connect turns that path on, so the tick is refused, and it starts no epoch.
   */
  | { readonly op: "ahead" };

interface State {
  game: Game;
  /** Whether a tick of a later epoch was refused in this trial. */
  refused: boolean;
  last: { tickId: number; call: Call; reply: unknown } | null;
}

// A refused tick of a later epoch still ends the running epoch in storage.
const ISSUE = "https://github.com/Reidond/stavka/issues/131";

// The rule commander decides a quarter second after a tick instead of 45 s.
const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-ticks",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), last: null, refused: false }),
  choices(w): Choice<Act>[] {
    if (w.state.last === null) return [choice<Act>({ op: "full" })];
    return [
      choice<Act>({ op: "delta" }, 3),
      choice<Act>({ op: "full" }),
      choice<Act>({ op: "repeat" }, 2),
      choice<Act>({ op: "ahead" }, 2),
    ];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "repeat" && state.last !== null) {
      w.hosts.stavka.send(state.last.call);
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
    const { last, game } = w.state;
    if (call.body["mission_epoch"] !== game.epoch) {
      assert(
        answer.status === 400 && errorCode(answer) === "BAD_REQUEST",
        "hq-tick-ahead-refused",
        `an hq tick of an epoch no connect started was answered ${answer.status}`,
      );
      w.state.refused = true;
      return;
    }
    const tickId = call.body["tick_id"] as number;
    const answered = tickReply(answer);
    assert(
      answered !== null && answered.tick_id === tickId,
      "tick-echo",
      `tick ${tickId} was answered ${answer.status} with tick ${String(answered?.tick_id)}`,
    );
    if (last !== null && last.tickId === tickId) {
      // The refused tick deleted the stored replies of the running epoch.
      if (w.state.refused && JSON.stringify(answer.body) !== JSON.stringify(last.reply)) {
        knownBug("repeat-same-reply: after a refused tick of a later epoch", { issue: ISSUE });
      }
      expect(answer.body, "repeat-same-reply").toEqual(last.reply);
      return;
    }
    game.acked = tickId;
    w.state.last = { tickId, call, reply: answer.body };
  },
  check(w) {
    // The game never leaves its first epoch here, so no order of it may end with the epoch.
    const detail = w.snapshots.stavka.detail as Detail | null;
    const ended = (detail?.receipts ?? []).filter((receipt) => receipt.reason === "epoch_ended");
    if (ended.length > 0) {
      knownBug(
        `refused-tick-ends-no-order: ${ended.map((receipt) => receipt.command_id).join(", ")}`,
        { issue: ISSUE },
      );
    }
  },
});
