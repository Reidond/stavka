import { Empty } from "@cloudflare/kumo/components/empty";
import { Table } from "@cloudflare/kumo/components/table";

import { FailureBanner, LoadingPane, Pane, Panel } from "../components/page-state";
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
import { RouteLink, sessionPath } from "../router";

/** Connected sessions with their mode and tick age; grant or revoke AI, switch mode. */
export function SessionsPage() {
  const sessions = usePolled("sessions", (api) => api.sessions.list(), 5000);
  const now = useNow();
  if (sessions.loading) return <LoadingPane />;
  const rows = sessions.data?.sessions ?? [];
  return (
    <Pane className="flex flex-col gap-4">
      {sessions.error === undefined ? null : (
        <FailureBanner title="Sessions could not be read" error={sessions.error} />
      )}
      <Panel title="Sessions" aside={<span>Updated {ago(sessions.updatedAt, now)}</span>}>
        {rows.length === 0 ? (
          <Empty
            title="No sessions"
            description="A session appears here when a game server with the Stavka addon connects. AI stays off until you grant it."
          />
        ) : (
          <div className="min-w-0 overflow-x-auto">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Session</Table.Head>
                  <Table.Head>Faction</Table.Head>
                  <Table.Head>Mission</Table.Head>
                  <Table.Head>Mode</Table.Head>
                  <Table.Head>State</Table.Head>
                  <Table.Head>Last tick</Table.Head>
                  <Table.Head>Groups</Table.Head>
                  <Table.Head>AI grant</Table.Head>
                  <Table.Head className="text-right">Actions</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((summary) => (
                  <Table.Row key={`${summary.session_id}/${summary.faction}`}>
                    <Table.Cell>
                      <RouteLink
                        to={sessionPath(summary.session_id, summary.faction)}
                        className="font-medium text-kumo-link underline-offset-2 hover:underline"
                      >
                        {summary.session_id}
                      </RouteLink>
                    </Table.Cell>
                    <Table.Cell>{summary.faction}</Table.Cell>
                    <Table.Cell>
                      {summary.mission_id}
                      <span className="block text-xs text-kumo-subtle">
                        {summary.map_name}, epoch {summary.mission_epoch}, {summary.doctrine}
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <ModeBadge mode={summary.mode} />
                      <PauseNotices summary={summary} now={now} compact />
                    </Table.Cell>
                    <Table.Cell>
                      <ConnectionBadge summary={summary} />
                    </Table.Cell>
                    <Table.Cell>
                      <TickAge summary={summary} now={now} />
                    </Table.Cell>
                    <Table.Cell>{summary.group_count}</Table.Cell>
                    <Table.Cell>
                      <GrantSummary summary={summary} now={now} />
                    </Table.Cell>
                    <Table.Cell>
                      <SessionControls summary={summary} onChanged={sessions.refresh} />
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </div>
        )}
      </Panel>
    </Pane>
  );
}
