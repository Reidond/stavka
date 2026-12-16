import { Schema } from "effect";

import type { CommandRecord, DecisionRecord, Meta, World } from "../session/model";
import { shownTrigger } from "../session/model";
import { round } from "../session/world";

export const DEBRIEF_INSTRUCTIONS = `You are writing the after-action debrief of an AI commander for the operator who ran the mission.
You receive the commander's own log: what it believed, every decision with its stated intent, the orders it issued and what became of them, orders its planner rejected, and how its mode changed.

Write Markdown with these sections: "What the commander believed", "What it ordered and why", "Where it was wrong", "How the fight turned".
Be specific and honest: quote intents, name groups and objectives, and say plainly when an order failed or a belief was mistaken. Use only what is in the log; do not invent events. Answer with one JSON object: {"markdown": "..."}.`;

/**
 * The native seat's debrief (`hq_mode`): the same, and how to read the
 * game's own result and what a created task does and does not show. A squad
 * session keeps `DEBRIEF_INSTRUCTIONS` unchanged.
 */
export const HQ_DEBRIEF_INSTRUCTIONS = `${DEBRIEF_INSTRUCTIONS}
"game_outcome" is the game's own end result; state it as given. When it is "not reported", say the result is unknown and claim no victory or defeat. On this native commander seat a created task says only that the game made it: never present it as carried out, or a base as taken, unless the final objectives show it. Squad, manpower and resource figures are not part of this log.`;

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

const objectivesOf = (world: World) =>
  world.objectives.map((objective) => ({
    id: objective.id,
    name: objective.name,
    status: objective.status,
  }));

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
  const hq = input.meta.hq_mode === true;
  return {
    mission: {
      ...(hq ? { hq_mode: true } : {}),
      id: input.meta.mission_id,
      map: input.meta.map_name,
      faction: input.meta.faction,
      doctrine: input.meta.doctrine,
      elapsed_seconds: round(input.world.mission?.time_elapsed_seconds ?? 0),
    },
    // A squad session's digest is as it was: it never asks for the outcome.
    ...(hq || input.meta.outcome != null
      ? {
          game_outcome:
            input.meta.outcome == null
              ? ("not reported" as const)
              : {
                  own_result: input.meta.outcome.own_result,
                  winner_factions: input.meta.outcome.winner_factions,
                  end_reason: input.meta.outcome.end_reason,
                },
        }
      : {}),
    final_state: hq
      ? {
          // The faction's own map: a base out of its radio range reads neutral.
          objectives: objectivesOf(input.world),
          native_tasks_live: (input.world.hq?.tasks ?? []).map((task) => task.task_id),
          // Squad and resource figures are not game state on the native seat.
          execution: "not reported",
        }
      : {
          objectives: objectivesOf(input.world),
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

const outcomeLine = (
  outcome:
    | "not reported"
    | {
        readonly own_result: string;
        readonly winner_factions: ReadonlyArray<string>;
        readonly end_reason: string;
      },
): string =>
  typeof outcome === "string"
    ? "The game reported no result: unknown."
    : `The game ended the mission: ${
        outcome.own_result === "won" ? "won" : outcome.own_result === "lost" ? "lost" : "no winner"
      } (winners: ${outcome.winner_factions.length === 0 ? "none" : outcome.winner_factions.join(", ")}; ${outcome.end_reason}).`;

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
    ...("game_outcome" in digest ? ["## Result", "", outcomeLine(digest.game_outcome), ""] : []),
    "## Final state",
    "",
    ...digest.final_state.objectives.map(
      (objective) => `- ${objective.name} (${objective.id}): ${objective.status}`,
    ),
    "groups" in digest.final_state
      ? `- Groups alive: ${digest.final_state.groups}; manpower left: ${digest.final_state.manpower ?? "unknown"}`
      : `- Native tasks still live: ${digest.final_state.native_tasks_live.length === 0 ? "none" : digest.final_state.native_tasks_live.join(", ")}; execution by squads: not reported`,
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
