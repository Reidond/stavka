import type { Doctrine, Vector3 } from "@stavka/protocol";
import { Schema } from "effect";

import {
  type CommandRecord,
  type DecisionRecord,
  type GroupMemory,
  type OrderDraft,
  SergeantAction,
  shownTrigger,
  type StandingOrder,
  type Tactical,
  type World,
} from "../session/model";
import { distance, nearest, round, wirePosition } from "../session/world";
import { SPAWN_COST, SPAWN_TEMPLATES } from "./planner";
import { DEFEND_RADIUS_METERS } from "./rules";
import { defendersOf } from "./strength";

export const GENERAL_INSTRUCTIONS = `You are the commanding general of one faction in an Arma Reforger Conflict mission.
You command native AI infantry squads. You see only what your own squads perceive: contacts are reports with an age, not ground truth.

You receive a situation document: mission, resources, objectives, your groups, known contacts, orders still pending, recent events, and your own recent decisions with their outcomes.

Decide what the faction does next and answer with one JSON object that matches the schema.
- "intent": one line stating what you are trying to achieve now.
- "orders": only the orders that change something. A group with a working order needs no new one. Each order has its own one-line "intent".
  - "attack", "move", "sweep", "defend", "patrol" need "group_id" and a target: an "objective_id" from the document or a "position" [x, z] in metres.
  - "reinforce" spawns one squad for 6 manpower at a held objective ("objective_id") or a "position"; it needs no "group_id".
- "standing_orders": for each group you want to bound, what its sergeant may do on its own between your decisions: any of press, hold, fall_back, flank, call_support, an optional "anchor_objective_id" and a "leash_m" in metres. A sergeant never acts outside it.
- "memory_note": optional, one or two sentences you want to read again at your next decision.

Reading an objective:
- "contested": an enemy of the base's owner is within the base's area, wider than its 50 m capture area; your squads approaching make it "contested" long before they can take it. It is not a capture.
- A capture is running only while "capture_progress" is above 0: while your soldiers in the 50 m capture area outnumber its defenders there, roughly 30 to 100 s in all. When they do not, it reads 0 and later resumes where it stopped. On a base you hold, progress below 1 means an enemy is taking it.
- "can_take_now": false means the base cannot be taken yet, whoever stands in it (it is out of radio range of your network, or a headquarters). An attack on it is rejected and no order will flip it. Attack only bases with "can_take_now": true; when none is, hold what you have.
- "known_defenders": the most enemy soldiers seen at once within 300 m of a base, remembered 10 minutes; unseen ones are not counted. Attack it only with squads ordered in together, at least twice that many soldiers. A squad at or below half strength may not attack it ("group_too_weak").

Reading the rest:
- "reinforce" is rejected ("manpower_reserve") when it would leave manpower below "reserve". While "can_reinforce" is false do not order it; manpower returns over time with each base you hold.
- A group with "player_controlled": true is led by a player now. Never order it and do not count on it; it is yours again when that key is gone.
- An order that failed with "destination_not_reached": the squad could not walk there. Send it again or pick another target.
- An attack that failed with "attack_stalled": the squad fought near the base for five minutes and no capture ran. Gather more squads, pick another base, or pull it back.
- While a squad of yours is in contact you are called at most every 90 s, sooner only when a squad is destroyed or a base lost. Give orders that hold that long.

Use only group and objective ids that appear in the document. Every number you need is already computed; do not estimate distances or counts yourself. Orders that name unknown groups or leave the map are rejected and logged.`;

const actions = ["attack", "move", "sweep", "defend", "patrol", "reinforce"] as const;
const sergeantActions = ["press", "hold", "fall_back", "flank", "call_support"] as const;

/** The JSON Schema sent to inference as `output_schema`. */
export const GENERAL_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "orders", "standing_orders"],
  properties: {
    intent: { type: "string", maxLength: 240 },
    orders: {
      type: "array",
      maxItems: 64,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["action", "intent"],
        properties: {
          action: { type: "string", enum: [...actions] },
          group_id: { type: "string" },
          objective_id: { type: "string" },
          position: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
          radius: { type: "number", exclusiveMinimum: 0, maximum: 2000 },
          intent: { type: "string", maxLength: 240 },
        },
      },
    },
    standing_orders: {
      type: "array",
      maxItems: 64,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["group_id", "allowed"],
        properties: {
          group_id: { type: "string" },
          allowed: { type: "array", items: { type: "string", enum: [...sergeantActions] } },
          anchor_objective_id: { type: "string" },
          leash_m: { type: "number", minimum: 0, maximum: 5000 },
        },
      },
    },
    memory_note: { type: "string", maxLength: 400 },
  },
} as const;

