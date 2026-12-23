// Pass 1. A game that was only silent goes on after the owner forgot its
// session (`packages/commander-api/README.md`, "`forgetSession`"). The addon
// connects once in a game process and waits up to a minute between failed
// requests, the minute after which the Commander calls a session not connected
// and lets the owner forget it. What the game sends next is then a tick, not a
// connect, and the addon stops for good on a 4xx. So the session that begins
// with that tick has to be what the game connected as: the native commander
// seat (`hq_mode`, `hq_squads`, `hq_construction`) and the doctrine.
//
// - the-game-goes-on: every tick of the game is answered 200, also the first
//   after a forget.
// - the-connect-is-kept: a session shows the doctrine and the seat that its
//   game connected with.
// - a-repeat-answers-the-same: a tick that is sent again is answered as it was
//   the first time.
// - forget-as-the-session-stands: a forget is answered by what the session
//   shows: 200 when it is not connected, 409 when it is, 404 when it is gone,
//   as after a forget that was taken.
import { assert, type Choice, choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, type Snap, stavkaHost } from "../support/host.ts";
import {
  connect,
  deltaTick,
  type Detail,
  errorCode,
  fullTick,
  type TickReply,
  tickReply,
} from "../support/wire.ts";
import { SQUADS } from "./game.ts";

/** What a connect says of the native commander seat. */
const SEATS = {
  squads: {},
  seat: { hq_mode: true },
  "seat with squads": { hq_mode: true, hq_squads: true },
  "seat that builds": { hq_mode: true, hq_squads: true, hq_construction: true },
} as const;
type Seat = keyof typeof SEATS;

const DOCTRINES = ["balanced", "aggressive", "defensive"] as const;
type Doctrine = (typeof DOCTRINES)[number];

type Act =
  | { readonly op: "connect"; readonly seat: Seat; readonly doctrine: Doctrine }
  | { readonly op: "tick" }
  /** The tick before, once more: the addon repeats a request that it got no answer to. */
  | { readonly op: "again" }
  /** The game sends nothing for over a minute. */
  | { readonly op: "silence" }
  | { readonly op: "forget" };

interface Game {
  readonly seat: Seat;
  readonly doctrine: Doctrine;
  next: number;
  /** The last tick the Commander answered; `null` before the first. */
  acked: number | null;
  /** The Commander asked for a full snapshot, or has none yet. */
  full: boolean;
}

interface State {
  game: Game | null;
  /** The last tick and what it was answered; `null` when the session it went to was forgotten since. */
  last: { call: Call; answer: { status: number; body: unknown } | null } | null;
  /** The tick in flight is `last`, sent again. */
  again: boolean;
  /** What the forget in flight must answer, from what the session showed before it. */
  expected: { status: number; code: string | null };
  /** A forget was taken since the game connected. */
  forgotten: boolean;
}

/** The session a tick starts after a forget knows nothing of the connect. */
const ISSUE = "https://github.com/Reidond/stavka/issues/294";

const EPOCH = 1;
const SILENCE_SECONDS = 61;

/** The seat as the game reports it in every tick of an `hq_mode` epoch: nobody in it, nothing to choose. */
const HQ = { revision: 1, seat: "vacant", options: [] };

/** The session as the owner reads it; before the first look of a trial there is none. */
const seen = (snap: Snap | undefined): Pick<Snap, "status" | "detail"> =>
  snap ?? { status: 404, detail: null };

const nextTick = (game: Game): Call => {
  const tickId = game.next;
  game.next += 1;
  const native = game.seat !== "squads";
  if (game.full || game.acked === null) {
    const body = fullTick({ epoch: EPOCH, tickId, groups: native ? [] : SQUADS });
    return {
      as: "game",
      call: "tick",
      body: native ? { ...body, snapshot: { ...body.snapshot, hq: HQ } } : body,
    };
  }
  const body = deltaTick({ epoch: EPOCH, tickId, sinceTick: game.acked });
  return {
    as: "game",
    call: "tick",
    body: native ? { ...body, changes: { ...body.changes, hq: HQ } } : body,
  };
};

