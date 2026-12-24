import {
  ArrowClockwiseIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  BroadcastIcon,
  CaretDownIcon,
  CoinsIcon,
  HardDrivesIcon,
  MapTrifoldIcon,
} from "@phosphor-icons/react";
import type { SessionSummary } from "@stavka/commander-api";
import { type ReactNode, useId, useState } from "react";

import {
  ConnectionBadge,
  GrantSummary,
  ModeBadge,
  NativeHqBadge,
  OutcomeBadge,
  PauseNotices,
  SessionControls,
  TickAge,
} from "../components/session-controls";
import { useAlarm, useHostGlance, useOverview } from "../components/status-chips";
import { StopAllAi } from "../components/stop-all-ai";
import { ago, count } from "../format";
import { serverTone } from "../host-view";
import { Button } from "../kit/button";
import { cn } from "../kit/cn";
import { Banner, Dot, Empty, FailureBanner, LoadingPane } from "../kit/feedback";
import { TextField } from "../kit/form";
import { Pane } from "../kit/layout";
import { RouteLink, sessionPath } from "../router";
import {
  filterSessions,
  grantGoesOn,
  groupCountText,
  modeIsNow,
  noLiveSessions,
  noMatchingSessions,
  SERVER_FAILED,
} from "../session-view";

type Overview = ReturnType<typeof useOverview>;

function Metric(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly value: ReactNode;
  readonly detail: ReactNode;
  readonly to?: string;
}) {
  const content = (
    <>
      <span className="flex items-center gap-2 text-sm text-fg-muted">
        {props.icon}
        {props.label}
        {props.to === undefined ? null : <ArrowUpRightIcon className="sm:ml-auto" aria-hidden />}
      </span>
      <strong className="row-span-2 flex items-center gap-2 text-lg font-semibold wrap-anywhere sm:text-2xl">
        {props.value}
      </strong>
      <span className="text-xs wrap-anywhere text-fg-subtle">{props.detail}</span>
    </>
  );
  const style =
    "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 bg-panel px-4 py-3 sm:flex sm:flex-col sm:items-stretch sm:gap-1.5 sm:px-5 sm:py-4";
  return props.to === undefined ? (
    <div className={style}>{content}</div>
  ) : (
    <RouteLink to={props.to} className={cn(style, "text-fg no-underline hover:bg-raised")}>
      {content}
    </RouteLink>
  );
}

function OverviewStrip(props: {
  readonly overview: Overview;
  readonly host: ReturnType<typeof useHostGlance>;
}) {
  const { groups, llm, degraded, sessionsFailed, spend, calls } = props.overview;
  const { status, bridgeStopped } = props.host;
  const server = status?.reachable ? status.server : undefined;
  const players = server?.player_count;
  return (
    <section
      aria-label="Overview"
      className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3"
    >
      <Metric
        icon={<BroadcastIcon aria-hidden size={17} />}
        label="Live sessions"
        value={sessionsFailed ? "—" : groups.live.length}
        detail={
          sessionsFailed ? (
            "—"
          ) : (
            <>
              {llm} AI · {groups.live.length - llm - degraded} rules
              {degraded > 0 ? <span className="text-warn"> · {degraded} degraded</span> : null}
            </>
          )
        }
      />
      <Metric
        icon={<HardDrivesIcon aria-hidden size={17} />}
        label="Game server"
        to="/host"
        value={
          status === undefined ? (
            "—"
          ) : (
            <>
              <Dot
                tone={
                  server === undefined || bridgeStopped !== null ? "red" : serverTone[server.state]
                }
              />
              <span className="capitalize">{server?.state ?? "unreachable"}</span>
            </>
          )
        }
        detail={
          server === undefined ? (
            status === undefined ? (
              "—"
            ) : (
              "Check host connection"
            )
          ) : bridgeStopped !== null ? (
            // A restart would take the match from the side whose bridge works.
            <span className="text-bad">
              The {bridgeStopped.text}:{" "}
              {bridgeStopped.all ? "restart the server on Host" : "Host says why"}
            </span>
          ) : (
            <>
              {players == null
                ? "Players unknown"
                : `${players} ${players === 1 ? "player" : "players"}`}
              {server.game_version === null ? null : ` · v${server.game_version}`}
            </>
          )
        }
      />
      <Metric
        icon={<CoinsIcon aria-hidden size={17} />}
        label="Spend today"
        to="/models"
        value={spend}
        detail={
          calls === undefined
            ? "—"
            : `${count(calls)} model ${calls === 1 ? "call" : "calls"} · UTC`
        }
      />
    </section>
  );
}