/** The same shape as an Effect Schema: the Commander validates the output itself too. */
export const GeneralOutput = Schema.Struct({
  intent: Schema.String,
  orders: Schema.Array(
    Schema.Struct({
      action: Schema.Literals(actions),
      group_id: Schema.optionalKey(Schema.String),
      objective_id: Schema.optionalKey(Schema.String),
      position: Schema.optionalKey(Schema.Tuple([Schema.Number, Schema.Number])),
      radius: Schema.optionalKey(Schema.Number),
      intent: Schema.String,
    }),
  ),
  standing_orders: Schema.Array(
    Schema.Struct({
      group_id: Schema.String,
      allowed: Schema.Array(SergeantAction),
      anchor_objective_id: Schema.optionalKey(Schema.String),
      leash_m: Schema.optionalKey(Schema.Number),
    }),
  ),
  memory_note: Schema.optionalKey(Schema.String),
});
export type GeneralOutput = typeof GeneralOutput.Type;

const flat = (position: Vector3): readonly [number, number] => [
  round(position[0]),
  round(position[2]),
];

const describeOrder = (command: CommandRecord): string => {
  const target = command.objective_id === null ? "" : ` ${command.objective_id}`;
  return `${command.command.type}${target}`;
};

export interface SituationInput {
  readonly world: World;
  readonly tactical: Tactical;
  readonly doctrine: Doctrine;
  readonly trigger: string;
  /** Commands not yet terminal, oldest first. */
  readonly pending: ReadonlyArray<CommandRecord>;
  /** The general's recent decisions, newest first, with their commands. */
  readonly recent: ReadonlyArray<{
    readonly decision: DecisionRecord;
    readonly commands: ReadonlyArray<CommandRecord>;
  }>;
  readonly contactRangeMeters: number;
  /** Manpower no spawn may take the faction below. */
  readonly reserveManpower: number;
}

/**
 * Working and short-term memory as one compact document. Positions are
 * `[x, z]` in whole metres; every count and distance is computed here.
 */
export const buildSituation = (input: SituationInput) => {
  const { world, tactical } = input;
  const elapsed = world.mission?.time_elapsed_seconds ?? 0;
  const pendingByGroup = new Map<string, CommandRecord>();
  for (const command of input.pending) {
    if (command.group_id !== null) pendingByGroup.set(command.group_id, command);
  }
  return {
    trigger: shownTrigger(input.trigger),
    mission: {
      map: world.mission?.map ?? null,
      elapsed_seconds: round(elapsed),
      doctrine: input.doctrine,
      players: world.mission?.player_count ?? null,
    },
    resources:
      world.resources === null
        ? null
        : {
            manpower: world.resources.manpower,
            spawn_cost: SPAWN_COST,
            reserve: input.reserveManpower,
            can_reinforce:
              world.resources.manpower - SPAWN_COST >= input.reserveManpower &&
              world.groups.length < world.resources.max_active_units &&
              world.resources.reinforcement_cooldown_seconds === 0,
            groups: world.groups.length,
            group_cap: world.resources.max_active_units,
            reinforcement_cooldown_seconds: world.resources.reinforcement_cooldown_seconds,
          },
    objectives: world.objectives.map((objective) => ({
      id: objective.id,
      name: objective.name,
      status: objective.status,
      capture_progress: round(objective.capture_progress, 2),
      ...(objective.capturable === undefined ? {} : { can_take_now: objective.capturable }),
      position: flat(objective.position),
      own_groups_within_300m: world.groups.filter(
        (group) => distance(group.position, objective.position) <= 300,
      ).length,
      contacts_within_range: world.contacts.filter(
        (contact) =>
          distance(contact.last_known_position, objective.position) <= input.contactRangeMeters,
      ).length,
      ...(objective.status === "friendly"
        ? {}
        : { known_defenders: defendersOf(objective, world, tactical.defended) }),
    })),
    groups: world.groups.map((group) => {
      const memory: GroupMemory | undefined = tactical.groups[group.id];
      const closest = nearest(
        group.position,
        world.contacts.map((contact) => ({ ...contact, position: contact.last_known_position })),
      );
      const pending = pendingByGroup.get(group.id);
      return {
        id: group.id,
        position: flat(group.position),
        strength: `${group.strength.current}/${group.strength.max}`,
        status: group.status,
        controllable: memory?.uncontrollable !== true && group.status !== "initializing",
        ...(group.controllable === false ? { player_controlled: true } : {}),
        order:
          memory?.assignment == null
            ? null
            : `${memory.assignment.command_type}${
                memory.assignment.objective_id === null ? "" : ` ${memory.assignment.objective_id}`
              }${memory.assignment.active ? "" : " (ended)"}`,
        pending_order: pending === undefined ? null : describeOrder(pending),
        sergeant_may: memory?.standing.allowed ?? [],
        nearest_contact_m:
          closest === undefined ? null : round(distance(group.position, closest.position)),
        casualties_recent: memory?.casualties_at_ms.length ?? 0,
      };
    }),
    contacts: world.contacts.map((contact) => ({
      id: contact.id,
      position: flat(contact.last_known_position),
      type: contact.type,
      estimated_count: contact.estimated_count,
      confidence: contact.confidence,
      age_seconds: round(contact.age_seconds),
      reported_by: contact.reported_by,
    })),
    recent_decisions: input.recent.map(({ decision, commands }) => ({
      intent: decision.intent,
      status: decision.status,
      orders: commands.map(
        (command) =>
          `${describeOrder(command)}${command.group_id === null ? "" : ` by ${command.group_id}`}: ${
            command.status
          }${command.reason === null ? "" : ` (${command.reason})`}`,
      ),
      rejected: decision.orders
        .filter((order) => order.rejection !== null)
        .map((order) => `${order.type}: ${order.rejection}`),
    })),
    notes: tactical.notes,
  };
};

