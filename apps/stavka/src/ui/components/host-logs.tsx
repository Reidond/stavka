import { Button } from "@cloudflare/kumo/components/button";
import { Empty } from "@cloudflare/kumo/components/empty";
import { Input } from "@cloudflare/kumo/components/input";
import type { LogLevel, LogLine, LogSource } from "@stavka/host-api";
import { cn } from "@cloudflare/kumo/utils";
import { Effect } from "effect";
import { useState } from "react";

import { ago, clock } from "../format";
import { usePolled } from "../hooks";
import { type LogFilter, logQuery } from "../host-view";
import { Choice } from "./choice";
import { FailureBanner, Panel } from "./page-state";

const sources: ReadonlyArray<{ readonly value: LogSource; readonly label: string }> = [
  { value: "server", label: "Game server" },
  { value: "check", label: "Check run" },
  { value: "agent", label: "Host agent" },
];

const levels: ReadonlyArray<{ readonly value: LogLevel; readonly label: string }> = [
  { value: "error", label: "Errors only" },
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
  error: "text-kumo-danger",
  warning: "text-kumo-warning",
  info: "text-kumo-subtle",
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
      className="shrink-0"
      aside={<span>{request.ok ? `Updated ${ago(logs.updatedAt, props.now)}` : "Not read"}</span>}
    >
      <form
        className="flex flex-wrap items-end gap-3 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <div className="w-44">
          <Choice
            label="Source"
            value={filter.source}
            options={sources}
            onChange={(source) => onFilter({ ...filter, source, contains, runId })}
          />
        </div>
        <div className="w-52">
          <Choice
            label="Level"
            value={filter.level}
            options={levels}
            onChange={(level) => onFilter({ ...filter, level, contains, runId })}
          />
        </div>
        <div className="w-44">
          <Choice
            label="Amount"
            value={limitValue(filter.limit)}
            options={limits}
            onChange={(limit) => onFilter({ ...filter, limit: Number(limit), contains, runId })}
          />
        </div>
        {filter.source === "check" ? (
          <div className="w-56">
            <Input
              label="Run id"
              value={runId}
              onChange={(event) => setRunId(event.target.value)}
            />
          </div>
        ) : null}
        <div className="min-w-48 flex-1">
          <Input
            label="Containing"
            placeholder="Any text"
            maxLength={128}
            value={contains}
            onChange={(event) => setContains(event.target.value)}
          />
        </div>
        <Button type="submit">Apply</Button>
        <Button type="button" variant="ghost" disabled={!request.ok} onClick={logs.refresh}>
          Refresh
        </Button>
      </form>
      {request.ok && logs.error !== undefined ? (
        <div className="px-4 pb-4">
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
            <p className="m-0 border-t border-kumo-hairline px-4 py-2 text-xs text-kumo-warning">
              Older matching lines were dropped: only the last {page.lines.length} are shown. Narrow
              the filter to see further back.
            </p>
          ) : null}
          <ol
            aria-label="Log lines, oldest first"
            className="m-0 max-h-96 min-h-0 list-none overflow-auto overscroll-contain border-t border-kumo-hairline bg-kumo-recessed p-0 py-2 font-mono text-xs"
          >
            {page.lines.map((line, index) => (
              <li key={`${line.at_ms ?? "none"}/${index}`} className="flex gap-3 px-4 py-0.5">
                <span className="shrink-0 text-kumo-subtle">{clock(line.at_ms)}</span>
                <span className={cn("w-14 shrink-0", levelClass[line.level])}>{line.level}</span>
                <span className="min-w-0 wrap-anywhere whitespace-pre-wrap">{line.text}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </Panel>
  );
}
