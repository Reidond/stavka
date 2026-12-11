import { Schema } from "effect";

import type { CommandRecord, DecisionRecord, Meta, World } from "../session/model";
import { shownTrigger } from "../session/model";
import { round } from "../session/world";

export const DEBRIEF_INSTRUCTIONS = `You are writing the after-action debrief of an AI commander for the operator who ran the mission.
You receive the commander's own log: what it believed, every decision with its stated intent, the orders it issued and what became of them, orders its planner rejected, and how its mode changed.

Write Markdown with these sections: "What the commander believed", "What it ordered and why", "Where it was wrong", "How the fight turned".
Be specific and honest: quote intents, name groups and objectives, and say plainly when an order failed or a belief was mistaken. Use only what is in the log; do not invent events. Answer with one JSON object: {"markdown": "..."}.`;

export const DEBRIEF_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["markdown"],
  properties: { markdown: { type: "string", minLength: 1 } },
} as const;

export const DebriefOutput = Schema.Struct({ markdown: Schema.String.check(Schema.isNonEmpty()) });

export interface DebriefInput {
  readonly meta: Meta;
  readonly world: World;
  /** Oldest first. */
  readonly decisions: ReadonlyArray<DecisionRecord>;
  readonly commands: ReadonlyArray<CommandRecord>;
  /** Deciders whose list reached its limit: older entries of theirs were not read. */
  readonly capped?: ReadonlyArray<DecisionRecord["actor"]>;
}

const outcomeCounts = (commands: ReadonlyArray<CommandRecord>) => {
  const counts: Record<string, number> = {};
  for (const command of commands) counts[command.status] = (counts[command.status] ?? 0) + 1;
  return counts;
};

/** The log, condensed to what a writer needs. Sergeant decisions are counted, not listed. */
export const buildDebriefInput = (input: DebriefInput) => {
  const byDecision = new Map<string, Array<CommandRecord>>();
  for (const command of input.commands) {
    if (command.decision_id === null) continue;
    const list = byDecision.get(command.decision_id) ?? [];
    list.push(command);
    byDecision.set(command.decision_id, list);
  }
  const sergeants = input.decisions.filter((decision) => decision.actor === "sergeant");
  const sergeantActions: Record<string, number> = {};
  for (const decision of sergeants) {
    const key = decision.status === "applied" ? decision.intent : "kept order";
    sergeantActions[key] = (sergeantActions[key] ?? 0) + 1;
  }
  return {
    mission: {
      id: input.meta.mission_id,
      map: input.meta.map_name,
      faction: input.meta.faction,
      doctrine: input.meta.doctrine,
      elapsed_seconds: round(input.world.mission?.time_elapsed_seconds ?? 0),
    },
    final_state: {
      objectives: input.world.objectives.map((objective) => ({
        id: objective.id,
        name: objective.name,
        status: objective.status,
      })),
      groups: input.world.groups.length,
      manpower: input.world.resources?.manpower ?? null,
    },
    mode_changes: input.meta.notes.map((note) => note.text),
    decisions: input.decisions
      .filter((decision) => decision.actor !== "sergeant")
      .map((decision) => ({
        actor: decision.actor,
        trigger: shownTrigger(decision.trigger),
        status: decision.status,
        intent: decision.intent,
        note: decision.note,
        orders: (byDecision.get(decision.id) ?? []).map((command) => ({
          type: command.command.type,
          group_id: command.group_id,
          objective_id: command.objective_id,
          intent: command.intent,
          outcome: command.status,
          reason: command.reason,
        })),
        rejected: decision.orders
          .filter((order) => order.rejection !== null)
          .map((order) => ({
            type: order.type,
            group_id: order.group_id,
            reason: order.rejection,
          })),
      })),
    sergeants: { decisions: sergeants.length, actions: sergeantActions },
    order_outcomes: outcomeCounts(input.commands),
    // Present only when the log was longer than what was read, so the writer
    // does not take the start of the list for the start of the mission.
    ...(input.capped === undefined || input.capped.length === 0
      ? {}
      : {
          log_limits: `Only the newest decisions were read for: ${input.capped.join(", ")}. Earlier ones exist and are not shown.`,
        }),
  };
};

/**
 * The debrief without a model: the same log laid out as Markdown. Used when no
 * grant authorizes `stavka/heavy`, and kept as the text of a failed debrief.
 */
export const ruleDebrief = (input: DebriefInput): string => {
  const digest = buildDebriefInput(input);
  const lines: Array<string> = [
    `# Debrief — ${digest.mission.id} (${digest.mission.faction})`,
    "",
    `Map ${digest.mission.map}, doctrine ${digest.mission.doctrine}, ${digest.mission.elapsed_seconds} s elapsed. Written from the decision log without a model.`,
    "",
    "## Final state",
    "",
    ...digest.final_state.objectives.map(
      (objective) => `- ${objective.name} (${objective.id}): ${objective.status}`,
    ),
    `- Groups alive: ${digest.final_state.groups}; manpower left: ${digest.final_state.manpower ?? "unknown"}`,
    "",
    "## Decisions",
    "",
  ];
  if (digest.decisions.length === 0) lines.push("No decisions were logged.");
  for (const decision of digest.decisions) {
    lines.push(
      `- **${decision.actor}** (${decision.trigger}, ${decision.status}): ${decision.intent || "no stated intent"}`,
    );
    for (const order of decision.orders) {
      lines.push(
        `  - ${order.type}${order.group_id === null ? "" : ` ${order.group_id}`} — ${order.intent} → ${order.outcome}${order.reason === null ? "" : ` (${order.reason})`}`,
      );
    }
    for (const rejected of decision.rejected) {
      lines.push(`  - rejected ${rejected.type}: ${rejected.reason}`);
    }
  }
  lines.push(
    "",
    "## Sergeants",
    "",
    `${digest.sergeants.decisions} sergeant decisions.`,
    ...Object.entries(digest.sergeants.actions).map(([action, count]) => `- ${action}: ${count}`),
    "",
    "## Order outcomes",
    "",
    ...Object.entries(digest.order_outcomes).map(([status, count]) => `- ${status}: ${count}`),
    "",
    "## Mode changes",
    "",
    ...(digest.mode_changes.length === 0
      ? ["None."]
      : digest.mode_changes.map((text) => `- ${text}`)),
    "",
  );
  return lines.join("\n");
};
