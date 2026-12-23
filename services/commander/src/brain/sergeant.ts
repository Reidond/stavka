import type { Answer, ClassifyRequest, Question } from "@stavka/inference-api";
import type { GameEvent, GroupState, Vector3 } from "@stavka/protocol";

import type { CommanderSettings } from "../config";
import type { GroupMemory, OrderDraft, SergeantAction, World } from "../session/model";
import { distance, nearest, round, wirePosition } from "../session/world";
import { type CurrentOrder, shownStatus } from "./orders";

/** Casualties older than this no longer count as recent. */
export const CASUALTY_WINDOW_MS = 120_000;
/** A flank goes this far to the side of the contact. */
const FLANK_OFFSET_METERS = 120;
const HOLD_RADIUS_METERS = 30;

/**
 * What a sergeant is told about its group: a short list of facts computed in
 * code. Never a raw snapshot, and never a number the model has to work out.
 */
export interface GroupFacts {
  readonly group_id: string;
  readonly strength_current: number;
  readonly strength_fraction: number;
  readonly status: string;
  /** The kind of order the squad still has to carry out, or `none`: also once the game ended it. */
  readonly order: string;
  readonly objective_status: string | null;
  readonly distance_to_objective_m: number | null;
  /**
   * Contacts within `contactRangeMeters`. The addon reports one contact per
   * enemy soldier a squad perceives (`estimated_count` 1, `PRODUCT.md`
   * section 8), so this is the count of enemy soldiers seen; nobody unseen is
   * in it, and the action question says so.
   */
  readonly contacts_in_range: number;
  /** Own soldiers per estimated enemy among contacts in range: a ceiling, as unseen enemies are not counted. */
  readonly strength_ratio: number;
  readonly nearest_contact_m: number;
  readonly nearest_contact_age_s: number;
  readonly nearest_contact_confidence: string;
  readonly contact_to_objective_m: number | null;
  readonly casualties_last_2_min: number;
  readonly seconds_since_last_casualty: number | null;
  readonly may: ReadonlyArray<SergeantAction>;
}

export interface SergeantCase {
  readonly group: GroupState;
  readonly facts: GroupFacts;
  /** Last known position of the nearest contact. */
  readonly contact: Vector3;
  readonly anchor: Vector3 | null;
  readonly trigger: string;
}

/**
 * The facts for one group, or `null` when it has nothing to react to: no
 * contact within range. Such a group keeps its order without a question.
 */
export const sergeantCase = (
  group: GroupState,
  memory: GroupMemory,
  order: CurrentOrder | undefined,
  world: World,
  nowMs: number,
  settings: Pick<CommanderSettings, "contactRangeMeters">,
  trigger: string,
): SergeantCase | null => {
  const contacts = world.contacts
    .map((contact) => ({ ...contact, position: contact.last_known_position }))
    .filter((contact) => distance(contact.position, group.position) <= settings.contactRangeMeters);
  const closest = nearest(group.position, contacts);
  if (closest === undefined) return null;
  const objectiveId = memory.standing.anchor_objective_id ?? memory.assignment?.objective_id;
  const objective =
    objectiveId == null
      ? undefined
      : world.objectives.find((candidate) => candidate.id === objectiveId);
  const anchor = objective?.position ?? memory.assignment?.position ?? null;
  const recent = memory.casualties_at_ms.filter((at) => nowMs - at <= CASUALTY_WINDOW_MS);
  const lastCasualty = memory.casualties_at_ms.at(-1);
  const enemies = contacts.reduce((sum, contact) => sum + Math.max(1, contact.estimated_count), 0);
  return {
    group,
    contact: closest.position,
    anchor,
    trigger,
    facts: {
      group_id: group.id,
      strength_current: group.strength.current,
      strength_fraction:
        group.strength.max === 0 ? 0 : round(group.strength.current / group.strength.max, 2),
      status: group.status,
      // Not the assignment: that one stays after an order was carried out.
      order: order?.type ?? "none",
      objective_status: objective === undefined ? null : shownStatus(objective),
      distance_to_objective_m: anchor === null ? null : round(distance(group.position, anchor)),
      contacts_in_range: contacts.length,
      strength_ratio: round(group.strength.current / enemies, 2),
      nearest_contact_m: round(distance(group.position, closest.position)),
      nearest_contact_age_s: round(closest.age_seconds),
      nearest_contact_confidence: closest.confidence,
      contact_to_objective_m: anchor === null ? null : round(distance(closest.position, anchor)),
      casualties_last_2_min: recent.length,
      seconds_since_last_casualty:
        lastCasualty === undefined ? null : round((nowMs - lastCasualty) / 1000),
      may: memory.standing.allowed,
    },
  };
};

