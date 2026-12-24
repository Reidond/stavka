// Pass 1. An order whose end the game never reports (`PRODUCT.md` section 5.3;
// the addon gives every attack up after 900 s, section 8). The report of it can
// be lost with a tick or with the game's own restart, and the squad would stand
// about with an order nobody carries out. The only squad has one base to
// attack: it is sent there again a minute after that deadline, or once it has
// sat idle for two minutes, and not before. It is seen somewhere else at every
// report, so it never counts as stuck. Now and then the game
// reports, with the news that the squad carried its order out, that the order
// before it had run out of time: that says nothing of the newer one, which is
// not given again for two minutes.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, type Receipt } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { attacks, report, standing } from "./standing.ts";

const IDLE_SECONDS = 120;
const OVERDUE_SECONDS = 960;

interface Act {
  /** The time that passes before the game reports. */
  readonly seconds: number;
  readonly status: "moving" | "idle";
  /** The squad has carried its order out, and only now the game says how the one before ended. */
  readonly late?: true;
}

interface State {
  game: Game;
  /** Seconds the clock was moved. */
  clock: number;
  /** Orders the game was sent, and accepts with its next report. */
  sent: string[];
  /** The order the squad had before this step, and when it was given. */
  had: { readonly id: string; readonly at: number } | null;
  /** That order is over by now. */
  due: boolean;
  /** The order before that one, until the game says how it ended. */
  older: string | null;
  /** The orders the game said the end of. */
  ended: string[];
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" }, undefined, true);

const attack = (detail: Detail | null) =>
  detail === null ? undefined : standing(detail).find(attacks);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-overdue-order",
  maxSteps: 9,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    clock: 0,
    sent: [],
    had: null,
    due: false,
    older: null,
    ended: [],
  }),
  choices(w): Choice<Act>[] {
    const { sent, had, older, clock } = w.state;
    const now = choice<Act>({ seconds: 0, status: "moving" }, 8);
    if (sent.length === 0 || had === null) return [now];
    // A newer order leaves with the game's next report.
    const newer = attack(w.snapshots.stavka.detail as Detail | null)?.command_id !== had.id;
    const ends = !newer && older !== null && sent.includes(had.id) && clock - had.at < IDLE_SECONDS;
    return [
      choice<Act>({ seconds: 100, status: "idle" }, 2),
      choice<Act>({ seconds: 100, status: "moving" }),
      choice<Act>({ seconds: 400, status: "moving" }, 4),
      ...(newer ? [now] : []),
      ...(ends ? [choice<Act>({ seconds: 0, status: "idle", late: true }, 8)] : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    const id = attack(w.snapshots.stavka.detail as Detail | null)?.command_id;
    if (id !== undefined && id !== state.had?.id) {
      state.older = state.had?.id ?? null;
      state.had = { id, at: state.clock };
    }
    if (action.seconds > 0) w.hosts.stavka.send({ as: "clock", seconds: action.seconds });
    state.clock += action.seconds;
    const age = state.had === null ? 0 : state.clock - state.had.at;
    const receipts: Receipt[] = [];
    if (action.late === true && state.older !== null && state.had !== null) {
      receipts.push(
        { command_id: state.older, status: "failed", reason: "order_timeout" },
        { command_id: state.had.id, status: "completed" },
      );
      state.ended.push(state.older, state.had.id);
      state.older = null;
    }
    for (const sent of state.sent) {
      if (!state.ended.includes(sent)) receipts.push({ command_id: sent, status: "accepted" });
    }
    const over = action.status === "idle" || state.ended.includes(state.had?.id ?? "");
    state.due = age >= (over ? IDLE_SECONDS : OVERDUE_SECONDS);
    const only = group("g-only");
    const [x, y, z] = only.position;
    const groups = [
      { ...only, position: [x + 100 * w.step, y, z] as const, status: action.status },
    ];
    w.hosts.stavka.send(report(state.game, { groups, resources: { manpower: 0 }, receipts }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { status: number; body: unknown };
    const answered = acknowledged(state.game, sent.action as Call, answer);
    for (const { command_id: id } of answered?.commands ?? []) {
      if (!state.sent.includes(id)) state.sent.push(id);
    }
  },
  check(w) {
    const { had, due, clock } = w.state;
    const order = attack(w.snapshots.stavka.detail as Detail | null);
    if (had === null || order === undefined) return;
    assert(
      (order.command_id !== had.id) === due,
      "an-order-is-given-again-only-when-it-is-over",
      `${clock - had.at} s after ${had.id} the squad has ${order.command_id} (${order.status})`,
    );
  },
});
