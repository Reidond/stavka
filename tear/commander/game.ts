// The game's side of a Commander model: which tick comes next, in which
// epoch, and what the Commander has acknowledged. Shared by the models in
// this directory so that each one holds only its own actions and invariants.
import type { Call } from "../support/host.ts";
import {
  connect,
  deltaTick,
  fullTick,
  type Group,
  group,
  type Receipt,
  type TickReply,
  tickReply,
} from "../support/wire.ts";

export interface Game {
  epoch: number;
  next: number;
  acked: number | null;
}

export const newGame = (): Game => ({ epoch: 1, next: 0, acked: null });

export const squads = (...ids: ReadonlyArray<string>): Group[] =>
  ids.map((id, index) => group(id, index));

/** The two squads most models report. */
export const SQUADS = squads("g-alpha", "g-bravo");

/** The next tick: a full snapshot of `groups`, or a delta when none is given and one can follow. */
export const tick = (
  game: Game,
  options: {
    readonly groups?: ReadonlyArray<Group>;
    readonly receipts?: ReadonlyArray<Receipt>;
    readonly manpower?: number;
  },
): Call => {
  const tickId = game.next;
  game.next += 1;
  const receipts = options.receipts ?? [];
  const { manpower } = options;
  const body =
    options.groups !== undefined || game.acked === null
      ? fullTick({
          epoch: game.epoch,
          tickId,
          groups: options.groups ?? SQUADS,
          receipts,
          manpower,
        })
      : deltaTick({ epoch: game.epoch, tickId, sinceTick: game.acked, receipts, manpower });
  return { as: "game", call: "tick", body };
};

/** The game restarts: `connect` with the next mission epoch. */
export const restart = (game: Game): Call => {
  game.epoch += 1;
  game.next = 0;
  game.acked = null;
  return { as: "game", call: "connect", body: connect(game.epoch) };
};

/**
 * The reply to a tick of the game's current epoch, once it is acknowledged;
 * `null` for any other call, a refusal, or a tick of an epoch already left.
 */
export const acknowledged = (
  game: Game,
  call: Call,
  answer: { readonly status: number; readonly body: unknown },
): TickReply | null => {
  if (call.as !== "game" || call.call !== "tick") return null;
  if (call.body["mission_epoch"] !== game.epoch) return null;
  const reply = tickReply(answer);
  if (reply === null) return null;
  game.acked = Math.max(game.acked ?? -1, call.body["tick_id"] as number);
  return reply;
};

export const receiptsOf = (call: Call): ReadonlyArray<Receipt> =>
  call.as === "game" ? ((call.body["command_results"] as Receipt[] | undefined) ?? []) : [];
