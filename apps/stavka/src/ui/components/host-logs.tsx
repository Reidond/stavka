import type { LogLevel, LogLine, LogSource } from "@stavka/host-api";
import { Effect } from "effect";
import { useState } from "react";

import { ago, clock } from "../format";
import { usePolled } from "../hooks";
import { type LogFilter, logQuery } from "../host-view";
import { Button } from "../kit/button";
import { cn } from "../kit/cn";
import { Empty, FailureBanner } from "../kit/feedback";
import { Choice, Segmented, TextField } from "../kit/form";
import { Panel } from "../kit/layout";

const sources: ReadonlyArray<{ readonly value: LogSource; readonly label: string }> = [
  { value: "server", label: "Game server" },
  { value: "check", label: "Check run" },
  { value: "agent", label: "Host agent" },
];

const levels: ReadonlyArray<{ readonly value: LogLevel; readonly label: string }> = [
  { value: "error", label: "Errors" },
  { value: "warning", label: "Errors and warnings" },
  { value: "all", label: "Everything" },
];

const limits: ReadonlyArray<{ readonly value: "100" | "200" | "500"; readonly label: string }> = [
  { value: "100", label: "Last 100 lines" },
  { value: "200", label: "Last 200 lines" },
  { value: "500", label: "Last 500 lines" },
];

const limitValue = (limit: number): "100" | "200" | "500" =>
  limit >= 500 ? "500" : limit >= 200 ? "200" : "100";

const levelClass: Record<LogLine["level"], string> = {
  error: "text-bad",
  warning: "text-warn",
  info: "text-fg-subtle",
};

/**
 * Host logs, filtered and bounded by the agent: errors only and the last 100
 * lines unless the operator asks for more, never more than 500.
 */
export function LogsPanel(props: {
  readonly now: number;
  readonly filter: LogFilter;
  readonly onFilter: (filter: LogFilter) => void;
}) {
  const { filter, onFilter } = props;
  const [contains, setContains] = useState(filter.contains);
  const [runId, setRunId] = useState(filter.runId);
  // A filter chosen elsewhere (a run's "show log") replaces what was typed here.
  const [seen, setSeen] = useState(filter);
  if (seen !== filter) {
    setSeen(filter);
    setContains(filter.contains);
    setRunId(filter.runId);
  }
  const request = logQuery(filter);
  const logs = usePolled(
    request.ok ? `host/logs/${JSON.stringify(request.query)}` : "host/logs/none",
    (api) => (request.ok ? api.host.logs({ query: request.query }) : Effect.succeed(null)),
    10_000,
  );
  const page = request.ok ? (logs.data ?? null) : null;
  const apply = () => onFilter({ ...filter, contains, runId });

  return (
    <Panel
      title="Logs"
      className="shrink-0 xl:min-h-0 xl:flex-1 xl:shrink"
      aside={<span>{request.ok ? `Updated ${ago(logs.updatedAt, props.now)}` : "Not read"}</span>}
    >
      <form
        className="flex shrink-0 flex-wrap items-start gap-2.5 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <Segmented
          label="Source"
          value={filter.source}
          options={sources}
          onChange={(source) => onFilter({ ...filter, source, contains, runId })}
        />
        <Segmented
          label="Level"
          value={filter.level}
          options={levels}
          onChange={(level) => onFilter({ ...filter, level, contains, runId })}
        />
        <Choice
          className="w-36"
          label="Amount"
          value={limitValue(filter.limit)}
          options={limits}
          onChange={(limit) => onFilter({ ...filter, limit: Number(limit), contains, runId })}
        />
        {filter.source === "check" ? (
          <TextField className="w-52" label="Run id" value={runId} onChange={setRunId} />
        ) : null}
        <TextField
          className="min-w-40 flex-1"
          label="Containing"
          placeholder="Any text"
          maxLength={128}
          value={contains}
          onChange={setContains}
        />
        <div className="mt-4.5 flex gap-1.5">
          <Button type="submit">Apply</Button>
          <Button variant="ghost" disabled={!request.ok} onClick={logs.refresh}>
            Refresh
          </Button>
        </div>
      </form>
      {request.ok && logs.error !== undefined ? (
        <div className="shrink-0 px-3 pb-3">
          <FailureBanner title="The log could not be read" error={logs.error} />
        </div>
      ) : null}
      {!request.ok ? (
        <Empty title="No run chosen" description={request.hint} />
      ) : page === null ? null : page.lines.length === 0 ? (
        <Empty
          title="No matching lines"
          description={
            filter.level === "error"
              ? "No error lines match. Widen the level to see warnings or everything."
              : "Nothing in this log matches the filter."
          }
        />
      ) : (
        <>
          {page.truncated ? (
            <p className="m-0 shrink-0 border-t border-line px-3 py-2 text-xs text-warn">
              Older matching lines were dropped: only the last {page.lines.length} are shown. Narrow
              the filter to see further back.
            </p>
          ) : null}
          <ol
            aria-label="Log lines, oldest first"
            className="m-0 max-h-96 min-h-0 list-none overflow-auto overscroll-contain border-t border-line bg-sunken p-0 py-2 font-mono text-xs/4.5 xl:max-h-none xl:flex-1"
          >
            {page.lines.map((line, index) => (
              <li key={`${line.at_ms ?? "none"}/${index}`} className="flex gap-2.5 px-3">
                <span className="shrink-0 text-fg-subtle">{clock(line.at_ms)}</span>
                <span className={cn("w-14 shrink-0", levelClass[line.level])}>{line.level}</span>
                <span className="min-w-0 wrap-anywhere whitespace-pre-wrap text-fg-muted">
                  {line.text}
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
    </Panel>
  );
}
