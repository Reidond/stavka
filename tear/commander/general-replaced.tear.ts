// Pass 1. What the general is told became of its own orders. "A new order makes
// the addon fail the group's running one" (`PRODUCT.md` section 5.3): the game
// ends it as `superseded`, and its document says "replaced by a newer order",
// which its instructions call no failure. An order the game gave up is one. A
// general that reads each change of its mind as a failure takes back a good
// plan. It sends g-alpha somewhere else each time; a call of the general's is
// open at every report, so each document is made by its answer. The squad
// appears only under the grant: the rules order none.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, OBJECTIVES, type Receipt, sequence } from "../support/wire.ts";
import { full } from "./field.ts";
import { acknowledged, type Game, newGame, squads } from "./game.ts";
import { documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { decision, grant, type Order, tierOf } from "./provider.ts";

const [HQ, AIRPORT] = OBJECTIVES;
const SQUAD = "g-alpha";

/** Each is another order than the one before it. */
const ORDERS: ReadonlyArray<Order> = [
  { action: "attack", group_id: SQUAD, objective_id: AIRPORT.id },
  { action: "defend", group_id: SQUAD, objective_id: HQ.id },
  { action: "move", group_id: SQUAD, position: [1300, 3200] },
];

type Act =
  | { readonly op: "grant" }
  /** Until the general is asked again. */
  | { readonly op: "wait" }
  | { readonly op: "decide"; readonly call: string }
  /** The next report; `fails`: the game gives the running order up. */
  | { readonly op: "tick"; readonly fails: boolean };

interface State {
  game: Game;
  decided: number;
  /** The game reported since the general's last answer. */
  reported: boolean;
  /** The order the squad carries out, and what the game has to say of its orders. */
  running: string | null;
  receipts: Receipt[];
  /** How many orders the game has said it gave up, and how many were replaced. */
  failed: number;
  replaced: number;
  /** The newest call of the general before this step, and before the grant: of an earlier trial. */
  top: number;
  foreign: number | null;
}

/** What this test reads of the general's document. */
interface Document {
  readonly recent_decisions: ReadonlyArray<{ readonly orders: ReadonlyArray<string> }>;
}

const generals = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "general");

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-replaced",
  maxSteps: 14,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    decided: 0,
    reported: false,
    running: null,
    receipts: [],
    failed: 0,
    replaced: 0,
    top: 0,
    foreign: null,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const { foreign } = state;
    if (state.game.acked === null) return [choice<Act>({ op: "tick", fails: false })];
    if (foreign === null) return [choice<Act>({ op: "grant" })];
    const call = generals(w.calls).find(({ id }) => sequence(id) > foreign);
    if (call === undefined) return [choice<Act>({ op: "wait" })];
    return [
      choice<Act>({ op: "tick", fails: false }, 2),
      ...(state.running === null ? [] : [choice<Act>({ op: "tick", fails: true })]),
      ...(state.reported ? [choice<Act>({ op: "decide", call: call.id }, 4)] : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    state.top = Math.max(state.top, ...generals(w.calls).map((call) => sequence(call.id)));
    if (action.op === "grant") {
      state.foreign = state.top;
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "wait") {
      w.hosts.stavka.send({ as: "wait", ms: 300 });
      return;
    }
    if (action.op === "decide") {
      const order = ORDERS[state.decided % ORDERS.length]!;
      state.decided += 1;
      state.reported = false;
      w.services["llm"]?.reply(action.call, decision([order]));
      return;
    }
    state.reported = state.foreign !== null;
    if (action.fails && state.running !== null) {
      state.receipts = state.receipts.filter((row) => row.command_id !== state.running);
      state.receipts.push({
        command_id: state.running,
        status: "failed",
        reason: "destination_not_reached",
      });
      state.running = null;
    }
    const { receipts } = state;
    state.receipts = [];
    state.failed += receipts.filter((row) => row.reason === "destination_not_reached").length;
    state.replaced += receipts.filter((row) => row.reason === "superseded").length;
    const groups = state.foreign === null ? [] : squads(SQUAD);
    w.hosts.stavka.send(full(state.game, { groups, receipts, resources: { manpower: 0 } }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { readonly status: number; readonly body: unknown };
    for (const command of acknowledged(state.game, sent.action as Call, answer)?.commands ?? []) {
      if (command.command_id === state.running) continue;
      if (state.running !== null) {
        state.receipts.push({ command_id: state.running, status: "failed", reason: "superseded" });
      }
      state.receipts.push({ command_id: command.command_id, status: "accepted" });
      state.running = command.command_id;
    }
  },
  check(w) {
    const { state } = w;
    const asked = generals(w.calls).find((call) => sequence(call.id) > state.top);
    if (asked === undefined || (w.snapshots.stavka.detail as Detail | null) === null) return;
    // Before the grant a call can only be of an earlier trial's session.
    if (state.foreign === null || state.decided === 0) return;
    const { recent_decisions: recent } = documentOf(asked) as Document;
    const told = recent.flatMap(({ orders }) => orders);
    const saying = (word: string) => told.filter((order) => order.includes(word)).length;
    assert(
      saying("failed") === state.failed && saying("replaced") === state.replaced,
      "only-an-order-that-failed-is-called-failed",
      `the game gave up ${state.failed} order(s) and ended ${state.replaced} that newer ones replaced, and ${asked.id} is told ${JSON.stringify(told)}`,
    );
  },
});
