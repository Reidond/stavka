// Pass 1. The native seat while the general cannot be asked (`PRODUCT.md`
// sections 5.3, 7 and 8). A reply that says `degraded` has the game lend the
// seat to its own AI commander, and one that says `llm` has it take the seat
// back, which cancels the Seize tasks the AI made and nobody took. So once a
// key is rejected the replies say `degraded` until the general has answered
// again. It is tried again after 120 s, then after twice as long each time, 15
// minutes at most (section 5.3), although a game that has lent the seat lists
// no option. The model moves the clock.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Detail } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { debrief, grant, refusal, seatDecision } from "./provider.ts";
import { type Seat, seatCalls, seatConnect, seatTick, SEIZE_AIRPORT } from "./seat.ts";

type Act =
  | { readonly op: "connect" | "grant" | "tick" }
  /** Time passes, and the game reports again. */
  | { readonly op: "later" }
  /** The rest of the pause passes, and the game goes on reporting. */
  | { readonly op: "pause over" }
  | { readonly op: "general"; readonly call: string; readonly how: "well" | "refused" }
  /** An earlier trial's session still asks for its debrief. */
  | { readonly op: "debrief"; readonly call: string };

interface State {
  game: Game;
  connected: boolean;
  /** Seconds since the general's last answer was a refusal; `null` when it was not. */
  refused: number | null;
  /** The refusals since the general last answered. */
  refusals: number;
  /** The game has lent the seat: the last reply said `degraded`. */
  lent: boolean;
  revision: number;
}

/** Less than the minute of silence after which the game counts as gone. */
const STEP_SECONDS = 50;

/** "120 s, doubling to 900 s". */
const pauseSeconds = (refusals: number): number => Math.min(120 * 2 ** (refusals - 1), 900);

const stack = stavkaHost(GENERAL_ALWAYS_CALLS, undefined, true);

const seat = ({ revision, lent }: State): Seat => ({
  revision,
  seat: "vacant",
  options: lent ? [] : [SEIZE_AIRPORT],
});

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-lent-seat",
  maxSteps: 14,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    connected: false,
    refused: null,
    refusals: 0,
    lent: false,
    revision: 1,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const seats = seatCalls(w.calls).map(({ call }) => call.id);
    const other = w.calls.find(({ id }) => !seats.includes(id));
    if (other !== undefined) return [choice<Act>({ op: "debrief", call: other.id })];
    if (!state.connected) return [choice<Act>({ op: "connect" })];
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail?.summary.grant === null) return [choice<Act>({ op: "grant" })];
    const [asked] = seats;
    return [
      choice<Act>({ op: "tick" }),
      ...(asked === undefined
        ? [
            choice<Act>({ op: "later" }, 4),
            ...(state.refused === null ? [] : [choice<Act>({ op: "pause over" }, 8)]),
          ]
        : [
            choice<Act>({ op: "general", call: asked, how: "refused" }, 12),
            choice<Act>({ op: "general", call: asked, how: "well" }, 3),
          ]),
    ];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "connect") {
      state.connected = true;
      w.hosts.stavka.send(seatConnect(state.game.epoch));
      return;
    }
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 1000, 3_500_000));
      return;
    }
    if (action.op === "debrief") {
      w.services["llm"]?.reply(action.call, debrief());
      return;
    }
    if (action.op === "general") {
      state.refused = action.how === "refused" ? 0 : null;
      state.refusals = action.how === "refused" ? state.refusals + 1 : 0;
      const answer = action.how === "refused" ? refusal() : seatDecision("Wait.", null);
      w.services["llm"]?.reply(action.call, answer);
      return;
    }
    const left = pauseSeconds(state.refusals) - (state.refused ?? 0);
    const steps = { tick: 0, later: 1, "pause over": Math.ceil(left / STEP_SECONDS) }[action.op];
    // Whole reports: each leaves before the reply to the one before is here.
    const report = () => {
      w.hosts.stavka.send(seatTick(state.game, seat(state), { whole: steps > 1 }));
    };
    for (let step = 1; step <= steps; step += 1) {
      if (state.refused !== null) state.refused += STEP_SECONDS;
      w.hosts.stavka.send({ as: "clock", seconds: STEP_SECONDS });
      if (step < steps) report();
    }
    // The Commander looks a quarter second after the report, and nothing shows before.
    if (steps > 0) w.hosts.stavka.send({ as: "wait", ms: 500 });
    report();
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { status: number; body: unknown };
    const heard = acknowledged(state.game, sent.action as Call, answer);
    if (heard === null) return;
    const { mode } = heard.commander_status;
    const granted = (w.snapshots.stavka.detail as Detail | null)?.summary.grant != null;
    const due = !granted ? "rule" : state.refused === null ? "llm" : "degraded";
    assert(
      mode === due,
      "the-seat-is-taken-back-only-for-a-general-that-answers",
      `the game is told ${mode} where ${due} is due; ${state.refused === null ? "the general was not refused" : `it was refused ${state.refused} s ago and has not answered since`}`,
    );
    if (state.lent !== (mode === "degraded")) {
      state.lent = !state.lent;
      state.revision += 1;
    }
  },
  check(w) {
    const { refused, refusals } = w.state;
    const { degradedForMs } = w.snapshots.stavka;
    if (refused === null || degradedForMs === null) return;
    assert(
      degradedForMs === pauseSeconds(refusals) * 1000,
      "the-pause-doubles-up-to-fifteen-minutes",
      `after ${refusals} refusal(s) in a row the general is to be tried again in ${degradedForMs / 1000} s`,
    );
    const asked = seatCalls(w.calls).length > 0;
    assert(
      asked === refused * 1000 >= degradedForMs,
      "a-lent-seat-has-the-general-tried-again",
      `${refused} s after the refusal, with a pause of ${degradedForMs / 1000} s, the general was ${asked ? "" : "not "}asked`,
    );
  },
});
