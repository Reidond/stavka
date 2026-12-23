// Pass 1. The owner can have the Commander forget a session whose game is not
// connected (`packages/commander-api/README.md`, "`forgetSession`"): what it
// stored and its row in the list go, and the game is not touched.
//
// - forget-as-the-session-stands: a forget answers 200 for a session that is
//   not connected, 409 `SESSION_CONNECTED` for one that is, and 404 where there
//   is none.
// - connected-is-kept: a refused forget leaves the session where it was.
// - forgotten-is-gone: after a forget the owner's read of the session is a 404.
// - row-goes-with-it: between two looks at the list, it has one row more for
//   each session a game started and one less for each forget that was taken.
//   The host leaves the session id out of what a model reads, so the rows are
//   counted; a model's stack has no other game.
// - a-game-starts-anew: a game that connects afterwards is accepted, also with
//   an epoch below the forgotten session's, and the session shows that epoch
//   and no decision, command, receipt or earlier match of the one before.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, type Snap, stavkaHost } from "../support/host.ts";
import { connect, type Detail, disconnect, errorCode } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart, tick } from "./game.ts";

type Act =
  | { readonly op: "tick" }
  | { readonly op: "restart" }
  /** The game process stops. */
  | { readonly op: "leave" }
  | { readonly op: "forget" }
  /** The owner reads the list of sessions. */
  | { readonly op: "look" };

interface State {
  game: Game;
  /** What the forget in flight must answer, from what the session showed before it. */
  expected: { status: number; code: string | null };
  /** The session was forgotten and nothing was sent since. */
  forgotten: boolean;
  /** Where the session stood before the last action, when that was a forget that must be refused. */
  kept: Stood | null;
  /** How many rows the list had at the owner's last look; `null` before the first. */
  listed: number | null;
  /** The rows that came and went since: +1 for a session a game started, -1 for a forget taken. */
  since: number;
  /** The last action was the connect that started a session. */
  anew: boolean;
}

interface Stood {
  readonly epoch: number;
  readonly tick: number | null;
  readonly connected: boolean;
}

const stood = (detail: Detail): Stood => ({
  epoch: detail.summary.mission_epoch,
  tick: detail.summary.last_tick_id,
  connected: detail.summary.connected,
});

/** The session as the owner reads it; before the first look of a trial there is none. */
const seen = (snap: Snap | undefined): Pick<Snap, "status" | "detail"> =>
  snap ?? { status: 404, detail: null };

/** The matches of earlier epochs that the session shows (`earlier_matches`). */
const earlierMatches = (detail: Detail): number =>
  (detail as { readonly earlier_matches?: ReadonlyArray<unknown> }).earlier_matches?.length ?? 0;

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-session-forget",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    expected: { status: 404, code: "SESSION_NOT_FOUND" },
    forgotten: false,
    kept: null,
    listed: null,
    since: 0,
    anew: false,
  }),
  choices(w): Choice<Act>[] {
    const shown = seen(w.snapshots.stavka);
    if (shown.status !== 200) {
      // No session: a game starts one, and a forget finds none.
      return [
        choice<Act>({ op: "restart" }, 6),
        choice<Act>({ op: "forget" }),
        choice<Act>({ op: "look" }),
      ];
    }
    // Weighted towards a session that has something to lose when it is
    // forgotten: a tick, then a second epoch, then the game leaves.
    const detail = shown.detail as Detail;
    const { connected, last_tick_id: ticked } = detail.summary;
    const played = earlierMatches(detail) > 0;
    return [
      choice<Act>({ op: "tick" }, connected && ticked === null && !played ? 6 : 1),
      choice<Act>({ op: "restart" }, connected && ticked !== null && !played ? 6 : 1),
      choice<Act>({ op: "leave" }, connected && played ? 6 : 2),
      choice<Act>({ op: "forget" }, connected ? 2 : 6),
      choice<Act>({ op: "look" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    const shown = seen(w.snapshots.stavka);
    const detail = shown.detail as Detail | null;
    state.kept = null;
    state.anew = false;
    if (action.op === "look") return send({ as: "operator", method: "GET", path: "/sessions" });
    if (action.op === "forget") {
      const connected = detail?.summary.connected === true;
      state.expected =
        shown.status !== 200
          ? { status: 404, code: "SESSION_NOT_FOUND" }
          : connected
            ? { status: 409, code: "SESSION_CONNECTED" }
            : { status: 200, code: null };
      state.kept = detail !== null && connected ? stood(detail) : null;
      return send({ as: "operator", method: "DELETE", path: "{session}" });
    }
    if (shown.status !== 200) {
      // A game process of its own: its epoch is below any the forgotten session had.
      state.game = newGame();
      state.forgotten = false;
      state.anew = true;
      return send({ as: "game", call: "connect", body: connect(state.game.epoch) });
    }
    state.forgotten = false;
    if (action.op === "tick") return send(tick(state.game, {}));
    if (action.op === "restart") return send(restart(state.game));
    send({ as: "game", call: "disconnect", body: disconnect(state.game.epoch, "shutdown") });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const got = reply as { status: number; body: unknown };
    const call = sent.action as Call;
    if (call.as === "operator" && call.method === "DELETE") {
      expect({ status: got.status, code: errorCode(got) }, "forget-as-the-session-stands").toEqual(
        state.expected,
      );
      state.forgotten = got.status === 200;
      if (got.status === 200) state.since -= 1;
      return;
    }
    if (call.as === "operator") {
      const rows = (got.body as { sessions: ReadonlyArray<unknown> }).sessions.length;
      if (state.listed !== null) {
        expect(rows, "row-goes-with-it").toEqual(state.listed + state.since);
      }
      state.listed = rows;
      state.since = 0;
      return;
    }
    expect({ status: got.status, code: errorCode(got) }, "a-game-starts-anew").toEqual({
      status: 200,
      code: null,
    });
    if (state.anew && got.status === 200) state.since += 1;
    acknowledged(state.game, call, got);
  },
  check(w) {
    const { state } = w;
    const shown = w.snapshots.stavka;
    if (state.forgotten) expect(shown.status, "forgotten-is-gone").toEqual(404);
    const detail = shown.detail as Detail | null;
    if (state.kept !== null) {
      expect(detail === null ? null : stood(detail), "connected-is-kept").toEqual(state.kept);
    }
    if (detail !== null) {
      expect(detail.summary.mission_epoch, "a-game-starts-anew").toEqual(state.game.epoch);
    }
    if (detail !== null && state.anew) {
      expect(
        {
          tick: detail.summary.last_tick_id,
          decisions: detail.decisions.length,
          commands: detail.receipts.length,
          unmatched: detail.unmatched_receipts.length,
          earlier: earlierMatches(detail),
        },
        "a-game-starts-anew",
      ).toEqual({ tick: null, decisions: 0, commands: 0, unmatched: 0, earlier: 0 });
    }
  },
});
