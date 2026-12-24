// Pass 1. When the native seat's options change in steps. A base falls, its
// task ends and the sites it opens follow a second or two apart, each step a
// new revision, and the game refuses a choice made from an older one. So the
// model is asked once the options have stood still for about 2 s, and after 8
// s when they do not (`PRODUCT.md` section 5.3, "The HQ seat's decisions").
// With construction the game lists the sites to build on only after a reply
// said the seat is granted, so no question comes before that. The model counts
// time from its own ticks: it reads the clock before it sends one. Options
// that do not stand still move the stack's clock instead of waiting.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import type { OpenCall } from "./llm.ts";
import { grant } from "./provider.ts";
import { type Seat, seatCalls, seatTick, SEIZE_AIRPORT, SEIZE_FARM } from "./seat.ts";

type Act =
  | { readonly op: "connect"; readonly building: boolean; readonly restless: boolean }
  | { readonly op: "grant" }
  /** A tick whose options are not those of the last one; a restless game's come `CHANGE_SECONDS` apart. */
  | { readonly op: "change" }
  | { readonly op: "same" }
  | { readonly op: "pass" };

interface State {
  game: Game;
  building: boolean;
  revision: number;
  granted: boolean;
  /** The options change every 2 s or sooner, without an end. */
  restless: boolean;
  /** How far this trial moved the clock, in ms. */
  moved: number;
  /** Clock readings, in ms: the last change, and the first of the run it belongs to. */
  changedAt: number | null;
  since: number;
  /** The question was due, or already there, when this step began: it says nothing of the step. */
  due: boolean;
  /** The newest model call when the trial began: earlier trials' are not this one's. */
  newest: number | null;
}

/**
 * The Commander waits 2.25 s after the last change (`HQ_QUIET_SECONDS`) and 8 s
 * after the first. No question may come sooner than QUIET_MS and BOUND_MS, and
 * one must have come by ASKED_BY_MS and BOUND_BY_MS. Changes farther apart
 * than RUN_MS are no longer one run.
 */
const [QUIET_MS, RUN_MS, ASKED_BY_MS] = [2_000, 2_600, 5_000];
const [BOUND_MS, BOUND_BY_MS] = [8_000, 13_000];
const PASS_MS = 1_300;
/** Until a reply told the game of the grant: longer than the Commander waits after a change. */
const UNTOLD_MS = 2_500;
/** Whole seconds: the stack's clock moves by no less. */
const CHANGE_SECONDS = 1;

const stack = stavkaHost(
  { GENERAL_INTERVAL_SECONDS: "0.1", GENERAL_MAX_SILENCE_SECONDS: "0.1" },
  undefined,
  true,
);

const seat = (revision: number): Seat => ({
  revision,
  seat: "vacant",
  options: revision % 2 === 0 ? [SEIZE_AIRPORT] : [SEIZE_AIRPORT, SEIZE_FARM],
});

/** The model was asked about the seat in this trial. */
const asked = (calls: ReadonlyArray<OpenCall>, newest: number): boolean =>
  seatCalls(calls).some(({ call }) => sequence(call.id) > newest);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-settle",
  maxSteps: 16,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    building: false,
    revision: 0,
    granted: false,
    restless: false,
    moved: 0,
    changedAt: null,
    since: 0,
    due: false,
    newest: null,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.newest === null) {
      return [
        choice<Act>({ op: "connect", building: false, restless: false }, 2),
        choice<Act>({ op: "connect", building: true, restless: false }, 2),
        choice<Act>({ op: "connect", building: false, restless: true }, 2),
      ];
    }
    if (asked(w.calls, state.newest)) return [];
    if (state.revision === 0) return [choice<Act>({ op: "change" })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    if (state.restless) return [choice<Act>({ op: "change" })];
    return [
      choice<Act>({ op: "pass" }, 3),
      choice<Act>({ op: "change" }),
      choice<Act>({ op: "same" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call) => w.hosts.stavka.send(call);
    let now = Date.now() + state.moved;
    state.due =
      (state.newest !== null && asked(w.calls, state.newest)) ||
      (state.changedAt !== null &&
        (now - state.changedAt >= QUIET_MS || now - state.since >= BOUND_MS));
    if (action.op === "connect") {
      state.newest = Math.max(0, ...w.calls.map((call) => sequence(call.id)));
      state.building = action.building;
      state.restless = action.restless;
      const more = action.building ? { hq_squads: true, hq_construction: true } : {};
      send({
        as: "game",
        call: "connect",
        body: { ...connect(state.game.epoch), hq_mode: true, ...more },
      });
      return;
    }
    if (action.op === "grant") {
      state.granted = true;
      // The game hears of it with the next reply only.
      if (state.building) state.changedAt = null;
      const call = grant(state.game.epoch, 20);
      const more = state.building ? { hq_squads: true, hq_construction: true } : {};
      send(call.as === "operator" ? { ...call, body: { ...call.body, ...more } } : call);
      return;
    }
    if (action.op === "pass") {
      return void send({ as: "wait", ms: state.changedAt === null ? UNTOLD_MS : PASS_MS });
    }
    if (action.op === "change" && state.restless && state.changedAt !== null) {
      state.moved += CHANGE_SECONDS * 1_000;
      now += CHANGE_SECONDS * 1_000;
      send({ as: "clock", seconds: CHANGE_SECONDS });
    }
    if (action.op === "change") state.revision += 1;
    if (action.op === "change" || state.changedAt === null) {
      if (state.changedAt === null || now - state.changedAt > RUN_MS) state.since = now;
      state.changedAt = now;
    }
    send(seatTick(state.game, seat(state.revision)));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    const { as } = sent.action as Call;
    assert(
      as === "wait" || as === "clock" || answer.status === 200,
      "accepted",
      `answered ${JSON.stringify(answer)}`,
    );
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    if (!state.granted) return;
    const now = Date.now() + state.moved;
    const was = asked(w.calls, state.newest ?? 0);
    assert(
      !was || state.changedAt !== null,
      "not-asked-before-the-game-knows-of-the-grant",
      "the model is asked and no reply has told the game of the grant",
    );
    if (state.changedAt === null) return;
    const [quiet, changing] = [now - state.changedAt, now - state.since];
    assert(
      !was || state.due || quiet >= QUIET_MS || changing >= BOUND_MS,
      "not-asked-while-the-options-change",
      `the model is asked ${quiet} ms after the options changed, ${changing} ms after they began to`,
    );
    assert(
      was || (quiet < ASKED_BY_MS && changing < BOUND_BY_MS),
      "asked-once-they-stand-still-or-after-the-bound",
      `the options stood still for ${quiet} ms, ${changing} ms after they began to change, and the model is not asked`,
    );
  },
});
