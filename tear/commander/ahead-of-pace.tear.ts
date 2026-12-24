// Pass 1. "Under fire the general is paced to its grant" (`PRODUCT.md` section
// 5.3): a lost squad is the general's at once, however many requests that takes
// ahead of the pace. Afterwards the next call can be a quarter of an hour away,
// and "the rules command the squads until then". Here squads are lost one after
// the other, then two new ones appear and stand about. The clock moves by less
// than a minute a step; the general's answers are scripted: every squad defends
// the headquarters, and then nothing changes.
//
// - the-plan-stands: a squad that the general put at the headquarters gets no
//   other order, also while the rules command.
// - somebody-commands: a new squad has an order, or the general was asked about
//   it, by the third report after it appeared.
// - in-its-pace-the-general-commands: the rules give nothing while the general
//   is called on its interval.
// - a-lost-squad-is-the-generals: every loss is a call, also while the rules
//   command.
// - the-owner-reads-who-commands: with an order of the rules the session's
//   notes say until when they command, and the mode stays `llm`.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Command, type Detail, group, OBJECTIVES } from "../support/wire.ts";
import { full, type GameEvent, type Row } from "./field.ts";
import { acknowledged, type Game, newGame, squads } from "./game.ts";
import { grant } from "./provider.ts";
import { script } from "./scripted.ts";

/** The pace lets out six requests and then one every 15 minutes. */
const BUDGET = 12;
const GRANT_MS = 3 * 3_600_000;
const AT_ONCE = 6;
/** Past the 10 s after which a lost squad is answered. */
const LOSS_SECONDS = 15;
/** Past the interval of 45 s, and less than the minute after which a game counts as gone. */
const LATER_SECONDS = 50;

type Act =
  /** The first action: how many squads are lost before the new ones appear. */
  | { readonly op: "start"; readonly losses: number }
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  /** A squad is destroyed far from the others. */
  | { readonly op: "lose" }
  /** Most of a minute later; the first time the two new squads are there. */
  | { readonly op: "later" };

interface State {
  game: Game;
  losses: number;
  granted: boolean;
  lost: number;
  /** Reports since the new squads appeared; `null` before. */
  looks: number | null;
  /** The general's calls before this step, and those before the new squads appeared. */
  before: number;
  known: number;
  /** The squads the game was sent an order for since the grant. */
  ordered: string[];
  /** The newest order of each squad, by its kind, and the orders the game has not confirmed yet. */
  holds: Record<string, string>;
  unconfirmed: string[];
  /** Orders to a squad that already defended the headquarters. */
  turned: string[];
  /** This step reported a lost squad. */
  losing: boolean;
  /** The decisions of the rules before the grant. */
  ruled: number;
}

type Shown = Detail & { readonly notes: ReadonlyArray<{ readonly text: string }> };

const rulings = (detail: Detail): number =>
  detail.decisions.filter((entry) => entry.actor === "rule").length;

const [HQ] = OBJECTIVES;
/** More than the rules leave at one base. */
const SQUADS = squads("g-1", "g-2", "g-3", "g-4");
const NEW: ReadonlyArray<Row> = [group("g-new-1", 4), group("g-new-2", 5)];
const PLAN = {
  intent: "Hold the headquarters.",
  orders: SQUADS.map(({ id }) => ({
    action: "defend",
    group_id: id,
    objective_id: HQ.id,
    intent: `Hold the headquarters with ${id}.`,
  })),
  standing_orders: [],
};