export interface GeneralPlan {
  readonly drafts: ReadonlyArray<OrderDraft>;
  /** Orders that could not even be turned into a command. */
  readonly unresolved: ReadonlyArray<{
    readonly type: string;
    readonly group_id: string | null;
    readonly intent: string;
    readonly reason: string;
    readonly params: unknown;
  }>;
  readonly standing: ReadonlyArray<{ readonly group_id: string; readonly order: StandingOrder }>;
}

/** Turns the model's orders into command drafts for the planner. */
export const toPlan = (output: GeneralOutput, world: World): GeneralPlan => {
  const drafts: Array<OrderDraft> = [];
  const unresolved: Array<GeneralPlan["unresolved"][number]> = [];
  for (const order of output.orders) {
    const objective =
      order.objective_id === undefined
        ? undefined
        : world.objectives.find((candidate) => candidate.id === order.objective_id);
    const group =
      order.group_id === undefined
        ? undefined
        : world.groups.find((candidate) => candidate.id === order.group_id);
    const fail = (reason: string) =>
      unresolved.push({
        type: order.action,
        group_id: order.group_id ?? null,
        intent: order.intent,
        reason,
        params: order,
      });
    if (order.objective_id !== undefined && objective === undefined) {
      fail("unknown_objective");
      continue;
    }
    const height = objective?.position[1] ?? group?.position[1] ?? 0;
    const target: Vector3 | undefined =
      order.position !== undefined
        ? wirePosition([order.position[0], height, order.position[1]])
        : objective === undefined
          ? undefined
          : wirePosition(objective.position);
    if (target === undefined) {
      fail("missing_target");
      continue;
    }
    const objectiveId = objective?.id ?? null;
    const intent = order.intent;
    if (order.action === "reinforce") {
      drafts.push({
        body: {
          type: "spawn_group",
          params: {
            template: SPAWN_TEMPLATES[0] ?? "infantry_squad",
            position: target,
            ...(objectiveId === null ? {} : { target_objective: objectiveId }),
          },
        },
        intent,
        objective_id: objectiveId,
      });
      continue;
    }
    if (order.group_id === undefined) {
      fail("missing_group");
      continue;
    }
    const groupId = order.group_id;
    switch (order.action) {
      case "attack":
        drafts.push({
          body: { type: "attack_group", params: { group_id: groupId, destination: target } },
          intent,
          objective_id: objectiveId,
        });
        break;
      case "move":
        drafts.push({
          body: { type: "move_group", params: { group_id: groupId, destination: target } },
          intent,
          objective_id: objectiveId,
        });
        break;
      case "sweep":
        drafts.push({
          body: { type: "sweep_group", params: { group_id: groupId, destination: target } },
          intent,
          objective_id: objectiveId,
        });
        break;
      case "defend":
        drafts.push({
          body: {
            type: "defend_group",
            params: {
              group_id: groupId,
              position: target,
              radius: order.radius ?? DEFEND_RADIUS_METERS,
            },
          },
          intent,
          objective_id: objectiveId,
        });
        break;
      case "patrol":
        drafts.push({
          body: {
            type: "patrol_group",
            params: { group_id: groupId, position: target, radius: order.radius ?? 150 },
          },
          intent,
          objective_id: objectiveId,
        });
        break;
    }
  }
  const standing = output.standing_orders
    .filter((entry) => world.groups.some((group) => group.id === entry.group_id))
    .map((entry) => ({
      group_id: entry.group_id,
      order: {
        allowed: [...new Set(entry.allowed)],
        anchor_objective_id:
          entry.anchor_objective_id !== undefined &&
          world.objectives.some((objective) => objective.id === entry.anchor_objective_id)
            ? entry.anchor_objective_id
            : null,
        leash_m: Math.min(5000, Math.max(0, entry.leash_m ?? 400)),
        source: "general" as const,
      },
    }));
  return { drafts, unresolved, standing };
};
