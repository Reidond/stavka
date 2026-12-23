// Pass 1. The addon stops its bridge for good on a refused game call, but for a
// tick the app could not read, and logs the HTTP status only, so the owner's
// session says why
// (`packages/commander-api/README.md`, "`refusal`").
//
// - refused-as-the-rule-says: each of these calls is refused, by the app or by
//   the Commander, with the status the addon goes by.
// - refusal-is-shown: after a refused call the session names that call, its
//   status and whether the app could not read it, also once the Durable Object
//   has been evicted. A call of an earlier epoch, or of none that can be read,
//   changes nothing while the running one is connected.
// - accepted-again-is-shown: after an accepted connect or tick it names none,
//   also when that tick is an earlier one sent again.
// - no-word-of-the-game: nothing the refused body said is in the session.
// - a-refusal-starts-nothing: a refused call of an unknown session leaves none,
//   and one of a known session leaves its epoch and its last tick.
import { assert, type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, type Snap, stavkaHost } from "../support/host.ts";
import { connect, type Detail, disconnect, fullTick } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, SQUADS, tick } from "./game.ts";

type GameCall = "connect" | "tick" | "disconnect";
const CALLS: ReadonlyArray<GameCall> = ["connect", "tick", "disconnect"];

type Why =
  /** A key the protocol does not have: the app refuses it. */
  | "unknown key"
  /** The same from an earlier epoch, or with an epoch that is none. */
  | "unknown key, old epoch"
  | "unknown key, no epoch"
  /** An epoch below the session's. */
  | "old epoch"
  /** An epoch more than a day ahead of the clock. */
  | "epoch ahead"
  /** A tick id already answered, with another body. */
  | "used tick id";

type Act =
  | { readonly op: "tick" }
  /** The last accepted tick once more, as after a lost reply. */
  | { readonly op: "again" }
  | { readonly op: "restart" }
  /** The game goes away; what it was refused before stays. */
  | { readonly op: "leave" }
  | { readonly op: "evict" }
  | { readonly op: "refused"; readonly call: GameCall; readonly why: Why };

/** Only the refused body says this. */
const WORD = "word-of-the-game";
const STATUS: Readonly<Record<Why, number>> = {
  "unknown key": 400,
  "unknown key, old epoch": 400,
  "unknown key, no epoch": 400,
  "old epoch": 409,
  "epoch ahead": 400,
  "used tick id": 409,
};

/** The app cannot read the call, so the Commander never has it. */
const unread = (why: Why): boolean => why.startsWith("unknown key");
/** Nothing says that the call is of the epoch that runs. */
const astray = (why: Why): boolean => why.endsWith("old epoch") || why.endsWith("no epoch");

interface Stood {
  readonly epoch: number;
  readonly tick: number | null;
}

interface State {
  game: Game;
  /** The last tick of this mission, once it was accepted. */
  accepted: Call | null;
  /** The refusal the session must show; `null` for none. */
  refused: {
    readonly call: GameCall;
    readonly status: number;
    readonly undecoded: boolean;
  } | null;
  /** Where the session stood before the last call, when that was a refused one. */
  stood: Stood | "no session" | null;
  /** The status the call in flight must be answered with. */
  status: number;
}

const stoodOf = (snap: Snap | undefined): Stood | "no session" => {
  if (snap?.status !== 200) return "no session";
  const { summary } = snap.detail as Detail;
  return { epoch: summary.mission_epoch, tick: summary.last_tick_id };
};

const connectedIn = (snap: Snap | undefined): boolean =>
  snap?.status === 200 && (snap.detail as Detail).summary.connected;

const bodyOf = (call: GameCall, epoch: number, tickId: number): Readonly<Record<string, unknown>> =>
  call === "connect"
    ? connect(epoch)
    : call === "tick"
      ? fullTick({ epoch, tickId, groups: SQUADS, manpower: 7 })
      : disconnect(epoch, "shutdown");