const stack = stavkaHost({}, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-ahead-of-pace",
  maxSteps: 15,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    losses: 0,
    granted: false,
    lost: 0,
    looks: null,
    before: 0,
    known: 0,
    ordered: [],
    holds: {},
    unconfirmed: [],
    turned: [],
    losing: false,
    ruled: 0,
  }),
  choices({ state }): Choice<Act>[] {
    if (state.losses === 0) {
      return [2, AT_ONCE, AT_ONCE + 1].map((losses) => choice<Act>({ op: "start", losses }));
    }
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    if (state.lost < state.losses) return [choice<Act>({ op: "lose" })];
    return [
      choice<Act>({ op: "later" }, 5),
      ...(state.looks !== null && state.looks > 1 ? [choice<Act>({ op: "lose" })] : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    state.before = w.snapshots.stavka.scripted.length;
    state.losing = action.op === "lose";
    if (action.op === "start") {
      state.losses = action.losses;
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: script(PLAN, "hold") });
      return;
    }
    if (action.op === "grant") {
      state.granted = true;
      state.ruled = rulings(w.snapshots.stavka.detail as Detail);
      w.hosts.stavka.send(grant(state.game.epoch, BUDGET, GRANT_MS));
      w.hosts.stavka.send({ as: "wait", ms: 500 });
      return;
    }
    const events: GameEvent[] = [];
    if (action.op === "lose") {
      state.lost += 1;
      events.push({
        id: `lost-${state.lost}`,
        type: "group_destroyed",
        timestamp: 1_796_926_017,
        significance: "urgent",
        group_id: `g-lost-${state.lost}`,
        position: [2208, 53, 2909],
      });
      w.hosts.stavka.send({ as: "clock", seconds: LOSS_SECONDS });
    }
    if (action.op === "later") {
      if (state.looks === null) state.known = state.before;
      state.looks = (state.looks ?? 0) + 1;
      w.hosts.stavka.send({ as: "clock", seconds: LATER_SECONDS });
    }
    // A squad that carries out its order to defend says so.
    const groups = (state.looks === null ? SQUADS : [...SQUADS, ...NEW]).map((squad) =>
      state.holds[squad.id] === "defend_group" ? { ...squad, status: "defending" as const } : squad,
    );
    const receipts = state.unconfirmed
      .splice(0)
      .map((command_id) => ({ command_id, status: "accepted" }) as const);
    w.hosts.stavka.send(full(state.game, { groups, events, receipts }));
    // The Commander looks a quarter second after the report, and nothing shows before.
    w.hosts.stavka.send({ as: "wait", ms: 500 });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    if (call.as !== "game") return;
    const answered = acknowledged(state.game, call, reply as { status: number; body: unknown });
    for (const command of (answered?.commands ?? []) as ReadonlyArray<Command>) {
      const squad = String(command.params["group_id"]);
      state.unconfirmed.push(command.command_id);
      if (state.granted) {
        state.ordered.push(squad);
        if (state.holds[squad] === "defend_group") {
          state.turned.push(`${command.command_id}: ${command.type} to ${squad}`);
        }
      }
      state.holds[squad] = command.type;
    }
  },
  check(w) {
    const { state } = w;
    if (!state.granted) return;
    const { looks, before, known, losing, ruled } = state;
    const calls = w.snapshots.stavka.scripted.length;
    const detail = w.snapshots.stavka.detail as Shown;
    const byRules = rulings(detail) - ruled;
    expect(detail.summary.mode, "the-mode-stays-llm").toEqual("llm");
    expect(state.turned, "the-plan-stands").toEqual([]);
    assert(
      looks === null ||
        looks < 3 ||
        calls > known ||
        NEW.every(({ id }) => state.ordered.includes(id)),
      "somebody-commands",
      `${looks} reports after two squads appeared the general was not asked, and orders went to ${state.ordered.join() || "none"}`,
    );
    assert(
      byRules === 0 || calls >= AT_ONCE,
      "in-its-pace-the-general-commands",
      `the rules decided ${byRules} times when ${calls} of ${BUDGET} requests were used`,
    );
    if (losing) expect(calls - before, "a-lost-squad-is-the-generals").toEqual(1);
    assert(
      byRules === 0 || detail.notes.some(({ text }) => text.startsWith("the rules command")),
      "the-owner-reads-who-commands",
      `the rules decided ${byRules} times and the notes say nothing of it`,
    );
  },
});
