// Pass 1. The debrief says what became of an order (`PRODUCT.md` section 5.4,
// "The debrief", from section 5.3, "Orders are stable": a new order makes the
// addon fail the group's running one as `superseded`). In this game no squad
// ever fails: the general turns g-alpha from the attack to the defence and
// back, and the only orders that end are the ones a newer order replaced. So
// neither the log the debrief is written from nor the text written without a
// model, once the grant's two requests are used, may call an order failed.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, type Receipt, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, receiptsOf, tick } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, kindOf } from "./llm.ts";
import { end } from "./mission.ts";

type Act =
  | { readonly op: "tick" }
  /** With `budget` 2 the general uses up the grant, and the debrief is written without a model. */
  | { readonly op: "grant"; readonly budget: 2 | 20 }
  | { readonly op: "answer"; readonly call: string; readonly action: "attack" | "defend" }
  | { readonly op: "end" };

const ISSUE = "https://github.com/Reidond/stavka/issues/161";

/** What this test reads of the log a debrief is written from. */
interface Log {
  readonly decisions: ReadonlyArray<{
    readonly orders: ReadonlyArray<{
      readonly type: string;
      readonly outcome: string;
      readonly reason: string | null;
    }>;
  }>;
  readonly order_outcomes: Readonly<Record<string, number>>;
}

interface State {
  game: Game;
  /** The newest order of each squad the game holds. */
  holds: Record<string, string>;
  /** Orders a newer one replaced, not yet reported. */
  replaced: string[];
  /** Orders the game reported as replaced. */
  reported: string[];
  received: string[];
  granted: boolean;
  /** What the general ordered last: the other is a change, the same one is refused. */
  last: "attack" | "defend" | null;
  /**
   * The highest number of a model call seen when the mission was ended; `null`
   * before. The game of the trial before disconnected, and the interim debrief
   * of that session may still be asked for here.
   */
  top: number | null;
}

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-debrief-facts",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    holds: {},
    replaced: [],
    reported: [],
    received: [],
    granted: false,
    last: null,
    top: null,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "tick" }, 4)];
    if (!w.state.granted && w.state.game.acked !== null) {
      out.push(choice<Act>({ op: "grant", budget: 20 }, 3));
      out.push(choice<Act>({ op: "grant", budget: 2 }, 3));
    }
    if (w.state.reported.length > 0) out.push(choice<Act>({ op: "end" }, 6));
    for (const call of w.calls) {
      if (kindOf(call) !== "general") continue;
      const action = w.state.last === "attack" ? "defend" : "attack";
      out.push(choice<Act>({ op: "answer", call: call.id, action }, 4));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    switch (action.op) {
      case "tick": {
        const receipts = state.replaced.map(
          (id): Receipt => ({ command_id: id, status: "failed", reason: "superseded" }),
        );
        state.replaced = [];
        w.hosts.stavka.send(tick(state.game, { receipts }));
        return;
      }
      case "grant":
        state.granted = true;
        w.hosts.stavka.send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: { mission_epoch: 1, request_budget: action.budget, expires_in_ms: 600_000 },
        });
        return;
      case "end":
        state.top ??= Math.max(0, ...w.calls.map((call) => sequence(call.id)));
        w.hosts.stavka.send(end(state.game.epoch));
        return;
      case "answer":
        state.last = action.action;
        w.services["llm"]?.reply(
          action.call,
          answered({
            intent: "Turn g-alpha around.",
            orders: [
              {
                action: action.action,
                group_id: "g-alpha",
                objective_id: action.action === "attack" ? "base-AirportNorth" : "base-HQWest",
                intent: "Turn around.",
              },
            ],
            standing_orders: [],
          }),
        );
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const told = acknowledged(state.game, call, reply as { status: number; body: unknown });
    const ids = receiptsOf(call).map((receipt) => receipt.command_id);
    if (told === null) {
      state.replaced.push(...ids);
      return;
    }
    state.reported.push(...ids);
    for (const command of told.commands) {
      const group = command.params["group_id"];
      if (typeof group !== "string" || state.received.includes(command.command_id)) continue;
      state.received.push(command.command_id);
      const older = state.holds[group];
      if (older !== undefined) state.replaced.push(older);
      state.holds[group] = command.command_id;
    }
  },
  check(w) {
    const { state } = w;
    for (const call of w.calls) {
      if (kindOf(call) !== "heavy" || state.top === null) continue;
      if (sequence(call.id) <= state.top) continue;
      const log = documentOf(call) as Log;
      const failed = log.decisions
        .flatMap((decision) => decision.orders)
        .filter((order) => order.outcome === "failed");
      const counted = log.order_outcomes["failed"] ?? 0;
      const said = `the log for ${call.id} calls ${failed.length} order(s) failed (${JSON.stringify(log.order_outcomes)}); the game only ended orders that newer ones replaced: ${state.reported.join(", ")}`;
      assert(
        failed.every((order) => order.reason === "superseded") && counted <= state.reported.length,
        "debrief-log-invents-no-failure",
        said,
      );
      if (failed.length > 0 || counted > 0) {
        knownBug(`debrief-log-calls-no-replaced-order-failed: ${said}`, { issue: ISSUE });
      }
    }
    const detail = w.snapshots.stavka.detail as Detail | null;
    const debrief = w.snapshots.stavka.debrief as { markdown?: unknown } | null;
    if (detail?.summary.mission_ended !== true || typeof debrief?.markdown !== "string") return;
    const failed = debrief.markdown.split("\n").filter((line) => line.includes("→ failed"));
    const said = `the debrief says "${failed.join('", "')}"; the game only ended orders that newer ones replaced: ${state.reported.join(", ")}`;
    assert(
      failed.every((line) => line.endsWith("(superseded)")),
      "debrief-text-invents-no-failure",
      said,
    );
    if (failed.length > 0 || /^- failed/m.test(debrief.markdown)) {
      knownBug(`debrief-text-calls-no-replaced-order-failed: ${said}`, { issue: ISSUE });
    }
  },
});
