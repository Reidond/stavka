import type {
  Command,
  CommandReceipt,
  GameEvent,
  GroupState,
  KnownEnemy,
  ObjectiveState,
  TickResponse,
  Vector3,
} from "@stavka/protocol";

import { fullTick, group as groupState, identity } from "../../eval/support/bodies";
import type { TestSession } from "./session";

/**
 * A scripted stand-in for the addon's order handling, written from
 * `mods/Stavka/scripts/Game/Stavka/StavkaGroups.c`. It answers commands as
 * the addon does and walks squads towards where they were sent:
 *
 * - `Assign`: a new order fails the group's running one as `superseded`, sets
 *   the status (`engaged`, `defending`, `moving`) and is `accepted`.
 * - `Refresh`: a move, attack or sweep that arrived is `completed` and the
 *   group is `idle`; a defence never completes.
 * - `Spawn`: six manpower under the group cap, `accepted (<group>)`, the squad
 *   is `initializing` for four seconds, then `idle` and `completed (<group>)`.
 *
 * Every tick is a full snapshot, so the Commander's world is this one.
 */
export interface ScriptedSquad {
  state: GroupState;
  pending: string | null;
  kind: Command["type"] | null;
  target: Vector3 | null;
  readyAtMs: number | null;
}

export interface ScriptedAddonOptions {
  readonly groups: ReadonlyArray<GroupState>;
  readonly objectives: ReadonlyArray<ObjectiveState>;
  readonly manpower?: number;
  readonly maxGroups?: number;
  /** Metres a second, by the kind of order the squad is walking under. */
  readonly speed?: (kind: Command["type"]) => number;
  readonly tickMs?: number;
}

export interface ReceivedOrder {
  readonly command: Command;
  readonly at_ms: number;
}

export interface ScriptedAddon {
  readonly squads: Map<string, ScriptedSquad>;
  objectives: Array<ObjectiveState>;
  contacts: Array<KnownEnemy>;
  manpower: number;
  /** Every command the Commander sent, in order. */
  readonly orders: Array<ReceivedOrder>;
  /** The addon's last word on each command. */
  readonly receipts: Map<string, CommandReceipt>;
  /** Every receipt it ever wrote, in order, as its log shows them. */
  readonly log: Array<CommandReceipt>;
  /** Posts one tick, runs what the reply orders and moves the world on by one tick. */
  readonly tick: () => Promise<TickResponse>;
  /** Ticks and fires the session's alarm when it is due, for this long. */
  readonly run: (durationMs: number) => Promise<void>;
  readonly destroy: (groupId: string) => void;
}

const SPAWN_COST = 6;
const ARRIVAL_METERS = 10;

const flatDistance = (left: Vector3, right: Vector3): number =>
  Math.hypot(left[0] - right[0], left[2] - right[2]);

const destinationOf = (command: Command): Vector3 | null => {
  switch (command.type) {
    case "move_group":
    case "attack_group":
    case "sweep_group":
      return command.params.destination;
    case "defend_group":
    case "patrol_group":
      return command.params.position;
    default:
      return null;
  }
};

const STATUS: Partial<Record<Command["type"], GroupState["status"]>> = {
  move_group: "moving",
  attack_group: "engaged",
  sweep_group: "engaged",
  defend_group: "defending",
  patrol_group: "patrolling",
};

