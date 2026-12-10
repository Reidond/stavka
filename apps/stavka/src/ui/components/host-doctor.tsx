import { Badge } from "@cloudflare/kumo/components/badge";
import { Button } from "@cloudflare/kumo/components/button";
import { Table } from "@cloudflare/kumo/components/table";
import type { DoctorFinding } from "@stavka/host-api";

import { ago, bytes } from "../format";
import { usePolled } from "../hooks";
import { FailureBanner, Panel } from "./page-state";

const findingTone: Record<DoctorFinding["status"], "green" | "orange" | "red"> = {
  ok: "green",
  warning: "orange",
  failed: "red",
};

/** The agent's doctor report: versions, disk, containers, held locks and one finding per problem. */
export function DoctorPanel(props: { readonly now: number }) {
  const doctor = usePolled("host/doctor", (api) => api.host.doctor(), 60_000);
  const report = doctor.data;
  return (
    <Panel
      title="Doctor"
      className="shrink-0"
      aside={
        <>
          {report === undefined ? null : (
            <Badge variant={report.ok ? "green" : "red"}>
              {report.ok ? "host ready" : "host not ready"}
            </Badge>
          )}
          <span>Checked {ago(report?.checked_at_ms, props.now)}</span>
          <Button size="sm" variant="ghost" onClick={doctor.refresh}>
            Run again
          </Button>
        </>
      }
    >
      {doctor.error === undefined ? null : (
        <div className="p-4">
          <FailureBanner title="The doctor report could not be read" error={doctor.error} />
        </div>
      )}
      {report === undefined ? null : (
        <div className="flex flex-col gap-4 p-4">
          <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-3 text-sm md:grid-cols-4">
            <div>
              <dt className="text-xs text-kumo-subtle">Host agent</dt>
              <dd className="m-0">{report.agent_version}</dd>
            </div>
            <div>
              <dt className="text-xs text-kumo-subtle">Podman</dt>
              <dd className="m-0">{report.podman_version ?? "Unknown"}</dd>
            </div>
            <div>
              <dt className="text-xs text-kumo-subtle">Game version</dt>
              <dd className="m-0">{report.game_version ?? "Unknown"}</dd>
            </div>
            <div>
              <dt className="text-xs text-kumo-subtle">Disk</dt>
              <dd className="m-0">
                {report.disk === null
                  ? "Unknown"
                  : `${bytes(report.disk.free_bytes)} free of ${bytes(report.disk.total_bytes)}`}
              </dd>
            </div>
          </dl>
          <div>
            <h3 className="m-0 mb-2 text-xs font-semibold text-kumo-subtle">Findings</h3>
            {report.findings.length === 0 ? (
              <p className="m-0 text-sm text-kumo-subtle">Nothing to report.</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm">
                {report.findings.map((finding) => (
                  <li key={finding.name} className="flex flex-wrap items-baseline gap-2">
                    <Badge variant={findingTone[finding.status]}>{finding.status}</Badge>
                    <span className="font-medium">{finding.name}</span>
                    <span className="text-kumo-subtle">{finding.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="min-w-0">
            <h3 className="m-0 mb-2 text-xs font-semibold text-kumo-subtle">Containers</h3>
            {report.containers.length === 0 ? (
              <p className="m-0 text-sm text-kumo-subtle">No Stavka containers on the host.</p>
            ) : (
              <div className="min-w-0 overflow-x-auto">
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.Head>Name</Table.Head>
                      <Table.Head>Image</Table.Head>
                      <Table.Head>State</Table.Head>
                      <Table.Head>Created</Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {report.containers.map((container) => (
                      <Table.Row key={container.name}>
                        <Table.Cell>{container.name}</Table.Cell>
                        <Table.Cell className="break-all">{container.image}</Table.Cell>
                        <Table.Cell>
                          <span className="flex items-center gap-2">
                            {container.state}
                            {container.stale ? <Badge variant="orange">stale</Badge> : null}
                          </span>
                        </Table.Cell>
                        <Table.Cell>{ago(container.created_at_ms, props.now)}</Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </div>
            )}
          </div>
          <div>
            <h3 className="m-0 mb-2 text-xs font-semibold text-kumo-subtle">Held locks</h3>
            <ul className="m-0 flex list-none flex-wrap gap-x-6 gap-y-1 p-0 text-sm">
              {report.locks.length === 0 ? <li className="text-kumo-subtle">None held.</li> : null}
              {report.locks.map((lock) => (
                <li key={lock.name}>
                  <span className="font-medium">{lock.name}</span>{" "}
                  <span className="text-kumo-subtle">
                    held{lock.holder === null ? "" : ` by ${lock.holder}`}
                    {lock.held_since_ms === null
                      ? ""
                      : `, since ${ago(lock.held_since_ms, props.now)}`}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Panel>
  );
}
