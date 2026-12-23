// Pass 1. The addon stops its bridge for good on a refused game call and logs
// the HTTP status only, so the owner's session says why
// (`packages/commander-api/README.md`, "`refusal`").
//
// - refused-as-the-rule-says: each of these calls is refused, by the app or by
//   the Commander, with the status the addon stops on.
// - refusal-is-shown: after a refused call the session names that call and its
//   status, also once the Durable Object has been evicted.
// - accepted-again-is-shown: after an accepted connect or tick it names none,
//   also when that tick is an earlier one sent again, or the connect came at
//   the same time as the refused call and was taken after it.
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
  /** A new mission connects while a tick id already answered comes with another body. */
  | { readonly op: "crossed" }
  | { readonly op: "restart" }
  | { readonly op: "evict" }
  | { readonly op: "refused"; readonly call: GameCall; readonly why: Why };

/** Only the refused body says this. */
const WORD = "word-of-the-game";
const STATUS: Readonly<Record<Why, number>> = {
  "unknown key": 400,
  "old epoch": 409,
  "epoch ahead": 400,
  "used tick id": 409,
};

interface Stood {
  readonly epoch: number;
  readonly tick: number | null;
}

interface State {
  game: Game;
  /** The last tick of this mission, once it was accepted. */
  accepted: Call | null;
  /** The refusal the session must show; `null` for none. */
  refused: { readonly call: GameCall; readonly status: number } | null;
  /** Where the session stood before the last call, when that was a refused one. */
  stood: Stood | "no session" | null;
  /** The status each call in flight must be answered with. */
  status: Partial<Record<GameCall, number>>;
  /** Whether the refused call and the connect in flight crossed. */
  crossed: boolean;
}

const stoodOf = (snap: Snap | undefined): Stood | "no session" => {
  if (snap?.status !== 200) return "no session";
  const { summary } = snap.detail as Detail;
  return { epoch: summary.mission_epoch, tick: summary.last_tick_id };
};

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
      : why === "old epoch"
        ? bodyOf(call, game.epoch - 1, game.next)
        : why === "epoch ahead"
          ? bodyOf(call, 2_147_483_647, game.next)
          : { ...bodyOf(call, game.epoch, game.next), [WORD]: WORD };
  return { as: "game", call, body };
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
    status: {},
    crossed: false,
  }),
  choices(w): Choice<Act>[] {
    const { game, accepted, refused } = w.state;
    const known = w.snapshots.stavka?.status === 200;
    const refuse = (why: Why, calls: ReadonlyArray<GameCall>): Choice<Act>[] =>
      calls.map((call) => choice<Act>({ op: "refused", call, why }));
    return [
      choice<Act>({ op: "restart" }, known ? 1 : 8),
      ...(known ? [choice<Act>({ op: "tick" }, 4), ...refuse("old epoch", CALLS)] : []),
      ...(refused === null ? [] : [choice<Act>({ op: "evict" })]),
      ...refuse("unknown key", CALLS),
      ...refuse("epoch ahead", ["connect", "tick"]),
      ...(game.acked === null ? [] : refuse("used tick id", ["tick"])),
      ...(accepted === null
        ? []
        : [
            choice<Act>({ op: "again" }, refused === null ? 1 : 4),
            choice<Act>({ op: "crossed" }, 4),
          ]),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { stavka } = w.hosts;
    state.stood = null;
    state.crossed = action.op === "crossed";
    if (action.op === "evict") return void stavka.send({ as: "evict" });
    if (action.op !== "refused") {
      state.status = { connect: 200, tick: action.op === "crossed" ? 409 : 200 };
      state.refused = null;
      if (action.op === "again") return void stavka.send(state.accepted as Call);
      if (action.op === "tick") {
        state.accepted = tick(state.game, {});
        return void stavka.send(state.accepted);
      }
      if (action.op === "crossed") stavka.send(refusedCall(state.game, "tick", "used tick id"));
      state.accepted = null;
      return void stavka.send(restart(state.game));
    }
    const { call, why } = action;
    state.stood = stoodOf(w.snapshots.stavka);
    state.status = { [call]: STATUS[why] };
    // A session the Commander does not know has nowhere to say it.
    if (state.stood !== "no session") state.refused = { call, status: STATUS[why] };
    stavka.send(refusedCall(state.game, call, why));
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    if (call.as !== "game") return;
    const { state } = w;
    const answer = reply as { status: number; body: { error?: { code: string } } };
    expect(answer.status, "refused-as-the-rule-says").toEqual(state.status[call.call]);
    acknowledged(state.game, call, answer);
    // The tick is of an epoch that has passed only when the connect was taken first.
    if (state.crossed && answer.body.error?.code === "STALE_EPOCH") {
      state.refused = { call: "tick", status: 409 };
    }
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
      shown === undefined ? null : { call: shown.call, status: shown.status },
      "refusal-is-shown",
    ).toEqual(refused);
    assert(
      (shown?.message ?? "") !== "" && !JSON.stringify(snap.detail).includes(WORD),
      "no-word-of-the-game",
      `the session says: ${JSON.stringify(shown)}`,
    );
  },
});