function AlarmLine({ view }: Pick<ReturnType<typeof useAlarm>, "view">) {
  if (view === undefined) return null;
  return view.troubles.length === 0 ? (
    <p className="m-0 text-xs text-fg-subtle">
      {view.title}. {view.note}
    </p>
  ) : (
    <Banner
      tone="error"
      title={view.title}
      description={view.troubles.map((trouble) => (
        <span key={trouble} className="block">
          {trouble}
        </span>
      ))}
      ticking={view.so_far}
    />
  );
}

interface ListProps {
  readonly now: number;
  readonly onChanged: () => void;
  /** The session whose grant dialog is open, and whether it stands with the live ones meanwhile. */
  readonly asking: { readonly key: string; readonly live: boolean } | null;
  readonly onAsking: (key: string, open: boolean) => void;
}

interface SessionProps extends ListProps {
  readonly summary: SessionSummary;
}

const keyOf = (row: SessionSummary) => sessionPath(row.session_id, row.faction);

/** The lines are decorative, independent of the session's map and positions. */
function Contours() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 420 120"
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-y-0 right-0 h-full w-2/3 text-accent/15"
    >
      {Array.from({ length: 21 }, (_, i) => (
        <path
          key={i}
          d="M0 150 C88 120 50 45 155 76 S255 4 305 32 S385 58 448 -12"
          transform={`translate(${i * 7 - 34} ${i * 6 - 65})`}
          fill="none"
          stroke="currentColor"
          strokeWidth="0.85"
        />
      ))}
    </svg>
  );
}

function Facts({ summary, now, onChanged, asking, onAsking }: SessionProps) {
  const key = keyOf(summary);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-line p-4 sm:px-5">
      <dl className="m-0 flex min-w-0 flex-1 basis-104 flex-wrap items-start justify-between gap-x-6 gap-y-3 text-sm lg:max-w-xl">
        <div>
          <dt className="mb-1 text-xs text-fg-subtle">
            {!modeIsNow(summary) ? "Last mode" : summary.hq_mode === true ? "Mode" : "In control"}
          </dt>
          <dd className="m-0 flex flex-wrap gap-1.5">
            <ModeBadge mode={summary.mode} />
            <NativeHqBadge summary={summary} />
          </dd>
        </div>
        <div>
          <dt className="mb-1 text-xs text-fg-subtle">Groups</dt>
          <dd className="m-0 font-medium">{groupCountText(summary)}</dd>
        </div>
        <div>
          <dt className="mb-1 text-xs text-fg-subtle">Last tick</dt>
          <dd className="m-0">
            <TickAge summary={summary} now={now} />
          </dd>
        </div>
        <div>
          <dt className="mb-1 text-xs text-fg-subtle">AI grant</dt>
          <dd className="m-0">
            <GrantSummary summary={summary} now={now} />
          </dd>
        </div>
      </dl>
      {summary.mission_ended && !grantGoesOn(summary.grant, now) && asking?.key !== key ? null : (
        <div className="ml-auto">
          <SessionControls
            summary={summary}
            now={now}
            onChanged={onChanged}
            onAsking={(open) => onAsking(key, open)}
          />
        </div>
      )}
    </div>
  );
}