const refusedCall = (game: Game, call: GameCall, why: Why): Call => {
  const body =
    why === "used tick id"
      ? bodyOf(call, game.epoch, game.acked ?? 0)
      : why === "old epoch" || why === "unknown key, old epoch"
        ? bodyOf(call, game.epoch - 1, game.next)
        : why === "epoch ahead"
          ? bodyOf(call, 2_147_483_647, game.next)
          : bodyOf(call, game.epoch, game.next);
  return {
    as: "game",
    call,
    body: {
      ...body,
      ...(unread(why) ? { [WORD]: WORD } : {}),
      ...(why === "unknown key, no epoch" ? { mission_epoch: WORD } : {}),
    },
  };
};

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-refusal-shown",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    accepted: null,
    refused: null,
    stood: null,
    status: 200,
  }),
  choices(w): Choice<Act>[] {
    const { game, accepted, refused } = w.state;
    const known = w.snapshots.stavka?.status === 200;
    const connected = connectedIn(w.snapshots.stavka);
    const refuse = (why: Why, calls: ReadonlyArray<GameCall>): Choice<Act>[] =>
      calls.map((call) => choice<Act>({ op: "refused", call, why }));
    return [
      choice<Act>({ op: "restart" }, known ? 1 : 8),
      ...(known ? refuse("old epoch", CALLS) : []),
      ...(known ? refuse("unknown key, old epoch", CALLS) : []),
      ...(known ? refuse("unknown key, no epoch", ["tick"]) : []),
      ...(connected ? [choice<Act>({ op: "tick" }, 4), choice<Act>({ op: "leave" }, 2)] : []),
      ...(refused === null ? [] : [choice<Act>({ op: "evict" })]),
      ...refuse("unknown key", CALLS),
      ...refuse("epoch ahead", ["connect", "tick"]),
      ...(game.acked === null ? [] : refuse("used tick id", ["tick"])),
      ...(accepted === null || !connected
        ? []
        : [choice<Act>({ op: "again" }, refused === null ? 1 : 4)]),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { stavka } = w.hosts;
    state.stood = null;
    if (action.op === "evict") return void stavka.send({ as: "evict" });
    if (action.op === "leave") {
      state.status = 200;
      const body = disconnect(state.game.epoch, "shutdown");
      return void stavka.send({ as: "game", call: "disconnect", body });
    }
    if (action.op !== "refused") {
      state.status = 200;
      state.refused = null;
      if (action.op === "again") return void stavka.send(state.accepted as Call);
      if (action.op === "tick") {
        state.accepted = tick(state.game, {});
        return void stavka.send(state.accepted);
      }
      state.accepted = null;
      return void stavka.send(restart(state.game));
    }
    const { call, why } = action;
    state.stood = stoodOf(w.snapshots.stavka);
    state.status = STATUS[why];
    // A session the Commander does not know has nowhere to say it.
    const straggler = astray(why) && connectedIn(w.snapshots.stavka);
    if (state.stood !== "no session" && !straggler)
      state.refused = { call, status: STATUS[why], undecoded: unread(why) };
    stavka.send(refusedCall(state.game, call, why));
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    if (call.as !== "game") return;
    const answer = reply as { status: number; body: unknown };
    expect(answer.status, "refused-as-the-rule-says").toEqual(w.state.status);
    acknowledged(w.state.game, call, answer);
  },
  check(w) {
    const { refused, stood } = w.state;
    const snap = w.snapshots.stavka;
    if (stood !== null) expect(stoodOf(snap), "a-refusal-starts-nothing").toEqual(stood);
    if (snap.status !== 200) return;
    const { summary } = snap.detail as Detail;
    const shown = summary.refusal;
    if (refused === null) {
      expect(shown ?? null, "accepted-again-is-shown").toEqual(null);
      return;
    }
    expect(
      shown === undefined
        ? null
        : { call: shown.call, status: shown.status, undecoded: shown.undecoded },
      "refusal-is-shown",
    ).toEqual(refused);
    assert(
      (shown?.message ?? "") !== "" && !JSON.stringify(snap.detail).includes(WORD),
      "no-word-of-the-game",
      `the session says: ${JSON.stringify(shown)}`,
    );
  },
});
