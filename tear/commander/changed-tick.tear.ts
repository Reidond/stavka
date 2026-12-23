// Pass 1. An answered tick id with another body (`packages/commander-api/README.md`:
// 409 `TICK_REPLAYED`). It is no retry: answering it with the stored reply
// would tell the game that what it carried was taken. Refused, it changes nothing.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, errorCode, type Receipt } from "../support/wire.ts";
import { full, type Report } from "./field.ts";
import { acknowledged, type Game, newGame, SQUADS, squads } from "./game.ts";

type Act =
  | { readonly op: "tick" }
  /** The last tick's id with something else in it: a receipt, a lost squad, or the time alone. */
  | { readonly op: "changed"; readonly what: "receipt" | "squad" | "time" };

interface State {
  game: Game;
  /** What the war room showed before a changed tick was sent; `null` after any other step. */
  before: Detail | null;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

/** What the game could have changed: the log, the orders and their receipts, the last tick. */
const facts = (detail: Detail) => ({
  last: detail.summary.last_tick_id,
  decisions: detail.decisions,
  receipts: detail.receipts,
  unmatched: detail.unmatched_receipts,
});

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-changed-tick",
  maxSteps: 5,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), before: null }),
  choices(w): Choice<Act>[] {
    if (w.state.game.acked === null) return [choice<Act>({ op: "tick" })];
    return [
      choice<Act>({ op: "tick" }),
      choice<Act>({ op: "changed", what: "receipt" }),
      choice<Act>({ op: "changed", what: "squad" }),
      choice<Act>({ op: "changed", what: "time" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const shown = w.snapshots.stavka.detail as Detail | null;
    state.before = action.op === "changed" ? shown : null;
    if (action.op === "tick") {
      w.hosts.stavka.send(full(state.game, { groups: SQUADS }));
      return;
    }
    const receipt: Receipt = { command_id: "c1-1", status: "completed" };
    const report: Report =
      action.what === "receipt"
        ? { groups: SQUADS, receipts: [receipt] }
        : { groups: action.what === "squad" ? squads("g-alpha", "g-delta") : SQUADS };
    const again = full({ ...state.game, next: state.game.next - 1 }, report);
    const { body } = again as Extract<Call, { as: "game" }>;
    const timestamp = (body["timestamp"] as number) + (action.what === "time" ? 1 : 0);
    w.hosts.stavka.send({ as: "game", call: "tick", body: { ...body, timestamp } });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    if (w.state.before === null) {
      acknowledged(w.state.game, sent.action as Call, answer);
      return;
    }
    assert(
      answer.status === 409 && errorCode(answer) === "TICK_REPLAYED",
      "a-changed-tick-is-refused",
      `an answered tick id with another body was answered ${answer.status} ${String(errorCode(answer))}`,
    );
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (w.state.before === null || detail === null) return;
    expect(facts(detail), "a-refused-tick-changes-nothing").toEqual(facts(w.state.before));
  },
});
