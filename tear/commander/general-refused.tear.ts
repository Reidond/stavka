// Pass 1. "The general can do the same" (`PRODUCT.md` section 5.3, "A spent
// squad makes room for a new one"), when the game refuses. The cap is reached
// by worn squads, and either a player stands near every one of them or the
// engine's limit of active AI has no room for a new squad in the place of one:
// the game then keeps the old squad and raises no new one. The general orders a
// reinforcement whenever it is told that one is accepted. Every order that
// failed calls it again, so the next worn squad may not be offered at once:
// each would be a paid call within the minute, for as long as the players stay.
// The clock moves by a little less than a minute a step; the provider's
// answers are scripted.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { ScriptEntry } from "../support/stack.ts";
import { type Command, group, OBJECTIVES, type Receipt, type Vector3 } from "../support/wire.ts";
import type { Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { documentOf } from "./llm.ts";
import { grant, tierOf } from "./provider.ts";
import { CARRY_ON } from "./scripted.ts";
import { report } from "./standing.ts";

const [HQ] = OBJECTIVES;
/** How long a refusal counts, and how often the general is asked when nothing changes. */
const REFUSED_SECONDS = 300;
/** Past the general's interval of 45 s, and less than the minute after which a game counts as gone. */
const STEP_SECONDS = 50;

/** Why no squad leaves: a player would see it go, or a new one would not fit in its place. */
type Why = "player" | "room";
const REASONS = {
  player: { despawn_group: "cannot_despawn_now", spawn_group: "reinforcement_limit" },
  room: { despawn_group: "ai_limit", spawn_group: "ai_limit" },
} as const;

type Act =
  /** The first action: how many worn squads fill the cap, and why the game removes none. */
  | { readonly op: "start"; readonly squads: number; readonly why: Why }
  | { readonly op: "grant" }
  /** The game reports, and has carried out the orders of the last reply. */
  | { readonly op: "tick" }
  /** The same, most of a minute later. */
  | { readonly op: "later" };

interface State {
  game: Game;
  cap: number;
  why: Why;
  granted: boolean;
  squads: { readonly id: string; readonly position: Vector3 }[];
  arrived: Command[];
  /** Seconds the clock was moved, and what it was when the game refused last. */
  clock: number;
  refused: number | null;
  /** The general's calls before this step, and those before that refusal. */
  before: number;
  known: number;
}

const answer = (decision: unknown): ScriptEntry["answer"] => ({
  status: 200,
  json: {
    content: [{ type: "text", text: JSON.stringify(decision) }],
    stop_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 10 },
  },
});
const raise = {
  action: "reinforce",
  objective_id: HQ.id,
  intent: "A new squad for the headquarters.",
};
/** The general orders as many squads as it is told are accepted. */
const eager = (most: number): ReadonlyArray<ScriptEntry> =>
  Array.from({ length: most + 1 }, (_, left) => ({
    model: "anthropic/claude-sonnet-5.5",
    contains: `\\"reinforcements_left\\":${left}`,
    times: 0,
    answer: answer(
      left === 0 ? CARRY_ON : { ...CARRY_ON, orders: Array.from({ length: left }, () => raise) },
    ),
  }));

const stack = stavkaHost({}, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-refused",
  maxSteps: 18,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    cap: 0,
    why: "player",
    granted: false,
    squads: [],
    arrived: [],
    clock: 0,
    refused: null,
    before: 0,
    known: 0,
  }),
  choices({ state }): Choice<Act>[] {
    if (state.cap === 0) {
      return [2, 3].flatMap((squads) =>
        (["player", "room"] as const).map((why) => choice<Act>({ op: "start", squads, why })),
      );
    }
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    return [choice<Act>({ op: "tick" }), choice<Act>({ op: "later" }, 4)];
  },
  act(w, action) {
    const { state } = w;
    state.before = w.snapshots.stavka.scripted.length;
    if (action.op === "start") {
      state.cap = action.squads;
      state.why = action.why;
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: eager(action.squads) });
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
    const receipts: Receipt[] = [];
    for (const { command_id, type, params } of state.arrived) {
      const full = state.squads.length === state.cap;
      if (type === "spawn_group" && !full) {
        state.squads.push({ id: `g-${command_id}`, position: params["position"] as Vector3 });
        receipts.push({ command_id, status: "completed" });
      } else if (type === "spawn_group" || type === "despawn_group") {
        receipts.push({ command_id, status: "failed", reason: REASONS[state.why][type] });
        state.refused = state.clock;
        state.known = state.before;
      } else receipts.push({ command_id, status: "accepted" });
    }
    state.arrived = [];
    // Every squad is worn as soon as it is there.
    const groups = state.squads.map(({ id, position }): Row => ({
      ...group(id),
      position,
      strength: { current: 2, max: 6 },
      status: "defending",
    }));
    const resources = { manpower: 100, max_active_units: state.cap };
    w.hosts.stavka.send(report(state.game, { groups, receipts, resources }));
    // The Commander looks a quarter second after the report, and nothing shows before.
    w.hosts.stavka.send({ as: "wait", ms: 500 });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    if (call.as !== "game") return;
    const answered = acknowledged(state.game, call, reply as { status: number; body: unknown });
    if (answered !== null) state.arrived = [...answered.commands];
  },
  check(w) {
    const { state } = w;
    const calls = w.snapshots.stavka.scripted
      .map(({ model, body }) => ({ id: "", headers: { "cf-consn-model-id": model }, body }))
      .filter((call) => tierOf(call) === "general");
    if (state.refused === null) return;
    const ago = state.clock - state.refused;
    const told = calls
      .slice(state.before)
      .map((call) => documentOf(call) as { resources: { reinforcements_left: number } })
      .map(({ resources }) => resources.reinforcements_left);
    const shown = `${state.squads.length} worn squads, ${ago} s after the game refused (${state.why})`;
    assert(
      told.every((left) => left === (ago < REFUSED_SECONDS ? 0 : 1)),
      "no-other-squad-is-tried-at-once",
      `${shown}, the general is told that ${told.join()} reinforcements are accepted`,
    );
    assert(
      ago >= REFUSED_SECONDS || calls.length - state.known <= 1,
      "a-refusal-is-one-call",
      `${shown}, the general was called ${calls.length - state.known} times since`,
    );
  },
});
