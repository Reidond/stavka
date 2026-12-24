// What a game can report beyond the idle squads of `game.ts`: contacts,
// squads a player has, events, and what it can still pay for. Written from
// `packages/protocol/README.md`, like `support/wire.ts`.
import type { Call } from "../support/host.ts";
import { type Detail, fullTick, type Group, type Receipt, type Vector3 } from "../support/wire.ts";
import type { Game } from "./game.ts";

/** A squad's row; `controllable: false` while a player has it. */
export type Row = Group & { readonly controllable?: false };

export interface Contact {
  readonly id: string;
  readonly reported_by: string;
  readonly type: "infantry";
  readonly estimated_count: number;
  readonly last_known_position: Vector3;
  readonly confidence: "confirmed";
  readonly age_seconds: number;
}

/** One enemy soldier a squad sees at `position`. */
export const contact = (id: string, reportedBy: string, position: Vector3): Contact => ({
  id,
  reported_by: reportedBy,
  type: "infantry",
  estimated_count: 1,
  last_known_position: position,
  confidence: "confirmed",
  age_seconds: 1,
});

export interface GameEvent {
  readonly id: string;
  readonly type: "casualty" | "group_control_lost" | "group_control_returned" | "group_destroyed";
  readonly timestamp: number;
  readonly significance: "notable" | "urgent";
  readonly group_id: string;
  readonly position: Vector3;
}

/** The squad loses a man: its sergeant is asked a second later (`ASKED_MS`). */
export const casualty = (id: string, squad: string, position: Vector3): GameEvent => ({
  id,
  type: "casualty",
  timestamp: 5,
  significance: "notable",
  group_id: squad,
  position,
});

/** A sergeant is asked a second after the news, with a round every report and a short heartbeat. */
export const ASKED_MS = 1_050;

/** The `outcome` of a mission the game itself ended. */
export const VICTORY = {
  winner_factions: ["OPFOR"],
  end_reason: "FACTION_VICTORY_SCORE",
  own_result: "won",
};

export interface Report {
  readonly groups: ReadonlyArray<Row>;
  readonly contacts?: ReadonlyArray<Contact>;
  readonly events?: ReadonlyArray<GameEvent>;
  readonly receipts?: ReadonlyArray<Receipt>;
  readonly resources?: {
    readonly manpower?: number;
    readonly max_active_units?: number;
    readonly reinforcement_cooldown_seconds?: number;
  };
}

/** The next tick as a full snapshot of `report`. */
export const full = (game: Game, report: Report): Call => {
  const tickId = game.next;
  game.next += 1;
  const body = fullTick({
    epoch: game.epoch,
    tickId,
    groups: report.groups,
    ...(report.receipts === undefined ? {} : { receipts: report.receipts }),
  });
  return {
    as: "game",
    call: "tick",
    body: {
      ...body,
      events: report.events ?? [],
      snapshot: {
        ...body.snapshot,
        known_enemies: report.contacts ?? [],
        resources: { ...body.snapshot.resources, ...report.resources },
      },
    },
  };
};

/** A receipts row with the rest of its order: what the command says and which squad it is for. */
export type Ordered = Detail["receipts"][number] & {
  readonly order: {
    readonly command: {
      readonly type: string;
      readonly params: Readonly<Record<string, unknown>>;
    };
    readonly group_id: string | null;
  };
};

/** The commands of the epoch the war room lists. */
export const ordered = (detail: Detail): ReadonlyArray<Ordered> =>
  detail.receipts as ReadonlyArray<Ordered>;

/** The highest number of a command shown for this squad in this epoch, or 0. */
export const newestOrder = (detail: Detail, groupId: string): number =>
  Math.max(
    0,
    ...ordered(detail)
      .filter((row) => row.order.group_id === groupId)
      .map((row) => Number(/(\d+)$/.exec(row.command_id)?.[1] ?? 0)),
  );
