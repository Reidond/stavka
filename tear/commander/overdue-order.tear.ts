// Pass 1. An order whose end the game never reports (`PRODUCT.md` section 5.3;
// the addon gives every attack up after 900 s, section 8). The report of it can
// be lost with a tick or with the game's own restart, and the squad would stand
// about with an order nobody carries out. The only squad has one base to
// attack: it is sent there again a minute after that deadline, or once it has
// sat idle for two minutes, and not before. It is seen somewhere else at every
// report, so it never counts as stuck. A sergeant's order names no base: once
// the owner has taken the grant back, the rules leave the squad with it for
// five minutes and then send it to the base. Now and then the game reports, with
// the news that the squad carried its order out, that the order before it had
// run out of time: that says nothing of the newer one, which is not given again
// for two minutes.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, type Receipt, type Vector3 } from "../support/wire.ts";
import { contact, type GameEvent } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { grant } from "./provider.ts";
import { CARRY_ON, script } from "./scripted.ts";
import { baseOf, report, standing } from "./standing.ts";

const IDLE_SECONDS = 120;
const OVERDUE_SECONDS = 960;
const NO_BASE_SECONDS = 300;

type Act =
  | {
      readonly op: "report";
      /** The time that passes before the game reports. */
      readonly seconds: number;
      readonly status: "moving" | "idle";
      /** The squad has carried its order out, and only now the game says how the one before ended. */
      readonly late?: true;
    }
  /** Every sergeant will answer "hold". */
  | { readonly op: "script" }
  | { readonly op: "grant" }
  /** The squad meets an enemy and loses a man: its sergeant is asked a second later. */
  | { readonly op: "fight" }
  | { readonly op: "wait" }
  | { readonly op: "revoke" };

interface State {
  game: Game;
  /** The model is in command, before, during and after the grant; `null`: it never is. */
  lent: "soon" | "now" | "no more" | null;
  /** The squad has just met an enemy. */
  met: boolean;
  /** How far the squad has walked. */
  metres: number;
  /** Seconds the clock was moved. */
  clock: number;
  /** Orders the game was sent, and accepts with its next report. */
  sent: string[];
  /** The order the squad had before this step, and when it was given. */
  had: { readonly id: string; readonly at: number; readonly keep: number } | null;
  /** That order is over by now. */
  due: boolean;
  /** The order before that one, until the game says how it ended. */
  older: string | null;
  /** The orders the game said the end of. */
  ended: string[];
}

// A sergeant round with every report.
const stack = stavkaHost(
  { RULE_INTERVAL_SECONDS: "0.1", SERGEANT_ROUND_SECONDS: "0" },
  undefined,
  true,
);

const casualty = (id: string, squad: string, position: Vector3): GameEvent => ({
  id,
  type: "casualty",
  timestamp: 5,
  significance: "notable",
  group_id: squad,
  position,
});

const newest = (detail: Detail | null) => (detail === null ? undefined : standing(detail)[0]);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-overdue-order",
  maxSteps: 11,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    lent: null,
    met: false,
    metres: 0,
    clock: 0,
    sent: [],
    had: null,
    due: false,
    older: null,
    ended: [],
  }),
  choices(w): Choice<Act>[] {
    const { sent, lent, game, had, older, clock } = w.state;
    const order = newest(w.snapshots.stavka.detail as Detail | null);
    const first = choice<Act>({ op: "report", seconds: 0, status: "moving" });
    if (lent === "soon") return [game.acked === null ? first : choice<Act>({ op: "grant" })];
    if (lent === null && sent.length === 0) {
      return game.acked === null ? [first, choice<Act>({ op: "script" })] : [first];
    }
    if (lent === "now") {
      const held = order !== undefined && baseOf(order) === null;
      if (held && sent.includes(order.command_id)) return [choice<Act>({ op: "revoke" })];
      return [choice<Act>({ op: w.state.met && !held ? "wait" : "fight" })];
    }
    // A newer order leaves with the game's next report.
    const newer = order?.command_id !== had?.id;
    const ends =
      lent === null &&
      !newer &&
      older !== null &&
      had !== null &&
      sent.includes(had.id) &&
      clock - had.at < IDLE_SECONDS;
    return [
      choice<Act>({ op: "report", seconds: 100, status: "idle" }, 2),
      choice<Act>({ op: "report", seconds: 100, status: "moving" }),
      choice<Act>({ op: "report", seconds: 400, status: "moving" }, 4),
      ...(newer && lent === null
        ? [choice<Act>({ op: "report", seconds: 0, status: "moving" }, 8)]
        : []),
      ...(ends ? [choice<Act>({ op: "report", seconds: 0, status: "idle", late: true }, 8)] : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    const order = newest(w.snapshots.stavka.detail as Detail | null);
    if (order !== undefined && order.command_id !== state.had?.id) {
      const keep = baseOf(order) === null ? NO_BASE_SECONDS : OVERDUE_SECONDS;
      state.older = state.had?.id ?? null;
      state.had = { id: order.command_id, at: state.clock, keep };
    }
    if (action.op === "script") {
      state.lent = "soon";
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: script(CARRY_ON, "hold") });
      return;
    }
    if (action.op === "grant") {
      state.lent = "now";
      w.hosts.stavka.send(grant(state.game.epoch, 100, 3_600_000));
      return;
    }
    if (action.op === "revoke") {
      state.lent = "no more";
      w.hosts.stavka.send({ as: "operator", method: "DELETE", path: "{session}/grant" });
      return;
    }
    const fights = action.op === "fight";
    state.met = fights;
    if (action.op === "wait") {
      w.hosts.stavka.send({ as: "wait", ms: 1_050 });
      return;
    }
    const { seconds, status } = fights ? { seconds: 0, status: "engaged" as const } : action;
    if (seconds > 0) w.hosts.stavka.send({ as: "clock", seconds });
    state.clock += seconds;
    if (!fights) state.metres += 100;
    const age = state.had === null ? 0 : state.clock - state.had.at;
    const receipts: Receipt[] = [];
    if (
      action.op === "report" &&
      action.late === true &&
      state.older !== null &&
      state.had !== null
    ) {
      receipts.push(
        { command_id: state.older, status: "failed", reason: "order_timeout" },
        { command_id: state.had.id, status: "completed" },
      );
      state.ended.push(state.older, state.had.id);
      state.older = null;
    }
    for (const id of state.sent) {
      if (!state.ended.includes(id)) receipts.push({ command_id: id, status: "accepted" });
    }
    const over = status === "idle" || state.ended.includes(state.had?.id ?? "");
    state.due = state.had !== null && age >= (over ? IDLE_SECONDS : state.had.keep);
    const only = group("g-only");
    const [x, y, z] = only.position;
    const position: Vector3 = [x + state.metres, y, z];
    const says = {
      groups: [{ ...only, position, status }],
      // More than 300 m from every base.
      contacts: fights ? [contact("e-1", only.id, [position[0] + 300, y, z + 100])] : [],
      events: fights ? [casualty(`ev-${state.game.next}`, only.id, position)] : [],
      resources: { manpower: 0 },
      receipts,
    };
    w.hosts.stavka.send(report(state.game, says));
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
    const { had, due, clock, lent } = w.state;
    const order = newest(w.snapshots.stavka.detail as Detail | null);
    // The model gives the orders while it is in command.
    if (had === null || order === undefined || lent === "soon" || lent === "now") return;
    assert(
      (order.command_id !== had.id) === due,
      "an-order-is-given-again-only-when-it-is-over",
      `${clock - had.at} s after ${had.id} the squad has ${order.command_id} (${order.status})`,
    );
  },
});
