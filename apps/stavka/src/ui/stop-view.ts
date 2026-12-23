import type { SessionSummary, StoppedAi } from "@stavka/commander-api";

import { clock, count } from "./format";
import { grantGoesOn, grantStanding, squadControl } from "./session-view";

/**
 * The dialog of "Stop all AI", on the page and in `stavka sessions stop-ai`:
 * what ends, that the game does not, and what is still paid for.
 */
export const STOP_ALL_AI = {
  title: "Stop all AI?",
  description: [
    "Every AI grant ends at once: in every session, for both sides, and for later missions. No model is called again until you grant AI anew, session by session.",
    "The game goes on. The game server keeps running, the players stay, and no mission ends. The rule commander takes over, and a commander seat goes back to the game's own AI commander. To end a match, use End mission or stop the server on the Host page.",
    "A request already on its way to a model is still paid for, but its orders are not given. A debrief a model is writing now is finished.",
  ],
  action: "Stop all AI",
} as const;

/** The same dialog once it has been answered. */
export const STOPPED_NEXT =
  "The game goes on. Grant AI again on a session when a model should command it.";

/** What helps when a session, or the whole call, did not answer. */
export const STOP_FAILED =
  "Try again. If it goes on failing, set the daily spend caps to 0 on the Models page: from then on no tier calls a model.";

/** The sessions whose grant can still have a model decide, now or in a later mission. */
export const grantedSessions = (
  rows: ReadonlyArray<SessionSummary>,
  now: number,
): ReadonlyArray<SessionSummary> =>
  rows.filter(
    ({ grant, mission_ended }) =>
      grant !== null &&
      (mission_ended
        ? grantGoesOn(grant, now)
        : ["live", "ending"].includes(grantStanding(grant, now))),
  );

const spent = (grant: NonNullable<SessionSummary["grant"]>): string =>
  `${count(grant.requests_used)} of ${count(grant.request_budget)} requests used since ${clock(grant.granted_at_ms)}`;

/** Who commands a session once its grant has ended. */
const goesOn = (summary: SessionSummary): string =>
  summary.mission_ended
    ? "Its mission had ended."
    : summary.refusal !== undefined
      ? squadControl(summary).text
      : !summary.connected
        ? "Its game is not connected."
        : summary.hq_mode === true
          ? "The game's own AI commander takes the seat."
          : "The rule commander goes on.";

const sessions = (many: number): string => `${count(many)} ${many === 1 ? "session" : "sessions"}`;

interface StopText {
  readonly title: string;
  readonly lines: ReadonlyArray<string>;
}

/**
 * What "Stop all AI" did, in words. `failed` names each session that may still
 * call a model, with its grant as the list last had it; `done` each that
 * stopped, with what its grant had used. Of the two at least one is there.
 */
export const stoppedView = (
  result: StoppedAi,
): { readonly failed: StopText | null; readonly done: StopText | null } => {
  const { stopped, not_stopped } = result;
  return {
    failed:
      not_stopped.length === 0
        ? null
        : {
            title: `${sessions(not_stopped.length)} did not stop and may still call a model`,
            lines: not_stopped.map(
              ({ session_id, faction, grant, message }) =>
                `${session_id} · ${faction}: ${
                  grant === null ? "no grant in the list of sessions" : spent(grant)
                }. ${message}`,
            ),
          },
    done:
      stopped.length > 0
        ? {
            title: `AI stopped in ${sessions(stopped.length)}`,
            lines: stopped.map(
              ({ summary, grant }) =>
                `${summary.session_id} · ${summary.faction}: ${spent(grant)}. ${goesOn(summary)}`,
            ),
          }
        : not_stopped.length > 0
          ? null
          : { title: "No AI was running", lines: ["No session had a live grant."] },
  };
};
