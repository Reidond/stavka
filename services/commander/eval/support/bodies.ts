import type { GrantRequest } from "@stavka/commander-api";
import {
  type CommandReceipt,
  computeMapContentHash,
  type ConnectRequest,
  type DeltaTickRequest,
  type DisconnectRequest,
  type FullTickRequest,
  type GameEvent,
  type GroupState,
  type KnownEnemy,
  type MapRequest,
  type ObjectiveState,
  type Vector3,
} from "@stavka/protocol";

/** Builders for game bodies as the addon sends them. */
export const identity = {
  protocol_version: 1 as const,
  session_id: "eval-session",
  faction: "USSR",
  mission_epoch: 7,
};

export const connectBody = (overrides: Partial<ConnectRequest> = {}): ConnectRequest => ({
  ...identity,
  mission_id: "conflict-arland",
  map_name: "Arland",
  doctrine: "balanced",
  ...overrides,
});

/** A 4 × 4 km map in 500 m cells, all field except one water cell at grid (7, 7). */
export const mapBody = (): MapRequest => {
  const content = {
    map_name: "Arland",
    grid_width: 8,
    grid_height: 8,
    grid_resolution_meters: 500,
    source: "arma_extracted" as const,
    classification_version: 1,
    terrain_grid: Array.from({ length: 64 }, (_, index) => {
      const x = index % 8;
      const z = Math.floor(index / 8);
      const water = x === 7 && z === 7;
      return {
        grid: [x, z] as const,
        type: water ? ("water" as const) : ("field" as const),
        cover: "none" as const,
        elevation: water ? 0 : 20,
        slope_degrees: 0,
        traversable: !water,
      };
    }),
    key_features: [],
  };
  return {
    ...identity,
    mission_id: "conflict-arland",
    briefing: { ...content, grid_size: 8, content_hash: computeMapContentHash(content) },
  };
};

export const group = (
  id: string,
  position: Vector3,
  overrides: Partial<GroupState> = {},
): GroupState => ({
  id,
  faction: identity.faction,
  template: "infantry_squad",
  position,
  strength: { current: 8, max: 8 },
  behavior: "native",
  status: "idle",
  ...overrides,
});

export const objective = (
  id: string,
  name: string,
  position: Vector3,
  status: ObjectiveState["status"],
): ObjectiveState => ({
  id,
  name,
  position,
  status,
  capture_progress: status === "friendly" ? 1 : 0,
});

export const contact = (
  id: string,
  reportedBy: string,
  position: Vector3,
  overrides: Partial<KnownEnemy> = {},
): KnownEnemy => ({
  id,
  reported_by: reportedBy,
  type: "unknown",
  estimated_count: 1,
  last_known_position: position,
  confidence: "confirmed",
  age_seconds: 2,
  ...overrides,
});

export const event = (
  sequence: number,
  type: GameEvent["type"],
  groupId: string,
  position: Vector3,
  significance: GameEvent["significance"] = "notable",
): GameEvent => ({
  id: `${identity.session_id}:${identity.mission_epoch}:${sequence}`,
  type,
  timestamp: 1_800_000_000 + sequence,
  significance,
  group_id: groupId,
  position,
});

export interface TickParts {
  readonly tickId: number;
  readonly elapsed?: number;
  readonly groups?: ReadonlyArray<GroupState>;
  readonly objectives?: ReadonlyArray<ObjectiveState>;
  readonly contacts?: ReadonlyArray<KnownEnemy>;
  readonly events?: ReadonlyArray<GameEvent>;
  readonly receipts?: ReadonlyArray<CommandReceipt>;
  readonly manpower?: number;
  readonly maxGroups?: number;
  readonly epoch?: number;
}

const common = (parts: TickParts) => ({
  ...identity,
  mission_epoch: parts.epoch ?? identity.mission_epoch,
  tick_id: parts.tickId,
  timestamp: 1_800_000_000 + parts.tickId * 2,
  full_snapshot_interval: 30,
  sergeant_reports: [],
  events: parts.events ?? [],
  command_results: parts.receipts ?? [],
});

const mission = (parts: TickParts) => ({
  id: "conflict-arland",
  epoch: parts.epoch ?? identity.mission_epoch,
  name: "Conflict",
  map: "Arland",
  time_elapsed_seconds: parts.elapsed ?? parts.tickId * 2,
  player_count: { friendly: 0, enemy: 2 },
});

const resources = (parts: TickParts) => ({
  manpower: parts.manpower ?? 48,
  vehicle_pool: 0,
  reinforcement_cooldown_seconds: 0,
  max_active_units: parts.maxGroups ?? 12,
});

export const fullTick = (parts: TickParts): FullTickRequest => ({
  ...common(parts),
  type: "full",
  snapshot: {
    mission: mission(parts),
    objectives: parts.objectives ?? [],
    friendly_groups: parts.groups ?? [],
    known_enemies: parts.contacts ?? [],
    resources: resources(parts),
  },
});

export interface DeltaParts extends TickParts {
  readonly sinceTick: number;
  readonly moved?: ReadonlyArray<{ readonly id: string; readonly position: Vector3 }>;
  readonly destroyed?: ReadonlyArray<string>;
  readonly expired?: ReadonlyArray<string>;
}

/** As the addon builds it: every objective and contact is resent on each delta. */
export const deltaTick = (parts: DeltaParts): DeltaTickRequest => ({
  ...common(parts),
  type: "delta",
  since_tick: parts.sinceTick,
  changes: {
    mission: mission(parts),
    groups_upserted: parts.groups ?? [],
    groups_moved: parts.moved ?? [],
    groups_destroyed: parts.destroyed ?? [],
    objectives_upserted: parts.objectives ?? [],
    objectives_removed: [],
    known_enemies_upserted: parts.contacts ?? [],
    known_enemies_expired: parts.expired ?? [],
    resources: resources(parts),
  },
});

export const disconnectBody = (reason = "mission_ended"): DisconnectRequest => ({
  ...identity,
  reason,
});

export const grantRequest = (
  nowMs: number,
  overrides: Partial<GrantRequest> = {},
): GrantRequest => ({
  mission_epoch: identity.mission_epoch,
  request_budget: 100,
  expires_at_ms: nowMs + 3_600_000,
  granted_by: "owner@example.com",
  ...overrides,
});
