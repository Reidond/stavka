// Pass 1. Commands and receipts as the game sees them while the rule commander
// decides (`PRODUCT.md` sections 5.1, 5.2 and 7, `services/commander/README.md`
// "Receipts for commands the session did not send"). The game ticks, answers
// commands with receipts (for a command it was sent, for one nobody sent, for
// one of an earlier mission epoch) and restarts into a new epoch.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  connect,
  deltaTick,
  type Detail,
  errorCode,
  fullTick,
  group,
  type Receipt,
  tickReply,
} from "../support/wire.ts";

type Status = Receipt["status"];

const UNSENT_RECEIPT_ISSUE = "https://github.com/Reidond/stavka/issues/56";

type Act =
  /** A full snapshot reporting one of `SQUADS`. */
  | { readonly op: "full"; readonly squads: number }
  | { readonly op: "delta" }
  /** A delta that carries one receipt. */
  | { readonly op: "receipt"; readonly id: string; readonly status: Status }
  /** A tick of the epoch before the current one, from a game process that should be gone. */
  | { readonly op: "stale" }
  /** The game restarts: `connect` with the next mission epoch. */
  | { readonly op: "restart" };

const SQUADS: ReadonlyArray<ReadonlyArray<string>> = [
  ["g-alpha", "g-bravo"],
  ["g-alpha"],
  ["g-bravo", "g-charlie"],
];
const squads = (index: number) =>
  (SQUADS[index] ?? []).map((id, position) => group(id, position));

/** What the game itself did; everything about the Commander is read from it. */
interface State {
  epoch: number;
  next: number;
  acked: number | null;
  /** The squads of each full snapshot of this epoch, with the step it was sent in. */
  fulls: { step: number; ids: string[] }[];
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
  id: "commander-commands",
  maxSteps: 10,
  // A tick and its retry, or two ticks, can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({
    epoch: 1,
    next: 0,
    acked: null,
    fulls: [],
    sent: [],
    old: [],
    reported: {},
    strays: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const out: Choice<Act>[] = [
      choice<Act>({ op: "full", squads: 0 }, 2),
      choice<Act>({ op: "full", squads: 1 }),
      choice<Act>({ op: "full", squads: 2 }),
      choice<Act>({ op: "restart" }),
    ];
    if (state.acked !== null) {
      out.push(choice<Act>({ op: "delta" }, 3));
      const unknown = `c${state.epoch}-900`;
      // The id the Commander gives its next command, which the game does not hold yet.
      const unsent = `c${state.epoch}-${state.sent.length + 1}`;
      for (const id of [...state.sent.slice(-2), ...state.old.slice(-1), unknown, unsent]) {
        out.push(choice<Act>({ op: "receipt", id, status: "accepted" }));
        out.push(choice<Act>({ op: "receipt", id, status: "completed" }));
        out.push(choice<Act>({ op: "receipt", id, status: "failed" }));
      }
    }
    if (state.epoch > 1) out.push(choice<Act>({ op: "stale" }));
    return out;
  },
  act(w, action) {
    const { state } = w;
    let call: Call;
    if (action.op === "restart") {
      state.epoch += 1;
      state.next = 0;
      state.acked = null;
      state.fulls = [];
      state.old = [...state.old, ...state.sent];
      state.sent = [];
      call = { as: "game", call: "connect", body: connect(state.epoch) };
    } else if (action.op === "stale") {
      call = {
        as: "game",
        call: "tick",
        body: fullTick({ epoch: state.epoch - 1, tickId: 500 + w.step, groups: squads(0) }),
      };
    } else if (action.op === "full" || state.acked === null) {
      const ids = action.op === "full" ? squads(action.squads) : squads(0);
      state.fulls.push({ step: w.step, ids: ids.map((squad) => squad.id) });
      call = {
        as: "game",
        call: "tick",
        body: fullTick({ epoch: state.epoch, tickId: state.next, groups: ids }),
      };
      state.next += 1;
    } else {
      const receipts: Receipt[] =
        action.op === "receipt"
          ? [
              {
                command_id: action.id,
                status: action.status,
                ...(action.status === "failed" ? { reason: "destination_not_reached" } : {}),
              },
            ]
          : [];
      call = {
        as: "game",
        call: "tick",
        body: deltaTick({
          epoch: state.epoch,
          tickId: state.next,
          sinceTick: state.acked,
          receipts,
        }),
      };
      state.next += 1;
    }
    w.hosts.stavka.send(call);
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Extract<Call, { as: "game" }>;
    const answer = reply as { status: number; body: unknown };
    const epoch = call.body["mission_epoch"] as number;
    if (call.call !== "tick") return;
    if (epoch < state.epoch) {
      // Sent before a restart of the same round, or the `stale` action.
      if (answer.status === 200) {
        // It arrived first: the round's restart came after it. What it
        // carried and brought back belongs to the epoch that is now over.
        for (const receipt of call.body["command_results"] as Receipt[]) {
          if (state.old.includes(receipt.command_id)) {
            (state.reported[receipt.command_id] ??= []).push(receipt.status);
          }
        }
        for (const command of tickReply(answer)?.commands ?? []) state.old.push(command.command_id);
        return;
      }
      assert(
        errorCode(answer) === "STALE_EPOCH",
        "old-epoch-tick-refused",
        `a tick of epoch ${epoch} in epoch ${state.epoch} was answered ${answer.status} ${String(errorCode(answer))}`,
      );
      return;
    }
    const tick = tickReply(answer);
    if (tick === null) return;
    const tickId = call.body["tick_id"] as number;
    state.acked = Math.max(state.acked ?? -1, tickId);

    // The squads the game last told the Commander about: the newest full
    // snapshot of an earlier step and any of this round.
    const before = state.fulls.filter((full) => full.step < w.step).at(-1);
    const known = new Set([
      ...(before?.ids ?? []),
      ...state.fulls.filter((full) => full.step === w.step).flatMap((full) => full.ids),
    ]);
    // A receipt is judged against the commands the game held when it sent the
    // tick, so before this reply's own commands are counted.
    for (const receipt of call.body["command_results"] as Receipt[]) {
      if (state.sent.includes(receipt.command_id)) {
        (state.reported[receipt.command_id] ??= []).push(receipt.status);
      } else {
        state.strays.push({ id: receipt.command_id, status: receipt.status, epoch });
      }
    }
    for (const command of tick.commands) {
      assert(
        command.command_id.startsWith(`c${epoch}-`),
        "command-of-its-epoch",
        `${command.command_id} was sent in epoch ${epoch}`,
      );
      assert(
        !state.sent.includes(command.command_id),
        "command-sent-once",
        `${command.command_id} was sent twice in epoch ${epoch}`,
      );
      state.sent.push(command.command_id);
      const target = command.params["group_id"];
      if (typeof target === "string") {
        assert(
          known.has(target),
          "orders-only-reported-groups",
          `${command.command_id} orders ${target}; the game reported ${[...known].join(", ")}`,
        );
      }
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
