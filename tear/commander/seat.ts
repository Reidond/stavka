// The game's side of the native commander seat (`packages/protocol/README.md`,
// "The native commander seat"): an epoch connected with `hq_mode`, whose every
// tick carries the seat, the options and the tasks still live.
import type { Call } from "../support/host.ts";
import { connect, deltaTick, fullTick, OBJECTIVES, type Receipt } from "../support/wire.ts";
import type { Game } from "./game.ts";
import type { OpenCall } from "./llm.ts";

export interface Seat {
  readonly revision: number;
  readonly seat: "vacant" | "player";
  readonly options: ReadonlyArray<SeatOption>;
  readonly tasks?: ReadonlyArray<SeatTask>;
  /** How tasks ended: only from an addon the Commander asked (`report_ended_tasks`). */
  readonly ended_tasks?: ReadonlyArray<SeatEnd>;
}

interface SeatOption {
  readonly option_id: string;
  readonly kind: "seize" | "establish";
  readonly target_id: string;
  readonly label: string;
  /** Of an `establish` option only: the site. */
  readonly position?: readonly number[];
}

interface SeatTask {
  readonly task_id: string;
  readonly kind: "seize";
  readonly target_id: string;
  readonly state: "created" | "assigned";
}

export interface SeatEnd {
  readonly task_id: string;
  readonly kind: "seize";
  readonly target_id: string;
  readonly outcome: "completed" | "cancelled" | "failed" | "deleted";
  readonly reason?: string;
}

/** Ends as the addon gives them (`mods/Stavka/README.md`, "How a task ended"). */
export const ENDS: ReadonlyArray<Pick<SeatEnd, "outcome" | "reason">> = [
  { outcome: "completed", reason: "the base is the faction's" },
  { outcome: "cancelled", reason: "the base is out of the faction's radio reach" },
  { outcome: "cancelled" },
  { outcome: "deleted" },
];

const [, AIRPORT, FARM] = OBJECTIVES;

export const SEIZE_AIRPORT: SeatOption = {
  option_id: "seize:1",
  kind: "seize",
  target_id: AIRPORT.id,
  label: "Airport Base",
};
export const SEIZE_FARM: SeatOption = {
  option_id: "seize:2",
  kind: "seize",
  target_id: FARM.id,
  label: "Farm",
};

export const seatConnect = (epoch: number): Call => ({
  as: "game",
  call: "connect",
  body: { ...connect(epoch), hq_mode: true },
});

/**
 * The next tick with this `hq`, or with none: a delta, unless `whole` or only
 * a full one can follow. `lost` is a delta on a tick that never arrived, which
 * the Commander cannot apply.
 */
export const seatTick = (
  game: Game,
  hq: Seat | null,
  options: {
    readonly whole?: boolean;
    readonly lost?: boolean;
    readonly receipts?: ReadonlyArray<Receipt>;
  } = {},
): Call => {
  if (options.lost === true) game.next += 1;
  const tickId = game.next;
  game.next += 1;
  const report = hq === null ? {} : { hq };
  const receipts = options.receipts ?? [];
  if (options.whole === true || game.acked === null) {
    const body = fullTick({ epoch: game.epoch, tickId, groups: [], receipts });
    return {
      as: "game",
      call: "tick",
      body: { ...body, snapshot: { ...body.snapshot, ...report } },
    };
  }
  const sinceTick = options.lost === true ? tickId - 1 : game.acked;
  const body = deltaTick({ epoch: game.epoch, tickId, sinceTick, receipts });
  return { as: "game", call: "tick", body: { ...body, changes: { ...body.changes, ...report } } };
};

/** What the model is shown of the seat: its situation is the user message. */
export interface Situation {
  readonly recent_decisions: ReadonlyArray<{ readonly intent: string }>;
}

const situationOf = (call: OpenCall): Situation | null => {
  const content = (call.body as { inputs?: { messages?: { content?: unknown }[] } } | null)?.inputs
    ?.messages?.[0]?.content;
  if (typeof content !== "string" || !content.includes("pending_selections")) return null;
  return JSON.parse(content) as Situation;
};

export const isSeatCall = (call: OpenCall): boolean => situationOf(call) !== null;

/**
 * The open calls that ask what to do with the seat. The provider also sees the
 * debrief that the session of an earlier trial may still ask for.
 */
export const seatCalls = <C extends OpenCall>(
  calls: ReadonlyArray<C>,
): { readonly call: C; readonly shown: Situation }[] =>
  calls.flatMap((call) => {
    const shown = situationOf(call);
    return shown === null ? [] : [{ call, shown }];
  });