function Mission({ summary }: { readonly summary: SessionSummary }) {
  return (
    <span className="text-xs wrap-anywhere text-fg-muted">
      {summary.mission_id} · Epoch {summary.mission_epoch} · {summary.doctrine}
    </span>
  );
}

function LiveSession(props: SessionProps) {
  const { summary, now } = props;
  const id = useId();
  return (
    <section
      // Two sides of one match have the same controls: each is read out with its side's name,
      // and the keyboard stays with its side (`useKeptFocus`).
      aria-labelledby={`${id}-side ${id}-session`}
      className="overflow-hidden rounded-lg border border-line bg-panel"
    >
      <div className="relative isolate flex flex-wrap items-center justify-between gap-4 overflow-hidden bg-accent/5 p-4 sm:p-5">
        <Contours />
        <div className="pointer-events-none absolute inset-0 bg-linear-to-r from-panel from-35% via-panel/65 via-55% to-transparent" />
        <div className="relative flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <MapTrifoldIcon size={21} aria-hidden className="text-accent" />
            <h3 id={`${id}-side`} className="m-0 text-xl font-semibold wrap-anywhere">
              {summary.map_name} · {summary.faction}
            </h3>
            <ConnectionBadge summary={summary} />
            <OutcomeBadge summary={summary} />
          </div>
          <span id={`${id}-session`} className="font-mono text-sm wrap-anywhere">
            {summary.session_id}
          </span>
          <Mission summary={summary} />
        </div>
        <RouteLink
          to={sessionPath(summary.session_id, summary.faction)}
          className="relative inline-flex items-center gap-2 rounded-md bg-accent px-3.5 py-2 text-sm font-semibold text-accent-ink no-underline hover:bg-accent/90"
        >
          Open war room <ArrowRightIcon weight="bold" aria-hidden size={16} />
        </RouteLink>
      </div>
      {summary.refusal === undefined &&
      summary.degraded == null &&
      summary.sergeants_suspended == null ? null : (
        <div className="px-4 pt-3">
          <PauseNotices summary={summary} now={now} />
        </div>
      )}
      <Facts {...props} />
    </section>
  );
}

