// Pass 1. The debrief is of this game and says what the game said
// (`PRODUCT.md` section 5.4): written from the decision log without a model,
// as nobody granted one, it lists no decision of an earlier epoch, and an order
// reads "completed" only when the game reported that, "open" while the squad
// had only taken it. A rewrite asked for on the page of the game before is of
// that game, so it never spends a call on another one.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, errorCode, type Receipt } from "../support/wire.ts";
import { acknowledged, type Game, newGame, receiptsOf, restart, squads, tick } from "./game.ts";
import { end } from "./mission.ts";

type Act =
  | { readonly op: "tick" }
  /** A tick that answers the newest order nobody answered yet, or carries out one that was taken. */
  | { readonly op: "receipt"; readonly id: string; readonly status: "accepted" | "completed" }
  | { readonly op: "end" }
  | { readonly op: "restart" }
  | { readonly op: "rewrite" };

interface State {
  game: Game;
  /** The orders of this epoch the game holds, by id: the squad and what the game said last. */
  orders: Record<string, { readonly squad: string; status: "unanswered" | Receipt["status"] }>;
  ended: boolean;
}

const squadsOf = (epoch: number) => squads(`g-e${epoch}-a`, `g-e${epoch}-b`);

/** How the text calls what the game said. */
const WORD = {
  unanswered: "unanswered",
  accepted: "open",
  completed: "completed",
  failed: "failed",
} as const;

// The rules keep their default 45 s: each squad gets one order in a trial.
const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-debrief-log",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), orders: {}, ended: false }),
  choices(w): Choice<Act>[] {
    const { game, orders, ended } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    if (ended) {
      return [
        choice<Act>({ op: "restart" }, 3),
        ...(game.epoch > 1 ? [choice<Act>({ op: "rewrite" }, 3)] : []),
      ];
    }
    if (Object.keys(orders).length === 0) return [choice<Act>({ op: "tick" })];
    return [
      ...Object.entries(orders).flatMap(([id, { status }]) =>
        status === "completed"
          ? []
          : [
              choice<Act>(
                { op: "receipt", id, status: status === "unanswered" ? "accepted" : "completed" },
                2,
              ),
            ],
      ),
      choice<Act>({ op: "end" }, 3),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    switch (action.op) {
      case "tick":
        w.hosts.stavka.send(tick(game, { groups: squadsOf(game.epoch) }));
        return;
      case "receipt": {
        const receipt: Receipt = { command_id: action.id, status: action.status };
        w.hosts.stavka.send(tick(game, { receipts: [receipt] }));
        return;
      }
      case "end":
        state.ended = true;
        w.hosts.stavka.send(end(game.epoch));
        return;
      case "restart":
        state.ended = false;
        state.orders = {};
        w.hosts.stavka.send(restart(game));
        return;
      case "rewrite":
        w.hosts.stavka.send({
          as: "operator",
          method: "POST",
          path: "{session}/debrief/rewrite",
          body: { mission_epoch: game.epoch - 1 },
        });
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (call.as === "operator" && call.path.endsWith("/rewrite")) {
      const named = state.game.epoch - 1;
      const { mission_epoch: of } = answer.body as { readonly mission_epoch?: number };
      assert(
        answer.status === 200 ? of === named : errorCode(answer) === "BAD_REQUEST",
        "a-rewrite-is-for-the-game-on-the-page",
        `a rewrite for epoch ${named} in epoch ${state.game.epoch} was answered ${JSON.stringify(answer)}`,
      );
      return;
    }
    const told = acknowledged(state.game, call, answer);
    if (told === null) return;
    for (const { command_id: id, status } of receiptsOf(call)) {
      const order = state.orders[id];
      if (order !== undefined) order.status = status;
    }
    for (const { command_id: id, params } of told.commands) {
      const squad = params["group_id"];
      if (typeof squad === "string") state.orders[id] ??= { squad, status: "unanswered" };
    }
  },
  check(w) {
    const { game, orders, ended } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const debrief = w.snapshots.stavka.debrief as { readonly markdown: string | null } | null;
    if (!ended || detail?.summary.mission_ended !== true) return;
    const text = debrief?.markdown ?? "";
    const listed = text.split("\n").filter((line) => line.startsWith("- **"));
    const made = detail.decisions.filter(({ orders }) =>
      orders.some((order) => order.group_id?.startsWith(`g-e${game.epoch}-`)),
    );
    assert(
      listed.length === made.length,
      "the-debrief-is-of-this-game",
      `epoch ${game.epoch} had ${made.length} decisions, and its debrief lists ${listed.length}: ${listed.join(" / ")}`,
    );
    for (const [id, { squad, status }] of Object.entries(orders)) {
      const line = text.split("\n").find((one) => one.includes(` ${squad} `));
      assert(
        line?.includes(`→ ${WORD[status]}`) === true,
        "the-debrief-says-what-the-game-said",
        `the game last said "${status}" of ${id}, and the debrief says "${String(line)}"`,
      );
    }
  },
});
