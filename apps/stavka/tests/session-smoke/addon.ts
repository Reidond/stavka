import type { Command, CommandReceipt } from "@stavka/protocol";

/**
 * The part of the addon the captured bodies cannot play: answering the
 * Commander's own commands.
 *
 * The capture was recorded against the scripted endpoint in
 * `host/reforger/capture.py`, so its `command_results` name that script's
 * command ids and nothing in it answers a command this Commander sends. This
 * model keeps the commands each tick reply delivered and reports on them on
 * the next tick, in the receipt forms the capture itself shows
 * (`StavkaGroups.c`):
 *
 * - a movement order (`move`, `attack`, `sweep`, `defend`) is `accepted` and
 *   stays open; a later order for the same group ends it with `failed`,
 *   reason `superseded`, in the tick that reports on the later order;
 * - a `patrol_group` is `completed` at once;
 * - a `spawn_group` is answered as the scenario says;
 * - every open order of a group is `failed`, reason `despawned`, in the tick
 *   whose captured body reports the group as destroyed.
 *
 * Receipts are spliced into the captured `command_results` array as text. The
 * rest of every body stays the engine's bytes. The captured world does not
 * change with these commands: the group moves as it moved in the capture.
 */
export type SpawnAnswer = (command: Command) => Omit<CommandReceipt, "command_id">;

export interface Delivery {
  readonly command: Command;
  /** Tick ids of the replies that carried it; more than one is a resend. */
  readonly ticks: Array<number>;
}

export type ReportedReceipt = CommandReceipt & { readonly tick_id: number };

const MARKER = `"command_results":[`;
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

const groupOf = (command: Command): string | null => {
  switch (command.type) {
    case "spawn_group":
      return null;
    case "set_objective":
      return command.params.action === "assign" ? command.params.assignee_group_id : null;
    default:
      return command.params.group_id;
  }
};

/** A receipt as `StavkaWire.c` writes it: `reason` only when there is one. */
const receiptText = (receipt: CommandReceipt): string =>
  `{"command_id":${JSON.stringify(receipt.command_id)},"status":"${receipt.status}"${
    receipt.reason === undefined ? "" : `,"reason":${JSON.stringify(receipt.reason)}`
  }}`;

export const makeAddon = (spawnAnswer: SpawnAnswer) => {
  const delivered = new Map<string, Delivery>();
  /** Commands delivered by the last reply, reported on by the next body. */
  let fresh: Array<Command> = [];
  /** The open movement order of each group. */
  const standing = new Map<string, string>();
  const reported: Array<ReportedReceipt> = [];

  const answer = (command: Command): ReadonlyArray<CommandReceipt> => {
    const id = command.command_id;
    if (command.type === "spawn_group") return [{ ...spawnAnswer(command), command_id: id }];
    const groupId = groupOf(command);
    if (groupId === null || command.type === "despawn_group") {
      return [{ command_id: id, status: "completed" }];
    }
    const receipts: Array<CommandReceipt> = [];
    const previous = standing.get(groupId);
    if (previous !== undefined) {
      receipts.push({ command_id: previous, status: "failed", reason: "superseded" });
      standing.delete(groupId);
    }
    if (command.type === "patrol_group") {
      receipts.unshift({ command_id: id, status: "completed" });
    } else {
      receipts.push({ command_id: id, status: "accepted" });
      standing.set(groupId, id);
    }
    return receipts;
  };

  return {
    delivered,
    reported,
    /** The commands of one tick reply, as the addon would take them. */
    receive: (tickId: number, commands: ReadonlyArray<Command>): void => {
      for (const command of commands) {
        const known = delivered.get(command.command_id);
        if (known !== undefined) {
          // A command id the addon already holds is not executed again.
          known.ticks.push(tickId);
          continue;
        }
        delivered.set(command.command_id, { command, ticks: [tickId] });
        fresh.push(command);
      }
    },
    /**
     * The captured body of tick `tickId` with this model's receipts added to
     * its `command_results`. `destroyed` are the groups the captured body
     * itself reports as gone.
     */
    report: (tickId: number, bytes: Uint8Array, destroyed: ReadonlyArray<string>): Uint8Array => {
      const receipts: Array<CommandReceipt> = [];
      for (const command of fresh) {
        const groupId = groupOf(command);
        if (groupId !== null && destroyed.includes(groupId)) {
          receipts.push({ command_id: command.command_id, status: "failed", reason: "despawned" });
        } else receipts.push(...answer(command));
      }
      fresh = [];
      for (const groupId of destroyed) {
        const open = standing.get(groupId);
        if (open === undefined) continue;
        receipts.push({ command_id: open, status: "failed", reason: "despawned" });
        standing.delete(groupId);
      }
      if (receipts.length === 0) return bytes;
      for (const receipt of receipts) reported.push({ ...receipt, tick_id: tickId });
      const text = decoder.decode(bytes);
      const start = text.indexOf(MARKER);
      if (start < 0 || text.indexOf(MARKER, start + 1) >= 0) {
        throw new Error(`tick ${tickId}: the body does not hold exactly one command_results array`);
      }
      const at = start + MARKER.length;
      const added = receipts.map(receiptText).join(",");
      const separator = text[at] === "]" ? "" : ",";
      return encoder.encode(`${text.slice(0, at)}${added}${separator}${text.slice(at)}`);
    },
  };
};

export type Addon = ReturnType<typeof makeAddon>;
