// Pass 1. An order and its receipts (`PRODUCT.md` sections 5.2 and 5.3): "A
// command stays pending until the addon reports a terminal receipt", the
// first terminal receipt is the order's end, with its reason, and an order
// "sent without a receipt is resent" while its squad is still there; one the
// Commander closes, because its squad is gone, is not shown as answered. The
// Commander waits 15 s (`commandResendMs`) for a receipt; the model moves the
// clock past them.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Detail, Receipt } from "../support/wire.ts";
import { ordered } from "./field.ts";
import { acknowledged, type Game, newGame, receiptsOf, squads, tick } from "./game.ts";

type Act =
  /** A full snapshot; the squads of `SETS[set]` are alive. */
  | { readonly op: "full"; readonly set: number }
  /** A receipt for a command the game holds or has already answered. */
  | { readonly op: "receipt"; readonly id: string; readonly status: Receipt["status"] }
  /** No reply gets through: the 15 s pass without a tick. */
  | { readonly op: "silence" };

const SETS = [squads("g-alpha", "g-bravo", "g-charlie"), squads("g-alpha", "g-bravo")];

interface State {
  game: Game;
  alive: string[];
  /** Commands the game was sent, with the squad each names. */
  sent: { id: string; squad: string | null }[];
  /** What the game said of each: its last word, or its first terminal one. */
  said: Record<string, Receipt>;
  silent: boolean;
}

/** The Commander closed the order itself: its squad is gone, and the game had not ended it. */
const closed = (
  state: {
    readonly alive: ReadonlyArray<string>;
    readonly said: Readonly<Record<string, Receipt>>;
  },
  { id, squad }: State["sent"][number],
): boolean =>
  squad !== null &&
  !state.alive.includes(squad) &&
  !["completed", "failed"].includes(state.said[id]?.status ?? "");

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" }, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-order-receipts",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), alive: [], sent: [], said: {}, silent: false }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.silent) return SETS.map((_, set) => choice<Act>({ op: "full", set }));
    if (state.sent.length === 0) return [choice<Act>({ op: "full", set: 0 })];
    const open = state.sent.filter((one) => !closed(state, one));
    const out: Choice<Act>[] = open.slice(0, 3).flatMap(({ id }) => {
      const again = state.said[id] === undefined ? 1 : 3;
      return (["accepted", "completed", "failed"] as const).map((status) =>
        choice<Act>({ op: "receipt", id, status }, again),
      );
    });
    if (w.step < 6) out.push(choice<Act>({ op: "silence" }, 2));
    return out;
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "silence") {
      state.silent = true;
      w.hosts.stavka.send({ as: "clock", seconds: 16 });
    } else if (action.op === "receipt") {
      // Each failure has its own reason, so the war room can be asked whose it shows.
      const reason = action.status === "failed" ? { reason: `engine_error_${w.step}` } : {};
      const receipts = [{ command_id: action.id, status: action.status, ...reason }];
      w.hosts.stavka.send(tick(state.game, { receipts }));
    } else {
      const groups = SETS[action.set] ?? [];
      state.alive = groups.map((squad) => squad.id);
      w.hosts.stavka.send(tick(state.game, { groups }));
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answered = acknowledged(state.game, call, reply as { status: number; body: unknown });
    if (answered === null) return;
    for (const receipt of receiptsOf(call)) {
      const before = state.said[receipt.command_id]?.status;
      if (before === undefined || before === "accepted") state.said[receipt.command_id] = receipt;
    }
    const got = answered.commands.map((command) => command.command_id);
    if (state.silent) {
      state.silent = false;
      for (const { id, squad } of state.sent) {
        const due = state.said[id] === undefined && (squad === null || state.alive.includes(squad));
        assert(
          got.includes(id) === due,
          "an-unanswered-order-is-sent-again",
          `after 15 s ${id} was ${got.includes(id) ? "" : "not "}sent again; the game said ${JSON.stringify(state.said[id] ?? null)} of it and has ${state.alive.join(", ")}`,
        );
      }
    }
    for (const command of answered.commands) {
      if (state.sent.some((one) => one.id === command.command_id)) continue;
      const squad = command.params["group_id"];
      state.sent.push({
        id: command.command_id,
        squad: typeof squad === "string" ? squad : null,
      });
    }
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    for (const one of w.state.sent) {
      const { id } = one;
      const said = w.state.said[id];
      const row = ordered(detail).find((one) => one.command_id === id);
      if (closed(w.state, one)) {
        assert(
          said !== undefined || (row?.order.state === "expired" && row.order.answer === null),
          "an-order-nobody-answered-is-shown-so",
          `the squad of ${id} is gone and the game never answered it; the war room shows ${JSON.stringify(row?.order ?? null)}`,
        );
        continue;
      }
      if (said === undefined) continue;
      assert(
        row?.status === said.status &&
          row.order.state === said.status &&
          (row.reason ?? undefined) === said.reason,
        "the-first-end-of-an-order-stands",
        `${id} shows ${String(row?.status)}, ${String(row?.order.state)} (${String(row?.reason)}); the game said ${said.status} (${String(said.reason)})`,
      );
      const decided = detail.decisions
        .flatMap((entry) => entry.orders)
        .find((order) => order.command_id === id);
      assert(
        decided?.outcome === said.status && (decided.reason ?? undefined) === said.reason,
        "a-decision-says-what-became-of-its-orders",
        `the decision that gave ${id} shows it as ${String(decided?.outcome)} (${String(decided?.reason)}); the game said ${said.status} (${String(said.reason)})`,
      );
    }
  },
});
