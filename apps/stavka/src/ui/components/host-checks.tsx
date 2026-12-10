import { Badge } from "@cloudflare/kumo/components/badge";
import { Button } from "@cloudflare/kumo/components/button";
import { Empty } from "@cloudflare/kumo/components/empty";
import { Input } from "@cloudflare/kumo/components/input";
import { Table } from "@cloudflare/kumo/components/table";
import type { CheckKind, CheckRun } from "@stavka/host-api";
import { useState } from "react";

import { ago, dateTime, duration } from "../format";
import { useAction, usePolled } from "../hooks";
import { checkTone, isActive, parseSlug, runElapsedMs, runSummary } from "../host-view";
import { Choice } from "./choice";
import { FailureBanner, Panel } from "./page-state";

const kinds: ReadonlyArray<{ readonly value: CheckKind; readonly label: string }> = [
  { value: "smoke", label: "Smoke: compile and run the scenario" },
  { value: "compile", label: "Compile only" },
];

function RunDetail(props: { readonly run: CheckRun; readonly onShowLog: () => void }) {
  const { run } = props;
  return (
    <div className="flex flex-col gap-3 border-t border-kumo-hairline bg-kumo-recessed p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="font-medium">
          {run.run_id} · {run.kind}
        </span>
        <Button size="sm" onClick={props.onShowLog}>
          Show this run's log
        </Button>
      </div>
      <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-kumo-subtle">Result</dt>
        <dd className="m-0">{run.status}</dd>
        <dt className="text-kumo-subtle">Reason</dt>
        <dd className="m-0">{run.message ?? "—"}</dd>
        <dt className="text-kumo-subtle">Build</dt>
        <dd className="m-0">{run.build ?? "Synced sources"}</dd>
        <dt className="text-kumo-subtle">Source hash</dt>
        <dd className="m-0 break-all">{run.source_hash ?? "—"}</dd>
        <dt className="text-kumo-subtle">Game version</dt>
        <dd className="m-0">{run.game_version ?? "—"}</dd>
        <dt className="text-kumo-subtle">Created</dt>
        <dd className="m-0">{dateTime(run.created_at_ms)}</dd>
        <dt className="text-kumo-subtle">Finished</dt>
        <dd className="m-0">{dateTime(run.finished_at_ms)}</dd>
      </dl>
      {run.diagnostics.length === 0 ? null : (
        <div>
          <h3 className="m-0 mb-1 text-xs font-semibold text-kumo-subtle">Diagnostics</h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 font-mono text-xs">
            {run.diagnostics.map((diagnostic, index) => (
              <li key={`${diagnostic.file}/${index}`} className="wrap-anywhere">
                <span className="text-kumo-subtle">
                  {diagnostic.file}
                  {diagnostic.line === null ? "" : `:${diagnostic.line}`}
                </span>{" "}
                {diagnostic.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {run.assertions.length === 0 ? null : (
        <div>
          <h3 className="m-0 mb-1 text-xs font-semibold text-kumo-subtle">Assertions</h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs">
            {run.assertions.map((assertion, index) => (
              <li key={`${assertion.name}/${index}`} className="flex flex-wrap items-center gap-2">
                <Badge variant={assertion.passed ? "green" : "red"}>
                  {assertion.passed ? "passed" : "failed"}
                </Badge>
                <span>{assertion.name}</span>
                {assertion.message === null ? null : (
                  <span className="text-kumo-subtle">{assertion.message}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {run.timings.length === 0 ? null : (
        <div>
          <h3 className="m-0 mb-1 text-xs font-semibold text-kumo-subtle">Timings</h3>
          <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs">
            {run.timings.map((timing, index) => (
              <li key={`${timing.step}/${index}`}>
                {timing.step}: {duration(timing.ms)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * Run a check on a throwaway server and read recent runs with their result.
 * The list is read more often while a run is queued or running.
 */
export function ChecksPanel(props: {
  readonly now: number;
  readonly onShowLog: (runId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const checks = usePolled("host/checks", (api) => api.host.listChecks(), busy ? 3000 : 15_000);
  const [kind, setKind] = useState<CheckKind>("smoke");
  const [build, setBuild] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const start = useAction(
    (api, payload: { readonly kind: CheckKind; readonly build?: string }) =>
      api.host.startCheck({ payload }),
    (started) => {
      setSelected(started.run_id);
      checks.refresh();
    },
  );
  const runs = checks.data?.runs ?? [];
  const active = runs.some(isActive);
  // Derived from the last read: poll faster while a run is in progress.
  if (active !== busy) setBusy(active);
  const parsedBuild = build.trim() === "" ? null : parseSlug(build);
  const detail = runs.find((run) => run.run_id === selected);

  return (
    <Panel
      title="Checks"
      className="shrink-0"
      aside={<span>Updated {ago(checks.updatedAt, props.now)}</span>}
    >
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-72">
            <Choice label="Check" value={kind} options={kinds} onChange={setKind} />
          </div>
          <div className="w-64">
            <Input
              label="Build (optional)"
              placeholder="Synced sources"
              value={build}
              onChange={(event) => setBuild(event.target.value)}
              {...(parsedBuild === undefined ? { error: "Letters, digits, dot, dash" } : {})}
            />
          </div>
          <Button
            variant="primary"
            disabled={parsedBuild === undefined || active || start.pending}
            loading={start.pending}
            title={active ? "One check runs at a time" : undefined}
            onClick={() => {
              if (parsedBuild === undefined) return;
              void start.run(parsedBuild === null ? { kind } : { kind, build: parsedBuild });
            }}
          >
            Run check
          </Button>
        </div>
        <p className="m-0 text-xs text-kumo-subtle">
          A check compiles the addon on a throwaway server container with no network and, for a
          smoke check, runs the scenario. One check runs at a time; the public server is not
          touched.
        </p>
        {start.error === undefined ? null : (
          <FailureBanner title="The check was not started" error={start.error} />
        )}
        {checks.error === undefined ? null : (
          <FailureBanner title="Check runs could not be read" error={checks.error} />
        )}
      </div>
      {runs.length === 0 ? (
        <Empty
          title="No check runs"
          description="Runs appear here with their result: passed, failed, blocked or timeout."
        />
      ) : (
        <div className="min-w-0 overflow-x-auto border-t border-kumo-hairline">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.Head>Run</Table.Head>
                <Table.Head>Check</Table.Head>
                <Table.Head>Result</Table.Head>
                <Table.Head>Build</Table.Head>
                <Table.Head>Created</Table.Head>
                <Table.Head>Took</Table.Head>
                <Table.Head>Summary</Table.Head>
                <Table.Head className="text-right">Details</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {runs.map((run) => {
                const elapsed = runElapsedMs(run, props.now);
                return (
                  <Table.Row key={run.run_id}>
                    <Table.Cell className="font-mono text-xs">{run.run_id}</Table.Cell>
                    <Table.Cell>{run.kind}</Table.Cell>
                    <Table.Cell>
                      <Badge variant={checkTone[run.status]}>{run.status}</Badge>
                    </Table.Cell>
                    <Table.Cell>{run.build ?? "Synced sources"}</Table.Cell>
                    <Table.Cell>{ago(run.created_at_ms, props.now)}</Table.Cell>
                    <Table.Cell>{elapsed === null ? "—" : duration(elapsed)}</Table.Cell>
                    <Table.Cell className="max-w-96 truncate" title={runSummary(run)}>
                      {runSummary(run)}
                    </Table.Cell>
                    <Table.Cell className="text-right">
                      <Button
                        size="sm"
                        aria-expanded={selected === run.run_id}
                        onClick={() => setSelected(selected === run.run_id ? null : run.run_id)}
                      >
                        {selected === run.run_id ? "Hide" : "Show"}
                      </Button>
                    </Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table>
        </div>
      )}
      {detail === undefined ? null : (
        <RunDetail run={detail} onShowLog={() => props.onShowLog(detail.run_id)} />
      )}
    </Panel>
  );
}