const stack = stavkaHost({}, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-forget-seat",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({
    game: null,
    last: null,
    again: false,
    expected: { status: 404, code: "SESSION_NOT_FOUND" },
    forgotten: false,
  }),
  choices(w): Choice<Act>[] {
    const { game, last } = w.state;
    if (game === null) {
      return (Object.keys(SEATS) as Seat[]).flatMap((seat) =>
        DOCTRINES.map((doctrine) => choice<Act>({ op: "connect", seat, doctrine })),
      );
    }
    const again = last === null ? [] : [choice<Act>({ op: "again" })];
    const shown = seen(w.snapshots.stavka);
    // The session was forgotten: the game, which knows nothing of it, ticks on.
    if (shown.status !== 200) {
      return [choice<Act>({ op: "tick" }, 6), choice<Act>({ op: "forget" }), ...again];
    }
    const { connected, last_tick_id: ticked } = (shown.detail as Detail).summary;
    if (!connected) {
      return [choice<Act>({ op: "forget" }, 6), choice<Act>({ op: "tick" }), ...again];
    }
    return [
      choice<Act>({ op: "tick" }, ticked === null ? 6 : 2),
      choice<Act>({ op: "silence" }, ticked === null ? 1 : 6),
      choice<Act>({ op: "forget" }),
      ...again,
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    state.again = false;
    if (action.op === "connect") {
      state.game = {
        seat: action.seat,
        doctrine: action.doctrine,
        next: 0,
        acked: null,
        full: true,
      };
      return send({
        as: "game",
        call: "connect",
        body: { ...connect(EPOCH), doctrine: action.doctrine, ...SEATS[action.seat] },
      });
    }
    if (action.op === "silence") return send({ as: "clock", seconds: SILENCE_SECONDS });
    if (action.op === "forget") {
      const shown = seen(w.snapshots.stavka);
      state.expected =
        shown.status !== 200
          ? { status: 404, code: "SESSION_NOT_FOUND" }
          : (shown.detail as Detail).summary.connected
            ? { status: 409, code: "SESSION_CONNECTED" }
            : { status: 200, code: null };
      return send({ as: "operator", method: "DELETE", path: "{session}" });
    }
    if (action.op === "again" && state.last !== null) {
      state.again = true;
      return send(state.last.call);
    }
    if (state.game === null) return;
    state.last = { call: nextTick(state.game), answer: null };
    send(state.last.call);
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const got = reply as { status: number; body: unknown };
    if (call.as === "operator") {
      expect({ status: got.status, code: errorCode(got) }, "forget-as-the-session-stands").toEqual(
        state.expected,
      );
      // What the game sent before went to the session that is gone.
      if (got.status === 200) {
        state.last = null;
        state.forgotten = true;
      }
      return;
    }
    if (call.as !== "game") return;
    if (call.call === "connect") {
      assert(got.status === 200, "the-game-goes-on", `the connect was answered ${got.status}`);
      return;
    }
    if (state.again) {
      const first = state.last?.answer ?? null;
      if (first !== null) expect(got, "a-repeat-answers-the-same").toEqual(first);
      return;
    }
    if (state.last !== null) state.last.answer = got;
    if (state.forgotten && got.status === 400) {
      knownBug("a-forgotten-game-loses-its-connect", { issue: ISSUE });
    }
    assert(
      got.status === 200,
      "the-game-goes-on",
      `tick ${String(call.body["tick_id"])} was answered ${got.status} ${errorCode(got) ?? ""}`,
    );
    const answered = tickReply(got) as TickReply;
    if (state.game === null) return;
    state.game.acked = call.body["tick_id"] as number;
    state.game.full = answered.request_full_snapshot;
  },
  check(w) {
    const { game } = w.state;
    const shown = seen(w.snapshots.stavka);
    if (game === null || shown.status !== 200) return;
    const summary = (shown.detail as Detail).summary as Detail["summary"] & {
      readonly doctrine: string;
    };
    if (w.state.forgotten && summary.doctrine !== game.doctrine) {
      knownBug("a-forgotten-game-loses-its-connect", { issue: ISSUE });
    }
    expect(
      {
        doctrine: summary.doctrine,
        ...(summary.hq_mode === true ? { hq_mode: true } : {}),
        ...(summary.hq_squads === true ? { hq_squads: true } : {}),
        ...(summary.hq_construction === true ? { hq_construction: true } : {}),
      },
      "the-connect-is-kept",
    ).toEqual({ doctrine: game.doctrine, ...SEATS[game.seat] });
  },
});