function HistoryRow(props: SessionProps) {
  const { summary, now } = props;
  const [open, setOpen] = useState(false);
  return (
    <li className="border-b border-line last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
        <RouteLink
          to={sessionPath(summary.session_id, summary.faction)}
          className="flex min-w-0 basis-full flex-col gap-1 text-fg no-underline hover:text-accent sm:flex-1"
        >
          <span className="flex items-center gap-1.5 text-base font-medium wrap-anywhere">
            {summary.session_id}{" "}
            <ArrowUpRightIcon className="shrink-0 text-fg-subtle" aria-hidden />
          </span>
          <span className="text-xs wrap-anywhere text-fg-subtle">
            {summary.map_name} · {summary.faction}
          </span>
        </RouteLink>
        <ConnectionBadge summary={summary} />
        <OutcomeBadge summary={summary} />
        <div className="text-xs text-fg-muted sm:w-32">
          Last tick {ago(summary.last_tick_at_ms, now)}
        </div>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Details of ${summary.session_id}, ${summary.faction}`}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          Details <CaretDownIcon aria-hidden className={open ? "rotate-180" : undefined} />
        </Button>
      </div>
      {open ? (
        <div className="bg-sunken">
          <div className="flex flex-col gap-2 border-t border-line px-5 py-3">
            <Mission summary={summary} />
            <PauseNotices summary={summary} now={now} />
          </div>
          <Facts {...props} />
        </div>
      ) : null}
    </li>
  );
}

function History(props: ListProps & { readonly rows: ReadonlyArray<SessionSummary> }) {
  const { rows, ...list } = props;
  const [query, setQuery] = useState("");
  const matches = filterSessions(rows, query);
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <h2 className="m-0 text-lg font-semibold">
          Session history <span className="ml-1 text-sm text-fg-subtle">{matches.length}</span>
        </h2>
        <TextField
          label="Find a session"
          type="search"
          placeholder="Session, mission, map or faction"
          value={query}
          onChange={setQuery}
          className="w-full sm:w-64"
        />
      </div>
      <ul className="m-0 list-none overflow-hidden rounded-lg border border-line bg-panel p-0">
        {matches.length === 0 ? (
          <li>
            <Empty title={noMatchingSessions} description="Try another name or clear the search." />
          </li>
        ) : (
          matches.map((summary) => <HistoryRow key={keyOf(summary)} summary={summary} {...list} />)
        )}
      </ul>
    </section>
  );
}

export function SessionsPage() {
  const overview = useOverview(5000);
  const host = useHostGlance();
  const alarm = useAlarm();
  const { sessions, groups, now, sessionsFailed } = overview;
  // A match that ends, or a game that goes or comes back, moves its session to the other list.
  // One whose grant dialog is open stays until that is closed: the dialog would go with it.
  const [asking, setAsking] = useState<ListProps["asking"]>(null);
  const isLive = (row: SessionSummary) =>
    asking?.key === keyOf(row) ? asking.live : groups.live.includes(row);
  const shown = {
    live: (sessions.data?.sessions ?? []).filter(isLive),
    history: [...groups.disconnected, ...groups.ended, ...groups.live].filter(
      (row) => !isLive(row),
    ),
  };
  const list: ListProps = {
    now,
    onChanged: sessions.refresh,
    asking,
    onAsking: (key, open) =>
      setAsking(open ? { key, live: shown.live.some((row) => keyOf(row) === key) } : null),
  };
  const serverFailed = host.status?.reachable === true && host.status.server.state === "failed";
  return (
    <Pane>
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-1.5 py-3 sm:px-5 sm:py-6">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="m-0 text-2xl font-semibold">Sessions</h1>
          <div className="flex items-center gap-3 text-xs text-fg-subtle">
            {sessions.updatedAt === undefined ? null : (
              <span>Updated {ago(sessions.updatedAt, now)}</span>
            )}
            <StopAllAi sessions={sessions} now={now} />
            <Button
              onClick={() => {
                overview.refresh();
                host.refresh();
                alarm.refresh();
              }}
            >
              <ArrowClockwiseIcon aria-hidden size={15} /> Refresh
            </Button>
          </div>
        </header>
        <OverviewStrip overview={overview} host={host} />
        <AlarmLine view={alarm.view} />
        {sessions.error === undefined ? null : (
          <FailureBanner
            title={
              sessions.data === undefined
                ? "Sessions could not be read"
                : "Session data is out of date"
            }
            error={sessions.error}
          />
        )}
        {sessions.loading ? (
          <LoadingPane />
        ) : sessions.data === undefined ? null : (
          <>
            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-semibold">
                {sessionsFailed ? "Last known live sessions" : "Live now"}
              </h2>
              {shown.live.length === 0 ? (
                <div className="rounded-lg border border-line bg-panel">
                  {serverFailed ? (
                    <Empty title={SERVER_FAILED.title} description={SERVER_FAILED.description}>
                      <RouteLink className="text-accent hover:underline" to="/host">
                        {SERVER_FAILED.link}
                      </RouteLink>
                    </Empty>
                  ) : (
                    <Empty title="No live sessions" description={noLiveSessions}>
                      <RouteLink className="text-accent hover:underline" to="/host">
                        View game server
                      </RouteLink>
                    </Empty>
                  )}
                </div>
              ) : (
                shown.live.map((summary) => (
                  <LiveSession key={keyOf(summary)} summary={summary} {...list} />
                ))
              )}
            </section>
            {shown.history.length === 0 ? null : <History rows={shown.history} {...list} />}
          </>
        )}
      </div>
    </Pane>
  );
}