const ACTION_CRITERIA: Record<SergeantAction, string> = {
  press: "Advance on the contact and attack it.",
  hold: "Stay in place and defend the current position.",
  fall_back: "Break contact and withdraw to the nearest held objective.",
  flank: "Move around the contact and sweep it from the side.",
  call_support: "Keep the current order and ask the general for help.",
};

export const URGENCY_LEVELS = ["routine", "elevated", "critical"] as const;

export interface TriageFacts {
  readonly events: ReadonlyArray<{
    readonly type: string;
    readonly significance: string;
    readonly group_id: string;
    readonly group_known: boolean;
  }>;
  readonly urgent_events: number;
  readonly seconds_since_general_decision: number | null;
  readonly groups: number;
  readonly contacts: number;
}

export const triageFacts = (
  events: ReadonlyArray<GameEvent>,
  world: World,
  secondsSinceGeneral: number | null,
): TriageFacts => ({
  events: events.map((event) => ({
    type: event.type,
    significance: event.significance,
    group_id: event.group_id,
    group_known: world.groups.some((group) => group.id === event.group_id),
  })),
  urgent_events: events.filter((event) => event.significance === "urgent").length,
  seconds_since_general_decision: secondsSinceGeneral,
  groups: world.groups.length,
  contacts: world.contacts.length,
});

export const TRIAGE_QUESTION = "triage.early";

/**
 * One classify request for several groups. Groups are keyed `g0`, `g1`, … in
 * the state and in the question names so a group id never has to fit a key.
 */
export const buildClassify = (cases: ReadonlyArray<SergeantCase>, triage: TriageFacts | null) => {
  const groups: Record<string, GroupFacts> = {};
  const questions: Record<string, Question> = {};
  cases.forEach((entry, index) => {
    const key = `g${index}`;
    groups[key] = entry.facts;
    questions[`${key}.action`] = {
      type: "choice",
      text: `What should group ${key} do now? Each contact is one enemy soldier it has seen; enemies nobody has seen are not counted.`,
      criteria: ACTION_CRITERIA,
    };
    questions[`${key}.threat`] = {
      type: "noul",
      text: `Is the nearest contact a threat to the objective of group ${key}?`,
    };
    questions[`${key}.urgency`] = {
      type: "score",
      text: `How urgent is the situation of group ${key}?`,
      criteria: [...URGENCY_LEVELS],
    };
  });
  if (triage !== null) {
    questions[TRIAGE_QUESTION] = {
      type: "noul",
      text: "Do these events warrant an immediate new decision from the general?",
    };
  }
  return {
    state: {
      groups,
      ...(triage === null ? {} : { triage }),
    } as unknown as ClassifyRequest["state"],
    questions,
  };
};

export interface SergeantVerdict {
  /** The action to take, or `null` to keep the current order. */
  readonly action: SergeantAction | null;
  /** Why nothing was done, or what was chosen. */
  readonly reason: string;
  readonly chosen: string | null;
  readonly confidence: number | null;
  readonly threat: number | null;
  readonly urgency: number | null;
  /** The sergeant wants the general to look now. */
  readonly escalate: boolean;
}

const isAction = (label: string): label is SergeantAction => label in ACTION_CRITERIA;

