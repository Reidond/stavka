import type { CheckKind, CheckRun } from "@stavka/host-api";
import { useState } from "react";

import { ago, dateTime, duration } from "../format";
import { useAction, usePolled } from "../hooks";
import { checkTone, isActive, parseSlug, runElapsedMs, runSummary } from "../host-view";
import { Button } from "../kit/button";
import { label } from "../kit/cn";
import { Badge, Empty, FailureBanner } from "../kit/feedback";
import { Choice, TextField } from "../kit/form";
import { Panel, SectionLabel, Table } from "../kit/layout";

const kinds: ReadonlyArray<{ readonly value: CheckKind; readonly label: string }> = [
  { value: "smoke", label: "Smoke: compile and run the scenario" },
  { value: "compile", label: "Compile only" },
];

function RunDetail(props: { readonly run: CheckRun; readonly onShowLog: () => void }) {
  const { run } = props;
  return (
    <div className="flex flex-col gap-3 border-t border-line bg-sunken p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="font-mono font-medium text-fg">
          {run.run_id} · {run.kind}
        </span>
        <Button size="sm" onClick={props.onShowLog}>
          Show this run's log
        </Button>
      </div>
      <dl className="m-0 grid grid-cols-[max-content_1fr] items-baseline gap-x-4 gap-y-1 text-xs">
        <dt className={label}>Result</dt>
        <dd className="m-0">{run.status}</dd>
        <dt className={label}>Reason</dt>
        <dd className="m-0">{run.message ?? "—"}</dd>
        <dt className={label}>Build</dt>
        <dd className="m-0">{run.build ?? "Synced sources"}</dd>
        <dt className={label}>Source hash</dt>
        <dd className="m-0 break-all">{run.source_hash ?? "—"}</dd>
        <dt className={label}>Game version</dt>
        <dd className="m-0">{run.game_version ?? "—"}</dd>
        <dt className={label}>Created</dt>
        <dd className="m-0">{dateTime(run.created_at_ms)}</dd>
        <dt className={label}>Finished</dt>
        <dd className="m-0">{dateTime(run.finished_at_ms)}</dd>
      </dl>
      {run.diagnostics.length === 0 ? null : (
        <div>
          <SectionLabel>Diagnostics</SectionLabel>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0 font-mono text-xs">
            {run.diagnostics.map((diagnostic, index) => (
              <li key={`${diagnostic.file}/${index}`} className="wrap-anywhere">
                <span className="text-fg-muted">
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
          <SectionLabel>Assertions</SectionLabel>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0 text-xs">
            {run.assertions.map((assertion, index) => (
              <li key={`${assertion.name}/${index}`} className="flex flex-wrap items-center gap-2">
                <Badge tone={assertion.passed ? "green" : "red"}>
                  {assertion.passed ? "passed" : "failed"}
                </Badge>
                <span>{assertion.name}</span>
                {assertion.message === null ? null : (
                  <span className="text-fg-muted">{assertion.message}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {run.timings.length === 0 ? null : (
        <div>
          <SectionLabel>Timings</SectionLabel>
          <ul className="m-0 mt-1 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 font-mono text-xs">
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
      <div className="flex flex-col gap-3 p-3">
        <div className="flex flex-wrap items-start gap-2.5">
          <Choice className="w-72" label="Check" value={kind} options={kinds} onChange={setKind} />
          <TextField
            className="w-56"
            label="Build (optional)"
            placeholder="Synced sources"
            value={build}
            onChange={setBuild}
            error={parsedBuild === undefined ? "Letters, digits, dot, dash" : undefined}
          />
          <Button
            className="mt-4.5"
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
        <p className="m-0 text-xs text-fg-subtle">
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
        <div className="min-w-0 overflow-x-auto border-t border-line">
          <Table>
            <thead>
              <tr>
                <th>Run</th>
                <th>Result</th>
                <th>Build</th>
                <th>Created</th>
                <th>Summary</th>
                <th className="cell-end">Details</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => {
                const elapsed = runElapsedMs(run, props.now);
                return (
                  <tr key={run.run_id} aria-selected={selected === run.run_id}>
                    <td className="whitespace-nowrap">
                      <span className="font-mono text-xs text-fg">{run.run_id}</span>
                      <span className="block text-xs text-fg-subtle">{run.kind}</span>
                    </td>
                    <td>
                      <Badge tone={checkTone[run.status]}>{run.status}</Badge>
                    </td>
                    <td>{run.build ?? "Synced sources"}</td>
                    <td className="whitespace-nowrap">
                      {ago(run.created_at_ms, props.now)}
                      <span className="block text-xs text-fg-subtle">
                        {elapsed === null
                          ? "not started"
                          : `${run.finished_at_ms === null ? "running" : "took"} ${duration(elapsed)}`}
                      </span>
                    </td>
                    <td className="max-w-56 truncate" title={runSummary(run)}>
                      {runSummary(run)}
                    </td>
                    <td className="cell-end">
                      <Button
                        size="sm"
                        aria-expanded={selected === run.run_id}
                        onClick={() => setSelected(selected === run.run_id ? null : run.run_id)}
                      >
                        {selected === run.run_id ? "Hide" : "Show"}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </div>
      )}
      {detail === undefined ? null : (
        <RunDetail run={detail} onShowLog={() => props.onShowLog(detail.run_id)} />
      )}
    </Panel>
  );
}
