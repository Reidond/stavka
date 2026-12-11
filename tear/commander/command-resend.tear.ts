// Pass 1. When a command may reach the game a second time (`PRODUCT.md`
// section 5.2, "A command stays pending until the addon reports a terminal
// receipt"; section 5.1, "An order sent without a receipt is resent"; the
// Commander waits `commandResendMs`, 15 s, before it sends one again). The
// rule commander decides; the game ticks and answers the commands it holds.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Receipt } from "../support/wire.ts";
import { acknowledged, type Game, newGame, receiptsOf, squads, tick } from "./game.ts";

type Act =
  /** A full snapshot reporting one of `SETS`, so the rule commander has new orders to give. */
  | { readonly op: "full"; readonly set: number }
  | { readonly op: "delta" }
  /** A delta that carries one receipt for a command the game holds. */
  | { readonly op: "receipt"; readonly id: string; readonly status: Receipt["status"] };

const SETS = [squads("g-alpha", "g-bravo"), squads("g-alpha"), squads("g-bravo", "g-charlie")];

interface State {
  game: Game;
  /** Command ids the game received. */
  sent: string[];
  /** Per command id, the step in which an acknowledged tick carried its terminal receipt. */
  closed: Record<string, number>;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-command-resend",
  maxSteps: 10,
  // A tick and its successor can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), sent: [], closed: {} }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = SETS.map((_, set) => choice<Act>({ op: "full", set }));
    if (w.state.game.acked === null) return out;
    out.push(choice<Act>({ op: "delta" }, 3));
    for (const id of w.state.sent.slice(-2)) {
      out.push(choice<Act>({ op: "receipt", id, status: "accepted" }));
      out.push(choice<Act>({ op: "receipt", id, status: "completed" }));
      out.push(choice<Act>({ op: "receipt", id, status: "failed" }));
    }
    return out;
  },
  act(w, action) {
    const { game } = w.state;
    if (action.op === "full") {
      w.hosts.stavka.send(tick(game, { groups: SETS[action.set] ?? [] }));
      return;
    }
    const receipts: Receipt[] =
      action.op === "receipt"
        ? [
            {
              command_id: action.id,
              status: action.status,
              ...(action.status === "failed" ? { reason: "destination_not_reached" } : {}),
            },
          ]
        : [];
    w.hosts.stavka.send(tick(game, { receipts }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answered = acknowledged(state.game, call, reply as { status: number; body: unknown });
    if (answered === null) return;
    for (const receipt of receiptsOf(call)) {
      if (receipt.status !== "accepted") state.closed[receipt.command_id] ??= w.step;
    }
    for (const command of answered.commands) {
      const id = command.command_id;
      const closedAt = state.closed[id];
      // A receipt of this same round may have arrived after this reply left.
      assert(
        closedAt === undefined || closedAt >= w.step,
        "no-command-after-terminal-receipt",
        `${id} was sent again after the game reported its end in step ${String(closedAt)}`,
      );
      assert(
        !state.sent.includes(id) || w.snapshots.stavka.resendDue,
        "no-resend-before-interval",
        `${id} was sent a second time before the 15 s a command waits for its receipt`,
      );
      if (!state.sent.includes(id)) state.sent.push(id);
    }
  },
});
