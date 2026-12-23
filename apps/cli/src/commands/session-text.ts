import { ago, dateTime } from "@stavka/app/view/format";
import {
  disconnectedNotice,
  grantGoesOn,
  grantNotice,
  grantReachText,
  grantStanding,
  groupCountText,
  modeIsNow,
  modeWord,
  nativeHqOf,
  outcomeText,
  pauseNotices,
  refusalNotice,
  REFUSED,
  timeLeft,
} from "@stavka/app/view/session";
import type { SessionSummary } from "@stavka/commander-api";

import { blocks, table } from "../text";

/** The mode's word; of a session that is not live, or was refused, the last one, as on the Sessions page: nobody commands it now. */
const modeText = (summary: SessionSummary): string =>
  `${modeIsNow(summary) ? "" : "last mode "}${modeWord[summary.mode].toUpperCase()}`;

export const linkText = (summary: SessionSummary): string =>
  summary.refusal !== undefined
    ? REFUSED
    : summary.mission_ended
      ? "Mission ended"
      : summary.connected
        ? "Connected"
        : "Disconnected";

export const tickText = (summary: SessionSummary, now: number): string =>
  `${ago(summary.last_tick_at_ms, now)}${
    summary.last_tick_id === null ? "" : ` (tick ${summary.last_tick_id})`
  }`;

/**
 * The AI grant as the pages show it: requests used of the budget, where it
 * stands, and the time it has left. The pages warn by colour of a grant about
 * to end; here a word does, unless the mission has ended and nothing runs on it.
 */
export const grantText = (summary: SessionSummary, now: number): string => {
  const grant = summary.grant;
  if (grant === null) return "Not granted";
  const used = `${grant.requests_used} / ${grant.request_budget} requests`;
  const standing = grantStanding(grant, now);
  if (grant.ended !== undefined) return `${used}, does not cover this mission`;
  if (standing === "expired") return `${used}, expired`;
  const later = grantGoesOn(grant, now);
  const word =
    standing === "spent"
      ? ", spent"
      : standing === "ending" && (later || !summary.mission_ended)
        ? ", about to end"
        : "";
  return `${used}${word}, ${timeLeft(grant.expires_at_ms - now)} left, until ${dateTime(grant.expires_at_ms)}${later ? ", later missions too" : ""}`;
};

/** Which missions the grant covers, as under the grant on the pages. */
export const grantCovers = (summary: SessionSummary, now: number): string | null =>
  summary.grant === null ? null : grantReachText(summary.grant, now);

/**
 * Why no model, or not every model, plays the session, and that its game was
 * refused or its server stopped reporting: a title and a text per notice, as in
 * the war room.
 */
export const noticeLines = (summary: SessionSummary, now: number): ReadonlyArray<string> =>
  [
    refusalNotice(summary),
    disconnectedNotice(summary, now),
    grantNotice(summary, now),
    ...pauseNotices(summary, now),
  ]
    .filter((notice) => notice !== null)
    .map(
      (notice) =>
        `${notice.title}. ${notice.text}${
          notice.until_ms === null ? "" : ` Retry at ${dateTime(notice.until_ms)}.`
        }`,
    );

/** The rows of the Sessions page, and under them why a game among them was refused. */
export const sessionsTable = (rows: ReadonlyArray<SessionSummary>, now: number): string =>
  blocks(
    rowsTable(rows, now),
    ...rows.flatMap((summary) => {
      const notice = refusalNotice(summary);
      return notice === null
        ? []
        : [`${summary.session_id} / ${summary.faction}: ${notice.title}. ${notice.text}`];
    }),
  );

const rowsTable = (rows: ReadonlyArray<SessionSummary>, now: number): string =>
  table(
    [
      "Session",
      "Faction",
      "Mission",
      "Control",
      "Link",
      "Last tick",
      "Groups",
      "AI grant",
      "Result",
    ],
    rows.map((summary) => [
      summary.session_id,
      summary.faction,
      `${summary.mission_id} (${summary.map_name}, epoch ${summary.mission_epoch}, ${summary.doctrine})`,
      [
        modeText(summary),
        ...(nativeHqOf(summary) === null ? [] : [nativeHqOf(summary)!.word]),
        ...pauseNotices(summary, now).map((notice) => notice.title),
      ].join("; "),
      linkText(summary),
      tickText(summary, now),
      groupCountText(summary),
      grantText(summary, now),
      outcomeText(summary) ?? "",
    ]),
  );

/** One line that says where a session stands after a control changed it; `word` is who commands. */
export const summaryLine = (
  summary: SessionSummary,
  now: number,
  word: string = modeText(summary),
): string =>
  `${summary.session_id} / ${summary.faction}: ${word}, ${linkText(
    summary,
  ).toLowerCase()}, epoch ${summary.mission_epoch}, AI grant: ${grantText(summary, now)}`;
