// Pass 1. What the general is told of a base its attack got nowhere at
// (`PRODUCT.md` section 5.3): after five minutes near it without a capture the
// attack, or the sweep, is closed as `attack_stalled`, and the base counts as
// held by at least as many soldiers as were sent, whether anybody saw them or
// not. Until then, and no longer, the squad is told to be carrying it out. The
// general reads that number as `known_defenders`, so its instructions must not
// say that only enemies that were seen are in it. The clock moves by a little
// less than a minute a step; the provider's answers are scripted.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt } from "../support/wire.ts";
import { contact } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { documentOf } from "./llm.ts";
import { grant, tierOf } from "./provider.ts";
import { script } from "./scripted.ts";
import { report, standing } from "./standing.ts";

const [, AIRPORT] = OBJECTIVES;
const SQUAD = "g-alpha";
const [X, Y, Z] = AIRPORT.position;

const STALL_SECONDS = 300;
const STEP_SECONDS = 55;

/** The general sends the squad to the airport once and then changes nothing. */
const plan = (action: Action) => ({
  intent: "Take the airport.",
  orders: [{ action, group_id: SQUAD, objective_id: AIRPORT.id, intent: "Take it." }],
  standing_orders: [],
});
type Action = "attack" | "sweep";

type Act =
  /** The first action: how many defenders the squad sees when it arrives, and how it is sent. */
  | { readonly op: "start"; readonly seen: number; readonly action: Action }
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  /** Most of a minute passes, and the squad is still 200 m short of the airport. */
  | { readonly op: "later" };

interface State {
  game: Game;
  seen: number | null;
  action: Action;
  granted: boolean;
  /** What the game has to say of the orders it was sent, and the one the squad carries out. */
  receipts: Receipt[];
  running: string | null;
  /** Seconds the clock was moved, and what it was when the game accepted that order. */
  clock: number;
  accepted: number;
}

interface Document {
  readonly objectives: ReadonlyArray<{ readonly id: string; readonly known_defenders?: number }>;
}

const actions = ["attack", "sweep"] as const;

const stack = stavkaHost({}, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-stalled",
  maxSteps: 13,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    seen: null,
    action: "attack",
    granted: false,
    receipts: [],
    running: null,
    clock: 0,
    accepted: 0,
  }),
  choices({ state }): Choice<Act>[] {
    if (state.seen === null) {
      return actions.flatMap((action) =>
        [0, 2].map((seen) => choice<Act>({ op: "start", seen, action })),
      );
    }
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    return [choice<Act>({ op: "later" })];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "start") {
      state.seen = action.seen;
      state.action = action.action;
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: script(plan(action.action), "hold") });
      return;
    }
    if (action.op === "grant") {
      state.granted = true;
      w.hosts.stavka.send(grant(state.game.epoch, 100, 3_600_000));
      return;
    }
    if (action.op === "later") {
      w.hosts.stavka.send({ as: "clock", seconds: STEP_SECONDS });
      state.clock += STEP_SECONDS;
    }
    const { receipts } = state;
    state.receipts = [];
    if (receipts.some((row) => row.status === "accepted")) state.accepted = state.clock;
    const contacts = Array.from({ length: state.seen ?? 0 }, (_, index) =>
      contact(`e-${index}`, SQUAD, [X - index, Y, Z]),
    );
    const squad = { ...group(SQUAD), position: [X + 200, Y, Z], status: "engaged" } as const;
    w.hosts.stavka.send(
      report(state.game, { groups: [squad], contacts, receipts, resources: { manpower: 0 } }),
    );
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { status: number; body: unknown };
    const answered = acknowledged(state.game, sent.action as Call, answer);
    for (const { command_id: id } of answered?.commands ?? []) {
      // The addon ends the squad's running order for a newer one.
      if (state.running !== null) {
        state.receipts.push({ command_id: state.running, status: "failed", reason: "superseded" });
      }
      state.receipts.push({ command_id: id, status: "accepted" });
      state.running = id;
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const order = detail === null ? undefined : standing(detail)[0];
    if (order !== undefined && order.order.command.type === `${state.action}_group`) {
      const waited = order.status === "accepted" || order.status === "failed";
      const held = waited && order.command_id === state.running ? state.clock - state.accepted : 0;
      assert(
        (order.reason === "attack_stalled") === held >= STALL_SECONDS,
        "an-order-that-gets-nowhere-ends-after-five-minutes",
        `the ${state.action} has been held up for ${held} s, and is ${order.status} (${String(order.reason)})`,
      );
    }
    const calls = w.snapshots.stavka.scripted
      .map(({ model, body }) => ({ id: "", headers: { "cf-consn-model-id": model }, body }))
      .filter((call) => tierOf(call) === "general");
    const last = calls.at(-1);
    if (last === undefined || state.seen === null) return;
    const { objectives } = documentOf(last) as Document;
    const told = objectives.find((row) => row.id === AIRPORT.id)?.known_defenders ?? 0;
    const text = String((last.body as { inputs?: { system?: unknown } }).inputs?.system);
    const says = text.split("\n").find((line) => line.startsWith('- "known_defenders"')) ?? "";
    assert(
      told <= state.seen || says.includes("attack_stalled"),
      "the-instructions-say-who-is-counted",
      `${state.seen} defenders were ever seen, the document has ${told}, and the instructions say: ${says}`,
    );
    assert(
      told >= 6 || !JSON.stringify(documentOf(last)).includes("attack_stalled"),
      "a-stalled-attack-counts-as-defenders",
      `the document says that the attack of 6 soldiers stalled and has ${told} defenders`,
    );
  },
});
