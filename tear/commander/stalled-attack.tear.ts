// Pass 1. An attack that takes nothing (`PRODUCT.md` section 5.3): accepted,
// with its squad within 300 m of the base for five minutes and no capture
// running all that time, it is closed as `attack_stalled`. The base then
// counts as held by at least as many as attacked, too many for the only squad,
// until nobody has seen a defender there for ten minutes; then the squad is
// sent again. The model moves the clock through those minutes. Before the
// stall it mostly stays under a minute a step: a game silent for longer counts
// as gone, and with its return the five minutes begin again.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt, type Vector3 } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { attacks, baseOf, report, standing } from "./standing.ts";

const [, AIRPORT] = OBJECTIVES;
const STALL_SECONDS = 300;
const MEMORY_SECONDS = 600;
/** Longer than this without a report, and the game counts as gone. */
const GONE_SECONDS = 60;

interface Act {
  /** The time that passes before the game reports. */
  readonly seconds: number;
  /** 200 m or 600 m from the airport. */
  readonly squad: "there" | "on its way";
  readonly capture: boolean;
}

interface State {
  game: Game;
  /** Seconds the clock was moved. */
  clock: number;
  /** Orders the game was sent, and accepts with its next report. */
  sent: string[];
  /** The attack is accepted. */
  accepted: boolean;
  /** Since when the attack has been held up. */
  since: number | null;
  /** When it stalled. */
  stalled: number | null;
}

const METRES = { there: 200, "on its way": 600 } as const;
const place = (squad: Act["squad"]): Vector3 => [
  AIRPORT.position[0] + METRES[squad],
  38.2,
  AIRPORT.position[2],
];

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" }, undefined, true);

const isAttack = (row: ReturnType<typeof standing>[number] | undefined): boolean =>
  row !== undefined && attacks(row) && baseOf(row) === AIRPORT.id;

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-stalled-attack",
  maxSteps: 12,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    clock: 0,
    sent: [],
    accepted: false,
    since: null,
    stalled: null,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const idle = { seconds: 0, squad: "on its way", capture: false } as const;
    if (state.sent.length === 0) return [choice<Act>(idle)];
    // Half of the ten minutes and a little more.
    if (state.stalled !== null) return [choice<Act>({ ...idle, seconds: 310 })];
    const seconds = state.accepted ? 55 : 0;
    return [
      choice<Act>({ seconds, squad: "there", capture: false }, 12),
      choice<Act>({ seconds, squad: "there", capture: true }),
      choice<Act>({ seconds, squad: "on its way", capture: false }),
      ...(state.accepted
        ? [choice<Act>({ seconds: GONE_SECONDS + 5, squad: "there", capture: false }, 2)]
        : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    if (action.seconds > 0) w.hosts.stavka.send({ as: "clock", seconds: action.seconds });
    state.clock += action.seconds;
    state.accepted ||= state.sent.length > 0;
    if (state.stalled === null) {
      const heldUp = state.accepted && action.squad === "there" && !action.capture;
      const before = action.seconds > GONE_SECONDS ? null : state.since;
      state.since = heldUp ? (before ?? state.clock) : null;
      if (state.since !== null && state.clock - state.since >= STALL_SECONDS) {
        state.stalled = state.clock;
      }
    }
    const receipts: Receipt[] = state.sent.map((id) => ({ command_id: id, status: "accepted" }));
    // An idle squad would be given its order again after two minutes.
    const status = action.squad === "there" ? "engaged" : "moving";
    const groups = [{ ...group("g-only"), position: place(action.squad), status } as const];
    const says = { groups, resources: { manpower: 0 }, receipts };
    const airport = action.capture ? { capture_progress: 0.4 } : {};
    w.hosts.stavka.send(report(state.game, says, { [AIRPORT.id]: airport }));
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
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.game.acked === null) return;
    const order = standing(detail).find((row) => row.squad === "g-only");
    const open = order !== undefined && !["completed", "failed", "rejected"].includes(order.status);
    const due = state.stalled === null || state.clock - state.stalled >= MEMORY_SECONDS;
    assert(
      (open && isAttack(order)) === due,
      "a-stalled-attack-is-given-up-for-ten-minutes",
      `${state.clock} s in, held up since ${String(state.since)} s, stalled at ${String(state.stalled)} s: the squad's order is ${String(order?.order.command.type)}, ${String(order?.status)} (${String(order?.reason)})`,
    );
  },
});
