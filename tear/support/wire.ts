// Protocol v1 bodies as the addon sends them, written from `PRODUCT.md`
// section 7, `packages/protocol/README.md` and the engine's captured bodies in
// `host/captures`. Nothing here is imported from the repository: a test that
// reused the Commander's own schemas could not see them drift from the wire.
import { FACTION } from "./stack.ts";

export type Vector3 = readonly [number, number, number];

export interface Group {
  readonly id: string;
  readonly faction: string;
  readonly template: string;
  readonly position: Vector3;
  readonly strength: { readonly current: number; readonly max: number };
  readonly behavior: string;
  readonly status: "initializing" | "idle" | "moving" | "engaged" | "defending" | "patrolling";
}

export interface Receipt {
  readonly command_id: string;
  readonly status: "accepted" | "completed" | "failed";
  readonly reason?: string;
}

/** A command of a tick reply: `command_id`, `type` and `params` (section 7). */
export interface Command {
  readonly command_id: string;
  readonly type: string;
  readonly params: Readonly<Record<string, unknown>>;
}

export interface TickReply {
  readonly tick_id: number;
  readonly request_full_snapshot: boolean;
  readonly commander_status: {
    readonly mode: string;
    readonly decision_pending: boolean;
    /** What the native seat's model wants, for the side's players. */
    readonly intent?: string;
    /** What it wanted in the match that is over, for the players of every side. */
    readonly players_debrief?: ReadonlyArray<string>;
    /** The war before this match, of a native seat whose model has decided in it. */
    readonly war?: readonly [won: number, lost: number, to_win: number];
  };
  readonly commands: ReadonlyArray<Command>;
}

/** The envelope of every body, without `session_id`: the host adds the trial's. */
const envelope = (epoch: number) => ({
  protocol_version: 1,
  faction: FACTION,
  mission_epoch: epoch,
});

export const connect = (epoch: number) => ({
  ...envelope(epoch),
  mission_id: "tear-arland",
  map_name: "Arland",
  doctrine: "balanced",
});

export const disconnect = (epoch: number, reason: string) => ({ ...envelope(epoch), reason });

const mission = (epoch: number, tickId: number) => ({
  id: "tear-arland",
  epoch,
  name: "tear-arland",
  map: "Arland",
  time_elapsed_seconds: 5 + tickId * 2,
  player_count: { friendly: 0, enemy: 0 },
});

/** Who holds an objective, as the game reports it of the side the session plays. */
export type Holder = "friendly" | "enemy" | "neutral" | "contested";

/** Three Arland bases as the engine reports them: a headquarters held, two to take. */
export const OBJECTIVES = [
  {
    id: "base-HQWest",
    name: "Main Operating Base USSR",
    position: [1157.665, 1.156, 3282.457],
    status: "friendly",
    capture_progress: 1,
  },
  {
    id: "base-AirportNorth",
    name: "Airport Base",
    position: [946.642, 38.24, 2895.52],
    status: "enemy",
    capture_progress: 0,
    capturable: true,
  },
  {
    id: "base-Farm",
    name: "Farm",
    position: [2208.907, 53.814, 2909.468],
    status: "enemy",
    capture_progress: 0,
    capturable: false,
  },
] as const;

/** A squad standing idle near the headquarters, `index` metres apart from the others. */
export const group = (id: string, index = 0): Group => ({
  id,
  faction: FACTION,
  template: "infantry_squad",
  position: [1160 + index * 10, 1.2, 3270],
  strength: { current: 6, max: 6 },
  behavior: "native",
  status: "idle",
});

const resources = (manpower: number) => ({
  manpower,
  vehicle_pool: 0,
  reinforcement_cooldown_seconds: 0,
  max_active_units: 12,
});

const tickBase = (epoch: number, tickId: number, receipts: ReadonlyArray<Receipt>) => ({
  ...envelope(epoch),
  tick_id: tickId,
  timestamp: 1_796_926_017 + tickId * 2,
  full_snapshot_interval: 12,
  sergeant_reports: [],
  events: [],
  command_results: receipts,
});

export const fullTick = (tick: {
  readonly epoch: number;
  readonly tickId: number;
  readonly groups: ReadonlyArray<Group>;
  readonly manpower?: number | undefined;
  readonly receipts?: ReadonlyArray<Receipt>;
}) => ({
  ...tickBase(tick.epoch, tick.tickId, tick.receipts ?? []),
  type: "full",
  snapshot: {
    mission: mission(tick.epoch, tick.tickId),
    objectives: OBJECTIVES,
    friendly_groups: tick.groups,
    known_enemies: [],
    resources: resources(tick.manpower ?? 48),
  },
});

