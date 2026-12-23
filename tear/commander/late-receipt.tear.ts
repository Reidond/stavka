// Pass 1. A receipt that comes after the Commander gave the order up. An
// order without a receipt is sent three times, 15 s apart, and is then closed
// as failed, `receipt_timeout` (`PRODUCT.md` section 5.2). The game may answer
// it after that: it does carry the order out, so its word is what the war room
// shows, from then on like that of any other order. The wait is 45 s of a
// trial, so only some trials let it pass; the others answer in time.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Detail, Receipt } from "../support/wire.ts";
import { ordered } from "./field.ts";
import { acknowledged, type Game, newGame, receiptsOf, tick } from "./game.ts";

type Act =
  | { readonly op: "tick" }
  /** Half of the 15 s after which an unanswered order is sent again. */
  | { readonly op: "silence" }
  | {
      readonly op: "receipt";
      readonly id: string;
      readonly status: Receipt["status"];
      readonly reason?: string;
    };

interface State {
  game: Game;
  sent: string[];
  silent: number;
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

const stack = stavkaHost();

const shown = (detail: Detail | null, id: string) =>
  detail === null ? undefined : ordered(detail).find((row) => row.command_id === id);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-late-receipt",
  maxSteps: 16,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), sent: [], silent: 0, gaveUp: false, said: {} }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.sent.length === 0 || state.silent === 2) return [choice<Act>({ op: "tick" })];
    if (state.silent === 1) return [choice<Act>({ op: "silence" })];
    const ended = (id: string) => ["completed", "failed"].includes(state.said[id]?.status ?? "");
    const answers = state.sent
      .filter((id) => !ended(id))
      .flatMap((id) =>
        ANSWERS.filter(({ status }) => status !== state.said[id]?.status).map((answer) =>
          // Few steps are left after the wait, and only there a failure could show the Commander's reason.
          choice<Act>(
            { op: "receipt", id, ...answer },
            state.gaveUp && answer === BARE_FAILURE ? 6 : 1,
          ),
        ),
      );
    const silence = choice<Act>({ op: "silence" }, 4);
    if (state.gaveUp) return [...answers, choice<Act>({ op: "tick" })];
    const waited = shown(w.snapshots.stavka.detail as Detail, state.sent[0]!)?.order;
    // Once a wait has begun it goes on to the end, unless something was said.
    return Object.keys(state.said).length > 0
      ? [...answers, choice<Act>({ op: "tick" })]
      : waited?.state === "resent"
        ? [silence]
        : [...answers, silence];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "silence") {
      state.silent += 1;
      w.hosts.stavka.send({ as: "wait", ms: 7_550 });
      return;
    }
    state.silent = 0;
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
        !state.sent.includes(id) || (state.said[id] === undefined && !state.gaveUp),
        "an-answered-or-given-up-order-is-not-sent-again",
        `${id} was sent again; the game said ${JSON.stringify(state.said[id] ?? null)} of it`,
      );
      if (!state.sent.includes(id)) state.sent.push(id);
    }
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (state.sent.some((id) => shown(detail, id)?.reason === "receipt_timeout")) {
      state.gaveUp = true;
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    for (const id of state.sent) {
      const said = state.said[id];
      const row = shown(detail, id);
      if (said === undefined) continue;
      if (row?.status === said.status && (row.reason ?? undefined) === said.reason) continue;
      assert(
        false,
        "the-word-of-the-game-is-shown",
        `the game said ${said.status} of ${id}; the war room shows ${String(row?.status)} (${String(row?.reason)})`,
      );
    }
  },
});