/** Applies the confidence threshold and the general's standing order. */
export const judge = (
  key: string,
  answers: Readonly<Record<string, Answer>>,
  memory: GroupMemory,
  nowMs: number,
  settings: Pick<CommanderSettings, "sergeantConfidence" | "sergeantHeartbeatMs">,
): SergeantVerdict => {
  const action = answers[`${key}.action`];
  const threat = answers[`${key}.threat`];
  const urgency = answers[`${key}.urgency`];
  const threatProbability = threat?.type === "noul" ? threat.probability : null;
  const urgencyScore =
    urgency?.type === "score" && urgency.confidence >= settings.sergeantConfidence
      ? urgency.score
      : null;
  const base = { threat: threatProbability, urgency: urgencyScore };
  if (action?.type !== "choice" || !isAction(action.label)) {
    return {
      ...base,
      action: null,
      reason: "no_answer",
      chosen: null,
      confidence: null,
      escalate: false,
    };
  }
  const chosen = action.label;
  const verdict = (picked: SergeantAction | null, reason: string, escalate = false) => ({
    ...base,
    action: picked,
    reason,
    chosen,
    confidence: action.confidence,
    escalate,
  });
  if (action.confidence < settings.sergeantConfidence) return verdict(null, "below_confidence");
  if (!memory.standing.allowed.includes(chosen)) {
    return verdict(null, "outside_standing_order");
  }
  const critical = urgencyScore !== null && urgencyScore >= URGENCY_LEVELS.length - 1;
  if (chosen === "call_support") return verdict("call_support", "acted", true);
  const repeated =
    memory.sergeant_last_action === chosen &&
    memory.sergeant_last_action_at_ms !== null &&
    nowMs - memory.sergeant_last_action_at_ms < settings.sergeantHeartbeatMs;
  if (repeated) return verdict(null, "already_doing_it", critical);
  return verdict(chosen, "acted", critical && (threatProbability ?? 0) >= 0.5);
};

/** The command a sergeant's action becomes, or `null` when it issues none. */
export const actionDraft = (
  action: SergeantAction,
  entry: SergeantCase,
  world: World,
): OrderDraft | null => {
  const { group, contact } = entry;
  const objectiveId = null;
  switch (action) {
    case "press":
      return {
        body: {
          type: "attack_group",
          params: { group_id: group.id, destination: wirePosition(contact) },
        },
        intent: `Sergeant of ${group.id}: press the contact.`,
        objective_id: objectiveId,
      };
    case "hold":
      return {
        body: {
          type: "defend_group",
          params: {
            group_id: group.id,
            position: wirePosition(group.position),
            radius: HOLD_RADIUS_METERS,
          },
        },
        intent: `Sergeant of ${group.id}: hold in place.`,
        objective_id: objectiveId,
      };
    case "fall_back": {
      const held = world.objectives.filter((objective) => objective.status === "friendly");
      const refuge = nearest(group.position, held);
      const destination = refuge?.position ?? entry.anchor;
      if (destination === null) return null;
      return {
        body: {
          type: "move_group",
          params: { group_id: group.id, destination: wirePosition(destination) },
        },
        intent: `Sergeant of ${group.id}: fall back${refuge === undefined ? "" : ` to ${refuge.name}`}.`,
        objective_id: refuge?.id ?? null,
      };
    }
    case "flank": {
      const dx = contact[0] - group.position[0];
      const dz = contact[2] - group.position[2];
      const length = Math.hypot(dx, dz);
      if (length === 0) return null;
      // Perpendicular to the line of contact; the left side, deterministically.
      const side: Vector3 = [
        contact[0] + (-dz / length) * FLANK_OFFSET_METERS,
        contact[1],
        contact[2] + (dx / length) * FLANK_OFFSET_METERS,
      ];
      return {
        body: {
          type: "sweep_group",
          params: { group_id: group.id, destination: wirePosition(side) },
        },
        intent: `Sergeant of ${group.id}: flank the contact.`,
        objective_id: objectiveId,
      };
    }
    case "call_support":
      return null;
  }
};

const targetOf = (draft: OrderDraft): Vector3 | null => {
  const { body } = draft;
  switch (body.type) {
    case "attack_group":
    case "move_group":
    case "sweep_group":
      return body.params.destination;
    case "defend_group":
    case "patrol_group":
      return body.params.position;
    default:
      return null;
  }
};

/**
 * A sergeant may not send its group farther from its anchor than the leash.
 * An order that takes the group no farther from the anchor than it stands now
 * is not leaving: a squad still on its way to a far objective may hold where
 * it is. A fall back is never outside it either: it goes to the nearest held
 * objective, and a squad attacking a base is by then farther than any leash
 * from the ground it would withdraw to. The standing order allows a fall back
 * or it does not; the leash bounds where a press or a flank may lead.
 */
export const insideLeash = (draft: OrderDraft, entry: SergeantCase, leashMeters: number) => {
  // The only move a sergeant orders is its fall back (`actionDraft`).
  if (draft.body.type === "move_group") return true;
  const target = targetOf(draft);
  if (target === null) return true;
  const anchor = entry.anchor ?? entry.group.position;
  const reach = distance(target, anchor);
  return reach <= leashMeters || reach <= distance(entry.group.position, anchor);
};