export const scriptedAddon = (
  session: TestSession,
  options: ScriptedAddonOptions,
): ScriptedAddon => {
  const tickMs = options.tickMs ?? 5_000;
  const speed = options.speed ?? (() => 2.5);
  const squads = new Map<string, ScriptedSquad>(
    options.groups.map((state) => [
      state.id,
      { state, pending: null, kind: null, target: null, readyAtMs: null },
    ]),
  );
  const orders: Array<ReceivedOrder> = [];
  const receipts = new Map<string, CommandReceipt>();
  const log: Array<CommandReceipt> = [];
  let dirty = new Map<string, CommandReceipt>();
  let events: Array<GameEvent> = [];
  let eventSeq = 0;
  let tickId = 0;
  let alarmsSeen = 0;

  const result = (id: string, status: CommandReceipt["status"], reason?: string) => {
    const receipt: CommandReceipt =
      reason === undefined ? { command_id: id, status } : { command_id: id, status, reason };
    receipts.set(id, receipt);
    dirty.set(id, receipt);
    log.push(receipt);
  };

  const addon: ScriptedAddon = {
    squads,
    objectives: [...options.objectives],
    contacts: [],
    manpower: options.manpower ?? 48,
    orders,
    receipts,
    log,
    tick: async () => {
      const reply = await session.ok({
        op: "tick",
        body: fullTick({
          tickId,
          groups: [...squads.values()].map((squad) => squad.state),
          objectives: addon.objectives,
          contacts: addon.contacts,
          receipts: [...dirty.values()],
          events,
          manpower: addon.manpower,
          maxGroups: options.maxGroups ?? 12,
        }),
      });
      tickId += 1;
      dirty = new Map();
      events = [];
      for (const command of reply.commands) execute(command);
      step();
      return reply;
    },
    run: async (durationMs) => {
      const until = session.clock.now + durationMs;
      while (session.clock.now < until) {
        await addon.tick();
        const next = session.clock.now + tickMs;
        // The Durable Object alarm fires when it is due, between two ticks.
        for (let guard = 0; guard < 50; guard += 1) {
          const due = session.alarms.length > alarmsSeen ? session.alarms.at(-1) : undefined;
          if (due === undefined || due > next) break;
          alarmsSeen = session.alarms.length;
          session.clock.now = Math.max(session.clock.now, due);
          await session.alarm();
        }
        session.clock.now = next;
      }
    },
    destroy: (groupId) => {
      const squad = squads.get(groupId);
      if (squad === undefined) return;
      if (squad.pending !== null) result(squad.pending, "failed", "group_destroyed");
      squads.delete(groupId);
      eventSeq += 1;
      events.push({
        id: `${identity.session_id}:${identity.mission_epoch}:${eventSeq}`,
        type: "group_destroyed",
        timestamp: Math.round(session.clock.now / 1000),
        significance: "urgent",
        group_id: groupId,
        position: squad.state.position,
      });
    },
  };

  const execute = (command: Command) => {
    if (receipts.has(command.command_id)) {
      // A repeated id is answered with the receipt it already has.
      dirty.set(command.command_id, receipts.get(command.command_id)!);
      return;
    }
    orders.push({ command, at_ms: session.clock.now });
    if (command.type === "spawn_group") {
      if (squads.size >= (options.maxGroups ?? 12) || addon.manpower < SPAWN_COST) {
        result(command.command_id, "failed", "reinforcement_limit");
        return;
      }
      const id = `g-${command.command_id}`;
      squads.set(id, {
        state: groupState(id, command.params.position, { status: "initializing" }),
        pending: command.command_id,
        kind: "spawn_group",
        target: null,
        readyAtMs: session.clock.now + 4_000,
      });
      addon.manpower -= SPAWN_COST;
      result(command.command_id, "accepted", id);
      return;
    }
    if (command.type === "set_objective") {
      result(command.command_id, "failed", "native_capture_is_engine_owned");
      return;
    }
    const squad = squads.get(command.params.group_id);
    if (squad === undefined) {
      result(command.command_id, "failed", "group_not_controllable");
      return;
    }
    if (command.type === "despawn_group") {
      if (squad.pending !== null) result(squad.pending, "failed", "despawned");
      squads.delete(command.params.group_id);
      result(command.command_id, "completed");
      return;
    }
    if (squad.pending !== null) result(squad.pending, "failed", "superseded");
    squad.pending = command.command_id;
    squad.kind = command.type;
    squad.target = destinationOf(command);
    squad.state = { ...squad.state, status: STATUS[command.type] ?? "idle" };
    result(command.command_id, "accepted");
  };

  const step = () => {
    const seconds = tickMs / 1000;
    for (const squad of squads.values()) {
      if (squad.kind === "spawn_group" && squad.pending !== null) {
        if (squad.readyAtMs !== null && session.clock.now + tickMs >= squad.readyAtMs) {
          const spawnId = squad.pending;
          squad.pending = null;
          squad.kind = null;
          squad.state = { ...squad.state, status: "idle" };
          result(spawnId, "completed", squad.state.id);
        }
        continue;
      }
      if (squad.target === null || squad.kind === null) continue;
      const [x, y, z] = squad.state.position;
      const left = flatDistance(squad.state.position, squad.target);
      const stride = speed(squad.kind) * seconds;
      const share = left <= stride ? 1 : stride / left;
      squad.state = {
        ...squad.state,
        position: [
          Math.round((x + (squad.target[0] - x) * share) * 1000) / 1000,
          y,
          Math.round((z + (squad.target[2] - z) * share) * 1000) / 1000,
        ],
      };
      const arrived = flatDistance(squad.state.position, squad.target) <= ARRIVAL_METERS;
      if (arrived && squad.pending !== null && squad.kind !== "defend_group") {
        if (squad.kind !== "patrol_group") {
          result(squad.pending, "completed");
          squad.pending = null;
          squad.kind = null;
          squad.target = null;
          squad.state = { ...squad.state, status: "idle" };
        }
      }
    }
  };

  return addon;
};
