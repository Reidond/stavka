import { ago, dateTime } from "@stavka/app/view/format";
import { groupCountText, nativeHqOf, outcomeText, pauseNotices } from "@stavka/app/view/session";
import type { SessionSummary } from "@stavka/commander-api";

import { table } from "../text";

/** Who holds control, in the words of the war room's strip. */
export const controlText = {
  llm: { word: "LLM", text: "The model general commands." },
  rule: { word: "RULES", text: "The rule commander commands." },
  degraded: {
    word: "DEGRADED",
    text: "The rule commander commands while the general's tier is unavailable.",
  },
} as const satisfies Record<
  SessionSummary["mode"],
  { readonly word: string; readonly text: string }
>;

export const linkText = (summary: SessionSummary): string =>
  summary.mission_ended ? "Mission ended" : summary.connected ? "Connected" : "Disconnected";

export const tickText = (summary: SessionSummary, now: number): string =>
  `${ago(summary.last_tick_at_ms, now)}${
    summary.last_tick_id === null ? "" : ` (tick ${summary.last_tick_id})`
  }`;

/** The AI grant as the pages show it: requests used of the budget, and its expiry. */
export const grantText = (summary: SessionSummary, now: number): string => {
  const grant = summary.grant;
  if (grant === null) return "Not granted";
  const used = `${grant.requests_used} / ${grant.request_budget} requests`;
  return grant.expires_at_ms <= now
    ? `${used}, expired`
    : `${used}, until ${dateTime(grant.expires_at_ms)}`;
};

/** Why the session is degraded or its sergeants suspended: a title and a text per notice. */
export const noticeLines = (summary: SessionSummary, now: number): ReadonlyArray<string> =>
  pauseNotices(summary, now).map(
    (notice) => `${notice.title}. ${notice.text} Retry at ${dateTime(notice.until_ms)}.`,
  );

/** The table of the Sessions page. */
export const sessionsTable = (rows: ReadonlyArray<SessionSummary>, now: number): string =>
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
        controlText[summary.mode].word,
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
  word: string = controlText[summary.mode].word,
): string =>
  `${summary.session_id} / ${summary.faction}: ${word}, ${linkText(
    summary,
  ).toLowerCase()}, epoch ${summary.mission_epoch}, AI grant: ${grantText(summary, now)}`;
