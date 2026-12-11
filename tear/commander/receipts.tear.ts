// Pass 1. What a receipt changes (`services/commander/README.md`, "Receipts
// for commands the session did not send": such a receipt "changes nothing in
// the engine" and is kept in `unmatched_receipts`). The game answers commands
// it was sent, commands nobody sent and commands of an earlier epoch.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, type Receipt, tickReply } from "../support/wire.ts";
import { acknowledged, type Game, newGame, receiptsOf, restart, SQUADS, tick } from "./game.ts";

type Status = Receipt["status"];

const UNSENT_RECEIPT_ISSUE = "https://github.com/Reidond/stavka/issues/56";

type Act =
  | { readonly op: "full" }
  /** A delta that carries one receipt. */
  | { readonly op: "receipt"; readonly id: string; readonly status: Status }
  /** The game restarts: `connect` with the next mission epoch. */
  | { readonly op: "restart" };

interface State {
  game: Game;
  /** Command ids the game received in this epoch, and in the epochs before it. */
  sent: string[];
  old: string[];
  /** Per command id, the receipt statuses an acknowledged tick carried for it in its own epoch. */
  reported: Record<string, Status[]>;
  /** Receipts an acknowledged tick carried for commands this epoch never sent. */
  strays: { id: string; status: Status; epoch: number }[];
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-receipts",
  maxSteps: 10,
  // A tick and its successor can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), sent: [], old: [], reported: {}, strays: [] }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const out: Choice<Act>[] = [choice<Act>({ op: "full" }, 4), choice<Act>({ op: "restart" })];
    if (state.game.acked === null) return out;
    const unknown = `c${state.game.epoch}-900`;
    // The id the Commander gives its next command, which the game does not hold yet.
    const unsent = `c${state.game.epoch}-${state.sent.length + 1}`;
    for (const id of [...state.sent.slice(-2), ...state.old.slice(-1), unknown, unsent]) {
      out.push(choice<Act>({ op: "receipt", id, status: "accepted" }));
      out.push(choice<Act>({ op: "receipt", id, status: "completed" }));
      out.push(choice<Act>({ op: "receipt", id, status: "failed" }));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "restart") {
      state.old = [...state.old, ...state.sent];
      state.sent = [];
      w.hosts.stavka.send(restart(state.game));
    } else if (action.op === "full") {
      w.hosts.stavka.send(tick(state.game, { groups: SQUADS }));
    } else {
      const reason = action.status === "failed" ? { reason: "destination_not_reached" } : {};
      const receipt: Receipt = { command_id: action.id, status: action.status, ...reason };
      w.hosts.stavka.send(tick(state.game, { receipts: [receipt] }));
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Extract<Call, { as: "game" }>;
    const answer = reply as { status: number; body: unknown };
    if (call.call !== "tick") return;
    const epoch = call.body["mission_epoch"] as number;
    if (epoch < state.game.epoch) {
      // It was sent before a restart of the same round. If it arrived first,
      // what it carried and brought back belongs to the epoch that is over.
      for (const receipt of answer.status === 200 ? receiptsOf(call) : []) {
        if (state.old.includes(receipt.command_id)) {
          (state.reported[receipt.command_id] ??= []).push(receipt.status);
        }
      }
      for (const command of tickReply(answer)?.commands ?? []) state.old.push(command.command_id);
      return;
    }
    const answered = acknowledged(state.game, call, answer);
    if (answered === null) return;
    // A receipt is judged against the commands the game held when it sent the
    // tick, so before this reply's own commands are counted.
    for (const receipt of receiptsOf(call)) {
      if (state.sent.includes(receipt.command_id)) {
        (state.reported[receipt.command_id] ??= []).push(receipt.status);
      } else {
        state.strays.push({ id: receipt.command_id, status: receipt.status, epoch });
      }
    }
    for (const command of answered.commands) {
      if (!state.sent.includes(command.command_id)) state.sent.push(command.command_id);
    }
  },
  check(w) {
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    for (const row of detail.receipts) {
      if (row.status !== "accepted" && row.status !== "completed") continue;
      const reported = (w.state.reported[row.command_id] ?? []).includes(row.status);
      // Known: a receipt that names a command still waiting to be sent is applied to it.
      if (!reported && w.state.strays.some((stray) => stray.id === row.command_id)) {
        knownBug("receipt-applies-to-unsent-command", { issue: UNSENT_RECEIPT_ISSUE });
      }
      assert(
        reported,
        "outcome-was-reported",
        `${row.command_id} shows ${row.status}; the game reported ${JSON.stringify(w.state.reported[row.command_id] ?? [])} for it`,
      );
    }
    for (const stray of w.state.strays) {
      const kept = detail.unmatched_receipts.some(
        (row) =>
          row.command_id === stray.id &&
          row.status === stray.status &&
          row.mission_epoch === stray.epoch,
      );
      if (!kept && detail.receipts.some((row) => row.command_id === stray.id)) {
        knownBug("receipt-applies-to-unsent-command", { issue: UNSENT_RECEIPT_ISSUE });
      }
      assert(
        kept,
        "stray-receipt-kept-unmatched",
        `the ${stray.status} receipt for ${stray.id} in epoch ${stray.epoch} is not among the unmatched receipts`,
      );
    }
  },
});
