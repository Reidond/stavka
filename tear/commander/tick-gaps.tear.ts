// Pass 1. A delta that does not follow the last acknowledged tick is answered
// with `request_full_snapshot` and no commands (`PRODUCT.md` section 5.2). The
// tick that was missing can still arrive after it: it is refused, and what it
// says of an earlier moment replaces nothing.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { deltaTick, errorCode, fullTick, group, tickReply } from "../support/wire.ts";
import { type Game, newGame, SQUADS, tick } from "./game.ts";

type Act =
  | { readonly op: "full" }
  | { readonly op: "delta" }
  /** A delta that skips a tick id, so its `since_tick` was never acknowledged. */
  | { readonly op: "gap" }
  /** The tick a gap skipped arrives after all: a full snapshot with a squad nobody has now. */
  | { readonly op: "late"; readonly tickId: number };

interface State {
  game: Game;
  /** The tick a gap skipped last, until it has arrived. */
  missing: number | null;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-tick-gaps",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), missing: null }),
  choices(w): Choice<Act>[] {
    const { game, missing } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "full" })];
    return [
      choice<Act>({ op: "delta" }, 3),
      choice<Act>({ op: "full" }),
      choice<Act>({ op: "gap" }, 2),
      ...(missing === null ? [] : [choice<Act>({ op: "late", tickId: missing }, 3)]),
    ];
  },
  act(w, action) {
    const { game } = w.state;
    if (action.op === "late") {
      w.state.missing = null;
      const groups = [group("g-gone")];
      const body = fullTick({ epoch: game.epoch, tickId: action.tickId, groups });
      w.hosts.stavka.send({ as: "game", call: "tick", body });
      return;
    }
    if (action.op === "gap") {
      w.state.missing = game.next;
      const body = deltaTick({ epoch: game.epoch, tickId: game.next + 1, sinceTick: game.next });
      game.next += 2;
      w.hosts.stavka.send({ as: "game", call: "tick", body });
      return;
    }
    w.hosts.stavka.send(tick(game, action.op === "full" ? { groups: SQUADS } : {}));
  },
  reply(w, sent, reply) {
    const call = sent.action as Extract<Call, { as: "game" }>;
    const { game } = w.state;
    const answer = reply as { status: number; body: unknown };
    if ((call.body["tick_id"] as number) < (game.acked ?? 0)) {
      assert(
        answer.status === 409 && errorCode(answer) === "TICK_REPLAYED",
        "a-late-tick-is-refused",
        `tick ${String(call.body["tick_id"])} came after tick ${String(game.acked)} and was answered ${answer.status} ${String(errorCode(answer))}`,
      );
      return;
    }
    const answered = tickReply(answer);
    if (answered === null) return;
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
