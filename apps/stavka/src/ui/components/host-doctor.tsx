import type { DoctorFinding } from "@stavka/host-api";

import { ago, bytes } from "../format";
import { usePolled } from "../hooks";
import { Button } from "../kit/button";
import { Badge, FailureBanner } from "../kit/feedback";
import { Fact, Panel, SectionLabel, Table } from "../kit/layout";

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
            <Badge tone={report.ok ? "green" : "red"}>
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
        <div className="p-3">
          <FailureBanner title="The doctor report could not be read" error={doctor.error} />
        </div>
      )}
      {report === undefined ? (
        doctor.error === undefined ? (
          <p className="m-0 p-3 text-sm text-fg-muted">Reading the doctor report…</p>
        ) : null
      ) : (
        <div className="flex flex-col gap-3 p-3">
          <dl className="m-0 grid grid-cols-2 gap-x-5 gap-y-3">
            <Fact label="Host agent">{report.agent_version}</Fact>
            <Fact label="Podman">{report.podman_version ?? "Unknown"}</Fact>
            <Fact label="Game version">{report.game_version ?? "Unknown"}</Fact>
            <Fact label="Disk">
              {report.disk === null
                ? "Unknown"
                : `${bytes(report.disk.free_bytes)} free of ${bytes(report.disk.total_bytes)}`}
            </Fact>
          </dl>
          <div>
            <SectionLabel>Findings</SectionLabel>
            {report.findings.length === 0 ? (
              <p className="m-0 mt-1.5 text-sm text-fg-muted">Nothing to report.</p>
            ) : (
              <ul className="m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0 text-sm">
                {report.findings.map((finding) => (
                  <li key={finding.name} className="flex flex-wrap items-baseline gap-2">
                    <Badge tone={findingTone[finding.status]}>{finding.status}</Badge>
                    <span className="font-medium text-fg">{finding.name}</span>
                    <span className="text-fg-muted">{finding.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="min-w-0">
            <SectionLabel>Containers</SectionLabel>
            {report.containers.length === 0 ? (
              <p className="m-0 mt-1.5 text-sm text-fg-muted">No Stavka containers on the host.</p>
            ) : (
              <div className="mt-1.5 min-w-0 overflow-x-auto rounded-sm border border-line">
                <Table>
                  <thead>
                    <tr>
                      <th>Name and image</th>
                      <th>State</th>
                      <th>Created</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.containers.map((container) => (
                      <tr key={container.name}>
                        {/* The cell takes what State and Created leave, and cuts what does not fit. */}
                        <th scope="row" className="w-full max-w-0 font-mono">
                          <span className="block truncate text-fg" title={container.name}>
                            {container.name}
                          </span>
                          <span
                            className="block truncate text-xs text-fg-subtle"
                            title={container.image}
                          >
                            {container.image}
                          </span>
                        </th>
                        <td>
                          <span className="flex items-center gap-2">
                            {container.state}
                            {container.stale ? <Badge tone="orange">stale</Badge> : null}
                          </span>
                        </td>
                        <td className="whitespace-nowrap">
                          {ago(container.created_at_ms, props.now)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            )}
          </div>
          <div>
            <SectionLabel>Held locks</SectionLabel>
            <ul className="m-0 mt-1.5 flex list-none flex-wrap gap-x-6 gap-y-1 p-0 text-sm">
              {report.locks.length === 0 ? <li className="text-fg-muted">None held.</li> : null}
              {report.locks.map((lock) => (
                <li key={lock.name}>
                  <span className="font-medium">{lock.name}</span>{" "}
                  <span className="text-fg-muted">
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
