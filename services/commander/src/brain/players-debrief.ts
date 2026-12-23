import { MAX_PLAYERS_DEBRIEF_LINES, type MissionOutcome } from "@stavka/protocol";
import { Exit, Schema } from "effect";

import type { DecisionRecord } from "../session/model";
import { playersLine } from "./hq";

/** What the seat's situation (`buildHqSituation`) said when the model decided. */
const Seen = Schema.Struct({
  bases_held: Schema.Number,
  mission: Schema.Struct({ elapsed_seconds: Schema.Number }),
});
const decodeSeen = Schema.decodeUnknownExit(Seen);

export interface PlayersDebriefInput {
  /** The general's decisions of the match, oldest first. */
  readonly decisions: ReadonlyArray<DecisionRecord>;
  /** The bases the faction's own map shows as held when the game ended. */
  readonly basesHeld: number;
  readonly outcome: Pick<MissionOutcome, "own_result">;
}

const RESULT: Readonly<Record<MissionOutcome["own_result"], string>> = {
  won: "It won.",
  lost: "It lost.",
  none: "No winner.",
};

const bases = (number: number) => `${number} ${number === 1 ? "base" : "bases"}`;

/**
 * What the players of both sides read on the game's end screen
 * (`commander_status.players_debrief`), built without a model: the first and
 * the last plan the model stated in the seat, in its own words, and between
 * them how the ground it held moved. `null` when no decision of the model was
 * applied in the match: then Stavka did not command it, and nothing is said.
 */
export const playersDebrief = (input: PlayersDebriefInput): ReadonlyArray<string> | null => {
  // As for the intent shown during the match: a choice the planner refused was not made.
  const made = input.decisions.filter(
    (decision) =>
      decision.actor === "general" &&
      decision.status === "applied" &&
      decision.model !== null &&
      decision.orders.every((order) => order.rejection === null) &&
      playersLine(decision.intent) !== null,
  );
  const first = made[0];
  const last = made.at(-1);
  if (first === undefined || last === undefined) return null;

  const seen = made.flatMap((decision) => {
    const decoded = decodeSeen(decision.input);
    return Exit.isSuccess(decoded) ? [decoded.value] : [];
  });
  const start = seen[0]?.bases_held;
  const most = Math.max(input.basesHeld, ...seen.map((one) => one.bases_held));
  const high = seen.find((one) => one.bases_held === most);
  const ground =
    start === undefined
      ? `It ended with ${bases(input.basesHeld)}.`
      : most > input.basesHeld && high !== undefined
        ? `Its high point came after ${Math.max(1, Math.round(high.mission.elapsed_seconds / 60))} min with ${bases(most)}. It ended with ${input.basesHeld}.`
        : input.basesHeld > start
          ? `It grew from ${bases(start)} to ${input.basesHeld} and was never stronger than at the end.`
          : `It held ${bases(start)} at its first decision and at the end.`;

  const lines = [
    playersLine(`Opening plan: ${first.intent}`),
    playersLine(`${RESULT[input.outcome.own_result]} ${ground}`),
    last === first || playersLine(last.intent) === playersLine(first.intent)
      ? null
      : playersLine(`Last plan: ${last.intent}`),
  ].filter((line) => line !== null);
  return lines.slice(0, MAX_PLAYERS_DEBRIEF_LINES);
};
