// Pass 1. How many receipts for commands nobody sent are kept
// (`services/commander/README.md`, "Receipts for commands the session did not
// send"): the newest 128, newest first, one row for each, over an epoch change too.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Detail, Receipt } from "../support/wire.ts";
import { acknowledged, type Game, newGame, receiptsOf, restart, SQUADS, tick } from "./game.ts";

type Act =
  /** A tick that answers this many commands the Commander never sent. */
  | { readonly op: "strays"; readonly count: number }
  /** Ten of them again that newer ones followed, in a new tick, as the addon repeats a receipt. */
  | { readonly op: "repeat" }
  | { readonly op: "restart" };

interface State {
  game: Game;
  born: number;
  /** Every stray receipt the Commander acknowledged, `<epoch> <command id>`, oldest first. */
  seen: string[];
  last: Receipt[];
}

const KEPT = 128;

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-stray-receipts",
  maxSteps: 5,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), born: 0, seen: [], last: [] }),
  choices(w): Choice<Act>[] {
    const out = [3, 100, 200].map((count) => choice<Act>({ op: "strays", count }, 2));
    if (w.state.last.length > 0) out.push(choice<Act>({ op: "repeat" }, 2));
    if (w.state.game.acked !== null) out.push(choice<Act>({ op: "restart" }));
    return out;
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "restart") {
      state.last = [];
      w.hosts.stavka.send(restart(state.game));
      return;
    }
    if (action.op === "strays") {
      state.last = Array.from({ length: action.count }, (_, index) => ({
        command_id: `c${state.game.epoch}-${9000 + state.born + index}`,
        status: "completed",
      }));
      state.born += action.count;
    }
    const receipts = action.op === "repeat" ? state.last.slice(-100).slice(0, 10) : state.last;
    w.hosts.stavka.send(tick(state.game, { groups: SQUADS, receipts }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (acknowledged(state.game, call, answer) === null) return;
    for (const receipt of receiptsOf(call)) {
      const row = `${state.game.epoch} ${receipt.command_id}`;
      if (!state.seen.includes(row)) state.seen.push(row);
    }
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    const shown = detail.unmatched_receipts.map((row) => `${row.mission_epoch} ${row.command_id}`);
    expect(shown, "the-newest-stray-receipts-are-kept").toEqual(
      w.state.seen.slice(-KEPT).reverse(),
    );
  },
});