export const deltaTick = (tick: {
  readonly epoch: number;
  readonly tickId: number;
  readonly sinceTick: number;
  readonly upserted?: ReadonlyArray<Group>;
  readonly destroyed?: ReadonlyArray<string>;
  /** Objectives as they are now, whole. */
  readonly objectives?: ReadonlyArray<{ readonly id: string; readonly status: Holder }>;
  readonly manpower?: number | undefined;
  readonly receipts?: ReadonlyArray<Receipt>;
}) => ({
  ...tickBase(tick.epoch, tick.tickId, tick.receipts ?? []),
  type: "delta",
  since_tick: tick.sinceTick,
  changes: {
    mission: mission(tick.epoch, tick.tickId),
    groups_upserted: tick.upserted ?? [],
    groups_moved: [],
    groups_destroyed: tick.destroyed ?? [],
    objectives_upserted: tick.objectives ?? [],
    objectives_removed: [],
    known_enemies_upserted: [],
    known_enemies_expired: [],
    resources: resources(tick.manpower ?? 48),
  },
});

/** A 200 tick reply, or `null` for anything else. */
export const tickReply = (reply: { readonly status: number; readonly body: unknown }) =>
  reply.status === 200 ? (reply.body as TickReply) : null;

/** The `error.code` of a refusal, or `null` for a success. */
export const errorCode = (reply: { readonly body: unknown }): string | null => {
  const body = reply.body as { error?: { code?: unknown } } | null;
  return typeof body?.error?.code === "string" ? body.error.code : null;
};

/** What the tests read of the owner's view of a session (`GET /api/operator/sessions/…`). */
export interface Detail {
  readonly summary: {
    readonly mission_epoch: number;
    readonly mode: "rule" | "llm" | "degraded";
    readonly connected: boolean;
    readonly mission_ended: boolean;
    readonly last_tick_id: number | null;
    readonly group_count: number;
    readonly grant: {
      readonly mission_epoch: number;
      readonly request_budget: number;
      readonly requests_used: number;
      readonly later_missions?: true;
      /** Of a grant for later missions: each one it covered, the owner's switch to rules, and why it stopped. */
      readonly missions?: ReadonlyArray<{
        readonly mission_epoch: number;
        readonly requests_used: number;
      }>;
      readonly rules?: true;
      readonly ended?: "expired" | "spent" | "other_kind";
    } | null;
    readonly hq_mode?: true;
    readonly hq_squads?: true;
    readonly hq_construction?: true;
    /** The last refused game call, until the game is accepted again. */
    readonly refusal?: {
      readonly call: string;
      readonly status: number;
      readonly undecoded: boolean;
      readonly message: string;
    };
    /** How the game ended the epoch, as it first reported it. */
    readonly outcome?: {
      readonly winner_factions: ReadonlyArray<string>;
      readonly end_reason: string;
      readonly own_result: "won" | "lost" | "none";
    };
  };
  readonly decisions: ReadonlyArray<{
    readonly id: string;
    readonly actor: string;
    readonly status: string;
    readonly intent: string;
    readonly orders: ReadonlyArray<{
      readonly command_id: string | null;
      readonly type: string;
      readonly group_id: string | null;
      readonly outcome: string;
      /** Why the planner refused it, or the reason of the game's receipt. */
      readonly reason: string | null;
    }>;
  }>;
  /** One row per command that left, of this and earlier epochs, with the latest receipt's status. */
  readonly receipts: ReadonlyArray<{
    readonly command_id: string;
    readonly status: string;
    readonly reason: string | null;
    readonly order: {
      readonly state: string;
      /** What the addon said of the command; `null` when it never answered. */
      readonly answer: { readonly status: string; readonly reason: string | null } | null;
    };
  }>;
  readonly unmatched_receipts: ReadonlyArray<{
    readonly command_id: string;
    readonly status: string;
    readonly mission_epoch: number;
  }>;
}

/** The trailing number of `c3-12`, `d3-4` or `llm#7`. */
export const sequence = (id: string): number => Number(/(\d+)$/.exec(id)?.[1] ?? Number.NaN);
