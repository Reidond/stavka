import type { ReactNode } from "react";

import { alarmView } from "../alarm-view";
import { usd, utcDay } from "../format";
import { useNow, usePolled } from "../hooks";
import { bridgeView, serverTone } from "../host-view";
import { cn, type Tone } from "../kit/cn";
import { Dot } from "../kit/feedback";
import { staleAfterMs } from "../live-view";
import { RouteLink } from "../router";
import { sessionGroups } from "../session-view";
import { StopAllAi } from "./stop-all-ai";

/** Slower than the pages' own reads: the bar is a glance, not the working view. */
const SESSIONS_MS = 10_000;
const HOST_MS = 15_000;
const SPEND_MS = 60_000;
/** Each check asks the host for its doctor's report. */
const ALARM_MS = 30_000;

const frame: Record<"quiet" | "warn" | "bad", string> = {
  quiet: "border-line",
  warn: "border-warn/45 bg-warn/13",
  bad: "border-bad/45 bg-bad/12",
};

function Chip(props: {
  readonly to: string;
  readonly label: string;
  readonly tone: Tone;
  readonly frame?: keyof typeof frame;
  readonly title: string;
  readonly children: ReactNode;
}) {
  const kind = props.frame ?? "quiet";
  return (
    <RouteLink
      to={props.to}
      className={cn(
        "flex h-6.5 shrink-0 items-center gap-1.5 rounded-sm border px-2 text-xs whitespace-nowrap text-fg-muted no-underline hover:bg-hover",
        frame[kind],
      )}
    >
      <span className="contents" title={props.title}>
        <Dot tone={props.tone} />
        {props.label}
        <span className="font-medium text-fg">{props.children}</span>
      </span>
    </RouteLink>
  );
}

/** What the game server does, for the dashboard and the header's chip. */
export function useHostGlance() {
  const host = usePolled("bar/host", (api) => api.host.status(), HOST_MS);
  const status = host.error === undefined ? host.data : undefined;
  // The server can run for hours after its bridge gave up: no session is live then.
  const bridgeStopped = status?.reachable === true ? bridgeView(status.server).stopped : null;
  return { status, bridgeStopped, refresh: host.refresh };
}

/** What the alarm's last check found; `undefined` while it could not be made. */
export function useAlarm() {
  const alarm = usePolled("bar/alarm", (api) => api.alarm.get(), ALARM_MS);
  return {
    view: alarm.data === undefined || alarm.error !== undefined ? undefined : alarmView(alarm.data),
    refresh: alarm.refresh,
  };
}

/** Share the sessions and the spend between the dashboard and the header. */
export function useOverview(interval = SESSIONS_MS) {
  const now = useNow();
  const today = utcDay(now);
  const sessions = usePolled("bar/sessions", (api) => api.sessions.list(), interval, {
    timeoutMs: 8000,
  });
  const usage = usePolled(
    `bar/usage/${today}`,
    (api) => api.models.usage({ query: { from: today, to: today } }),
    SPEND_MS,
  );

  const groups = sessionGroups(sessions.data?.sessions ?? []);
  const { live } = groups;
  const llm = live.filter((entry) => entry.mode === "llm").length;
  const degraded = live.filter((entry) => entry.mode === "degraded").length;
  const sessionsFailed =
    sessions.data === undefined ||
    sessions.error !== undefined ||
    sessions.updatedAt === undefined ||
    now - sessions.updatedAt > staleAfterMs(interval);

  const rows = usage.error === undefined ? usage.data?.rows : undefined;
  const spend = rows === undefined ? "—" : usd(rows.reduce((sum, row) => sum + row.spend_usd, 0));
  const calls = rows?.reduce((sum, row) => sum + row.calls, 0);
  return {
    now,
    sessions,
    groups,
    llm,
    degraded,
    sessionsFailed,
    spend,
    calls,
    refresh: () => {
      sessions.refresh();
      usage.refresh();
    },
  };
}

function HostChip() {
  const { status, bridgeStopped } = useHostGlance();
  return (
    <Chip
      to="/host"
      label="Host"
      tone={
        status === undefined
          ? "neutral"
          : status.reachable && bridgeStopped === null
            ? serverTone[status.server.state]
            : "red"
      }
      frame={
        status !== undefined && (!status.reachable || bridgeStopped !== null) ? "bad" : "quiet"
      }
      title="The game server on the host, as the host agent last reported it"
    >
      {status === undefined
        ? "—"
        : status.reachable
          ? `${status.server.state}${bridgeStopped === null ? "" : `, ${bridgeStopped.text}`}`
          : "unreachable"}
    </Chip>
  );
}

/**
 * Only while something is wrong: the Sessions page says what. Its region is
 * there without it, or a screen reader would not say that it came; empty, it
 * takes back the gap between the chips.
 */
function AlarmChip() {
  const { view } = useAlarm();
  return (
    <span role="status" className="shrink-0 empty:-mr-2">
      {view === undefined || view.troubles.length === 0 ? null : (
        <Chip to="/" label="Alarm" tone="red" frame="bad" title={view.title}>
          {view.troubles.length}
        </Chip>
      )}
    </span>
  );
}

/**
 * A failed read shows a dash, never a stale number as if fresh. The Host page
 * reads the server itself and more often: beside it the host's chip could only
 * be older, so it is left out there and reads anew on the next page.
 */
export function StatusChips({ host }: { readonly host: boolean }) {
  const {
    now,
    sessions,
    groups: { live },
    llm,
    degraded,
    sessionsFailed,
    spend,
  } = useOverview();

  return (
    <>
      <StopAllAi sessions={sessions} now={now} />
      <AlarmChip />
      <Chip
        to="/"
        label="Sessions"
        tone={sessionsFailed ? "neutral" : degraded > 0 ? "orange" : llm > 0 ? "accent" : "neutral"}
        frame={degraded > 0 && !sessionsFailed ? "warn" : "quiet"}
        title="Connected sessions whose mission has not ended, and how many the AI commands"
      >
        {sessionsFailed
          ? "—"
          : `${live.length} live · ${llm} AI${degraded > 0 ? ` · ${degraded} degraded` : ""}`}
      </Chip>
      {host ? <HostChip /> : null}
      <Chip
        to="/models"
        label="Spend today"
        tone="neutral"
        title="Model spend across all tiers today (UTC)"
      >
        {spend}
      </Chip>
    </>
  );
}
