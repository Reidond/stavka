import { MAX_PLAYERS_DEBRIEF_LINES, type MissionOutcome } from "@stavka/protocol";

import type { Tactical } from "../session/model";
import { playersLine } from "./hq";

/** What the session keeps of the seat's model in one match (`Tactical.seat_story`). */
export type SeatStory = NonNullable<Tactical["seat_story"]>;

/** What the faction's own map shows when something is added to the story. */
export interface SeatGround {
  readonly bases: number;
  readonly elapsedSeconds: number;
}

/** The model's choice was applied with this plan: the story begins with it, or goes on. */
export const storyAfterPlan = (
  story: SeatStory | undefined,
  intent: string,
  ground: SeatGround,
): SeatStory =>
  story === undefined
    ? {
        first: intent,
        last: intent,
        bases_at_first: ground.bases,
        most: { bases: ground.bases, elapsed_seconds: ground.elapsedSeconds },
      }
    : { ...story, last: intent };

/** A tick was applied: more bases than in any tick since the first plan are the new high point. */
export const storyAfterTick = (story: SeatStory, ground: SeatGround): SeatStory =>
  ground.bases > story.most.bases
    ? { ...story, most: { bases: ground.bases, elapsed_seconds: ground.elapsedSeconds } }
    : story;

export interface PlayersDebriefInput {
  /** Absent when no choice of the model was applied in the match. */
  readonly story: SeatStory | undefined;
  /** The bases the faction's own map shows as held when the game ended. */
  readonly basesHeld: number;
  readonly outcome: Pick<MissionOutcome, "own_result">;
}

const RESULT: Readonly<Record<MissionOutcome["own_result"], string>> = {
  won: "It won.",
  lost: "It lost.",
  none: "No winner.",
};

/** A plan in its line; `null` when the players have no line of it. */
const planLine = (label: string, plan: string): string | null =>
  playersLine(plan) === null ? null : playersLine(`${label}: ${plan}`);

const bases = (number: number) => `${number} ${number === 1 ? "base" : "bases"}`;

/**
 * What the players of both sides read on the game's end screen
 * (`commander_status.players_debrief`), built without a model: the first and
 * the last plan the model stated in the seat, in its own words, and between
 * them how the ground its side held moved. A plan that has no line for players
 * (`playersLine`) is left out, and no other plan stands in its place. `null`
 * when no choice of the model was applied in the match: then Stavka did not
 * command it, and nothing is said.
 */
export const playersDebrief = (input: PlayersDebriefInput): ReadonlyArray<string> | null => {
  const { story, basesHeld } = input;
  if (story === undefined) return null;
  const start = story.bases_at_first;
  const ground =
    story.most.bases > basesHeld
      ? `Its high point came after ${Math.max(1, Math.round(story.most.elapsed_seconds / 60))} min with ${bases(story.most.bases)}. It ended with ${basesHeld}.`
      : basesHeld > start
        ? `It grew from ${bases(start)} to ${basesHeld} and was never stronger than at the end.`
        : `It held ${bases(start)} at its first decision and at the end.`;

  const lines = [
    planLine("Opening plan", story.first),
    playersLine(`${RESULT[input.outcome.own_result]} ${ground}`),
    playersLine(story.last) === playersLine(story.first) ? null : planLine("Last plan", story.last),
  ].filter((line) => line !== null);
  return lines.slice(0, MAX_PLAYERS_DEBRIEF_LINES);
};
