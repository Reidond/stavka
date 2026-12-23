// Pass 1. A receipt that comes after the Commander gave the order up. An
// order without a receipt is sent three times, 15 s apart, and is then closed
// as failed, `receipt_timeout` (`PRODUCT.md` section 5.2). The game may answer
// it after that: it does carry the order out, so its word is what the war room
// shows, from then on like that of any other order. The model moves the clock.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Detail, Receipt } from "../support/wire.ts";
import { ordered } from "./field.ts";
import { acknowledged, type Game, newGame, receiptsOf, tick } from "./game.ts";

type Act =
  | { readonly op: "tick" }
  /** The 15 s pass after which an unanswered order is sent again. */
  | { readonly op: "silence" }
  | {
      readonly op: "receipt";
      readonly id: string;
      readonly status: Receipt["status"];
      readonly reason?: string;
    };

interface State {
  game: Game;
  /** How often each order was sent. */
  sent: Record<string, number>;
  /** The time has passed, and the game has not reported since. */
  silent: boolean;
  /** This tick is the first one after that time. */
  due: boolean;
  /** The war room has shown the orders as given up. */
  gaveUp: boolean;
  said: Record<string, Receipt>;
}

/** The protocol lets a failure come without its reason. */
const BARE_FAILURE = { status: "failed" } as const;
const ANSWERS = [
  { status: "accepted" },
  { status: "completed" },
  { status: "failed", reason: "order_timeout" },
  BARE_FAILURE,
] as const;

/** "Three attempts in all." */
const ATTEMPTS = 3;

const stack = stavkaHost({}, undefined, true);

const shown = (detail: Detail | null, id: string) =>
  detail === null ? undefined : ordered(detail).find((row) => row.command_id === id);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-late-receipt",
  maxSteps: 12,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), sent: {}, silent: false, due: false, gaveUp: false, said: {} }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const sent = Object.keys(state.sent);
    if (sent.length === 0 || state.silent) return [choice<Act>({ op: "tick" })];
    const ended = (id: string) => ["completed", "failed"].includes(state.said[id]?.status ?? "");
    const answers = sent
      .filter((id) => !ended(id))
      .flatMap((id) =>
        ANSWERS.filter(({ status }) => status !== state.said[id]?.status).map((answer) =>
          // Few steps are left after the wait, and only there a failure could show the Commander's reason.
          choice<Act>(
            { op: "receipt", id, ...answer },
            state.gaveUp ? (answer === BARE_FAILURE ? 6 : 1) : answer.status === "accepted" ? 3 : 1,
          ),
        ),
      );
    const silence = choice<Act>({ op: "silence" }, 10);
    if (state.gaveUp) return [...answers, choice<Act>({ op: "tick" })];
    // Once a wait has begun it goes on to the end, unless something was said: an
    // order that was accepted waits for its end, and is not sent again.
    return Object.keys(state.said).length > 0
      ? [...answers, choice<Act>({ op: "tick" }), choice<Act>({ op: "silence" }, 8)]
      : Object.values(state.sent).some((times) => times > 1)
        ? [silence, choice<Act>({ op: "tick" }, 8)]
        : [...answers, silence];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "silence") {
      state.silent = true;
      w.hosts.stavka.send({ as: "clock", seconds: 16 });
      return;
    }
    state.due = state.silent;
    state.silent = false;
    if (action.op === "tick") return void w.hosts.stavka.send(tick(state.game, {}));
    const reason = action.reason === undefined ? {} : { reason: action.reason };
    const receipts = [{ command_id: action.id, status: action.status, ...reason }];
    w.hosts.stavka.send(tick(state.game, { receipts }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answered = acknowledged(state.game, call, reply as { status: number; body: unknown });
    if (answered === null) return;
    for (const receipt of receiptsOf(call)) state.said[receipt.command_id] = receipt;
    for (const { command_id: id } of answered.commands) {
      assert(
        state.sent[id] === undefined || (state.said[id] === undefined && !state.gaveUp),
        "an-answered-or-given-up-order-is-not-sent-again",
        `${id} was sent again; the game said ${JSON.stringify(state.said[id] ?? null)} of it`,
      );
      assert(
        state.sent[id] === undefined || state.due,
        "no-order-is-sent-again-before-its-time",
        `${id} was sent again, and no 15 s have passed since it was last sent`,
      );
      const times = (state.sent[id] ?? 0) + 1;
      state.sent[id] = times;
      assert(
        times <= ATTEMPTS,
        "an-order-is-sent-three-times-at-most",
        `${id} was sent ${times} times and the game has not answered it`,
      );
    }
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (Object.keys(state.sent).some((id) => shown(detail, id)?.reason === "receipt_timeout")) {
      state.gaveUp = true;
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    for (const id of Object.keys(state.sent)) {
      const said = state.said[id];
      const row = shown(detail, id);
      if (said === undefined) {
        const times = state.sent[id] ?? 0;
        assert(
          state.gaveUp || row?.order.state === (times > 1 ? "resent" : "sent"),
          "the-war-room-says-it-was-sent-again",
          `${id} was sent ${times} time(s); the war room shows ${String(row?.order.state)}`,
        );
        continue;
      }
      if (row?.status === said.status && (row.reason ?? undefined) === said.reason) continue;
      assert(
        false,
        "the-word-of-the-game-is-shown",
        `the game said ${said.status} of ${id}; the war room shows ${String(row?.status)} (${String(row?.reason)})`,
      );
    }
  },
});
