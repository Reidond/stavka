import type { MissionOutcome } from "@stavka/protocol";

import type { Meta } from "../session/model";

/** What a seat's side won and lost in the war it is in (`Meta.war`). */
export type War = NonNullable<Meta["war"]>;

/** The side that first wins this many matches has won the war. */
export const WAR_WINS = 5;

export const NO_WAR: War = { won: 0, lost: 0 };

/**
 * The war once a match is over and the next begins. `result` is the game's own
 * for the seat's side, or `null` for a match that does not count: one the model
 * decided nothing in, or one whose result never came. A match the game named no
 * winner of counts for nobody. The match after a war was won starts a new one.
 */
export const warAfterMatch = (war: War, result: MissionOutcome["own_result"] | null): War => {
  const next =
    result === "won"
      ? { ...war, won: war.won + 1 }
      : result === "lost"
        ? { ...war, lost: war.lost + 1 }
        : war;
  return Math.max(next.won, next.lost) >= WAR_WINS ? NO_WAR : next;
};

/** What the war came to with that match, for the session's log; `null` when it did not count. */
export const warNote = (war: War, result: MissionOutcome["own_result"] | null): string | null => {
  if (result !== "won" && result !== "lost") return null;
  const won = war.won + (result === "won" ? 1 : 0);
  const lost = war.lost + (result === "lost" ? 1 : 0);
  const over = Math.max(won, lost) >= WAR_WINS;
  return `war: the last match counts as ${result} for this side, ${won} won and ${lost} lost${
    over ? "; that war is over and this match starts a new one" : ""
  }`;
};
