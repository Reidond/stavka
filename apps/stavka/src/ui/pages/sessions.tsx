import type { SessionSummary } from "@stavka/commander-api";

import {
  ConnectionBadge,
  GrantSummary,
  ModeBadge,
  PauseNotices,
  SessionControls,
  TickAge,
} from "../components/session-controls";
import { ago } from "../format";
import { useNow, usePolled } from "../hooks";
import { Empty, FailureBanner, LoadingPane } from "../kit/feedback";
import { PageHeader, Pane, Panel, Table } from "../kit/layout";
import { RouteLink, sessionPath } from "../router";

function SessionsTable(props: {
  readonly rows: ReadonlyArray<SessionSummary>;
  readonly now: number;
  readonly onChanged: () => void;
}) {
  const { now } = props;
  return (
    <div className="min-w-0 overflow-x-auto">
      <Table>
        <thead>
          <tr>
            <th>Session</th>
            <th>Mission</th>
            <th>Control</th>
            <th>Link</th>
            <th>Last tick</th>
            <th>Groups</th>
            <th>AI grant</th>
            <th className="cell-end">Actions</th>
          </tr>
        </thead>
        <tbody>
          {props.rows.map((summary) => (
            <tr key={`${summary.session_id}/${summary.faction}`}>
              <td>
                <RouteLink
                  to={sessionPath(summary.session_id, summary.faction)}
                  className="font-mono font-medium text-fg underline decoration-line-strong underline-offset-3 hover:decoration-accent"
                >
                  {summary.session_id}
                </RouteLink>
                <span className="block text-xs text-fg-subtle">{summary.faction}</span>
              </td>
              <td>
                {summary.mission_id}
                <span className="block text-xs text-fg-subtle">
                  {summary.map_name}, epoch {summary.mission_epoch}, {summary.doctrine}
                </span>
              </td>
              <td>
                <ModeBadge mode={summary.mode} />
                <PauseNotices summary={summary} now={now} compact />
              </td>
              <td>
                <ConnectionBadge summary={summary} />
              </td>
              <td className="whitespace-nowrap">
                <TickAge summary={summary} now={now} />
              </td>
              <td className="font-mono">{summary.group_count}</td>
              <td>
                <GrantSummary summary={summary} now={now} />
              </td>
              <td className="cell-end">
                <SessionControls summary={summary} onChanged={props.onChanged} />
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

/**
 * Sessions with their mode and tick age; grant or revoke AI, switch mode.
 * Sessions whose mission is still running come first; ended ones sit below.
 */
export function SessionsPage() {
  const sessions = usePolled("sessions", (api) => api.sessions.list(), 5000);
  const now = useNow();
  const header = (
    <PageHeader
      title="Sessions"
      aside={sessions.loading ? undefined : <span>Updated {ago(sessions.updatedAt, now)}</span>}
    />
  );
  if (sessions.loading) {
    return (
      <>
        {header}
        <LoadingPane />
      </>
    );
  }
  const rows = sessions.data?.sessions ?? [];
  const running = rows.filter((summary) => !summary.mission_ended);
  const ended = rows.filter((summary) => summary.mission_ended);
  return (
    <>
      {header}
      <Pane className="flex flex-col gap-2.5">
        {sessions.error === undefined ? null : (
          <FailureBanner title="Sessions could not be read" error={sessions.error} />
        )}
        <Panel
          title="Sessions"
          className="shrink-0"
          aside={rows.length === 0 ? undefined : <span>{running.length} running</span>}
        >
          {running.length === 0 ? (
            <Empty
              title={rows.length === 0 ? "No sessions" : "No running sessions"}
              description="A session appears here when a game server with the Stavka addon connects. AI stays off until you grant it."
            />
          ) : (
            <SessionsTable rows={running} now={now} onChanged={sessions.refresh} />
          )}
        </Panel>
        {ended.length === 0 ? null : (
          <Panel
            title="Mission ended"
            className="shrink-0"
            aside={<span>{ended.length} ended</span>}
          >
            <SessionsTable rows={ended} now={now} onChanged={sessions.refresh} />
          </Panel>
        )}
      </Pane>
    </>
  );
}
