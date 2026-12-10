import { Badge } from "@cloudflare/kumo/components/badge";
import { Banner } from "@cloudflare/kumo/components/banner";
import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import type { InstallAddonResult, ServerStatus } from "@stavka/host-api";
import { type ReactNode, useState } from "react";

import type { HostStatus } from "../../api";
import { ConfirmAction } from "../components/confirm";
import { ChecksPanel } from "../components/host-checks";
import { DoctorPanel } from "../components/host-doctor";
import { LogsPanel } from "../components/host-logs";
import { FailureBanner, LoadingPane, Pane, Panel } from "../components/page-state";
import { ago, dateTime, duration, span } from "../format";
import { useAction, useNow, usePolled } from "../hooks";
import {
  defaultLogFilter,
  type LogFilter,
  parseSlug,
  parseWaitSeconds,
  serverTone,
  unreachableAdvice,
  unreachableTitle,
} from "../host-view";

type Lifecycle = "start" | "stop" | "restart";

const STATUS_INTERVAL_MS = 5000;

function Fact(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-kumo-subtle">{props.label}</dt>
      <dd className="m-0 text-sm wrap-anywhere">{props.children}</dd>
    </div>
  );
}

const unknown = <span className="text-kumo-subtle">Unknown</span>;

/** The public game server: what it is running, and start, stop and restart. */
function ServerPanel(props: {
  readonly server: ServerStatus;
  readonly now: number;
  readonly updatedAt: number | undefined;
  readonly onChanged: () => void;
}) {
  const { server } = props;
  const [running, setRunning] = useState<Lifecycle | null>(null);
  const lifecycle = useAction((api, action: Lifecycle) => api.host[action](), props.onChanged);
  const run = (action: Lifecycle) => {
    setRunning(action);
    void lifecycle.run(action).then(() => setRunning(null));
  };
  const missing = server.state === "missing";
  const up = server.state === "running" || server.state === "starting";
  const down = server.state === "stopped" || server.state === "failed";

  return (
    <Panel
      title="Game server"
      className="shrink-0"
      aside={
        <>
          <Badge variant={serverTone[server.state]}>{server.state}</Badge>
          <span>Updated {ago(props.updatedAt, props.now)}</span>
        </>
      }
    >
      <div className="flex flex-col gap-4 p-4">
        {lifecycle.error === undefined ? null : (
          <FailureBanner title="The server action did not complete" error={lifecycle.error} />
        )}
        {missing ? (
          <Banner
            variant="alert"
            title="There is no game server container on the host"
            description="The host agent starts and stops the container but never creates it; the host's own unit does. Start, stop, restart and install need it."
          />
        ) : null}
        <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">
          <Fact label="State">{server.state}</Fact>
          <Fact label="Game version">{server.game_version ?? unknown}</Fact>
          <Fact label="Addon build">{server.addon_build ?? unknown}</Fact>
          <Fact label="Uptime">
            {server.uptime_seconds === null ? (
              <span className="text-kumo-subtle">{up ? "Unknown" : "Not running"}</span>
            ) : (
              <span title={`Started ${dateTime(server.started_at_ms)}`}>
                {span(server.uptime_seconds)}
              </span>
            )}
          </Fact>
          <Fact label="Players">{server.player_count ?? unknown}</Fact>
          <Fact label="Stavka bridge">
            {server.bridge_connected === null ? (
              unknown
            ) : server.bridge_connected ? (
              "Connected"
            ) : (
              <span className="text-kumo-warning">Not connected since the last start</span>
            )}
          </Fact>
          <Fact label="Container">{server.container}</Fact>
          <Fact label="Image">{server.image ?? unknown}</Fact>
        </dl>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            disabled={missing || up || lifecycle.pending}
            loading={running === "start"}
            onClick={() => run("start")}
          >
            Start
          </Button>
          <ConfirmAction
            label="Restart"
            title="Restart the game server?"
            description={`The server stops and starts again. ${
              server.player_count === null || server.player_count === 0
                ? "Anyone connected is dropped"
                : `${server.player_count} connected player${server.player_count === 1 ? " is" : "s are"} dropped`
            } and the running mission ends.`}
            confirmLabel="Restart server"
            disabled={missing || lifecycle.pending}
            pending={running === "restart"}
            onConfirm={() => run("restart")}
          />
          <ConfirmAction
            label="Stop"
            title="Stop the game server?"
            description="The server stops and stays stopped until it is started again. Anyone connected is dropped and the running mission ends."
            confirmLabel="Stop server"
            disabled={missing || down || lifecycle.pending}
            pending={running === "stop"}
            onConfirm={() => run("stop")}
          />
          <span className="text-xs text-kumo-subtle">
            Checked by the host {ago(server.checked_at_ms, props.now)}.
          </span>
        </div>
      </div>
    </Panel>
  );
}

/** Install a build that `pnpm mod:deploy` already put on the host. */
function InstallPanel(props: { readonly server: ServerStatus; readonly onChanged: () => void }) {
  const [build, setBuild] = useState("");
  const [wait, setWait] = useState("90");
  const [result, setResult] = useState<InstallAddonResult | null>(null);
  const install = useAction(
    (api, payload: { readonly build: string; readonly wait_seconds: number }) =>
      api.host.installAddon({ payload }),
    (installed) => {
      setResult(installed);
      props.onChanged();
    },
  );
  const parsedBuild = parseSlug(build);
  const parsedWait = parseWaitSeconds(wait);
  const ready = parsedBuild !== undefined && parsedWait !== undefined;

  return (
    <Panel
      title="Install a build"
      className="shrink-0"
      aside={<span>Installed: {props.server.addon_build ?? "unknown"}</span>}
    >
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <Input
              label="Build id"
              placeholder="As printed by pnpm mod:deploy"
              value={build}
              onChange={(event) => setBuild(event.target.value)}
              {...(build.trim() !== "" && parsedBuild === undefined
                ? { error: "Letters, digits, dot, underscore and dash; at most 64" }
                : {})}
            />
          </div>
          <div className="w-56">
            <Input
              label="Wait for the bridge, seconds"
              inputMode="numeric"
              value={wait}
              onChange={(event) => setWait(event.target.value)}
              {...(parsedWait === undefined ? { error: "A whole number, 0 to 300" } : {})}
            />
          </div>
          <ConfirmAction
            label="Install"
            title={`Install build ${parsedBuild ?? ""}?`}
            description={`The build replaces the installed addon (${
              props.server.addon_build ?? "unknown"
            }) and the server restarts: anyone connected is dropped and the running mission ends. The page then waits up to ${
              parsedWait ?? 0
            } s for the Stavka bridge to connect.`}
            confirmLabel="Install and restart"
            disabled={!ready || props.server.state === "missing"}
            pending={install.pending}
            onConfirm={() => {
              if (parsedBuild === undefined || parsedWait === undefined) return;
              setResult(null);
              void install.run({ build: parsedBuild, wait_seconds: parsedWait });
            }}
          />
        </div>
        <p className="m-0 text-xs text-kumo-subtle">
          Builds reach the host with <code>pnpm mod:deploy</code>. The host agent has no operation
          that lists or uploads them, so the id is typed here.
        </p>
        {install.error === undefined ? null : (
          <FailureBanner title="The build was not installed" error={install.error} />
        )}
        {result === null ? null : result.status === "connected" ? (
          <Banner
            title={`Build ${result.build} is installed and the bridge connected`}
            description={`The server restarted and the bridge connected after ${duration(result.waited_ms)}.`}
          />
        ) : (
          <Banner
            variant="alert"
            title={`Build ${result.build} is installed, but the bridge has not connected`}
            description={`The server restarted on the build; the bridge's connected marker did not appear within ${duration(result.waited_ms)}. Read the server log below.`}
          />
        )}
      </div>
    </Panel>
  );
}

function Unreachable(props: {
  readonly status: Extract<HostStatus, { readonly reachable: false }>;
  readonly now: number;
  readonly updatedAt: number | undefined;
  readonly onRetry: () => void;
}) {
  const { status } = props;
  return (
    <Panel
      title="Game host"
      className="shrink-0"
      aside={
        <>
          <Badge variant="red">host unreachable</Badge>
          <span>Checked {ago(props.updatedAt, props.now)}</span>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <Banner
          variant="alert"
          title={unreachableTitle[status.reason]}
          description={`${status.message} (${status.reason})`}
        />
        <p className="m-0 text-sm text-kumo-subtle">{unreachableAdvice[status.reason]}</p>
        <div className="flex items-center gap-3">
          <Button size="sm" onClick={props.onRetry}>
            Try again
          </Button>
          <span className="text-xs text-kumo-subtle">
            Server control, checks, logs and the doctor report return when the host answers. This
            page retries every {STATUS_INTERVAL_MS / 1000} s.
          </span>
        </div>
      </div>
    </Panel>
  );
}

/**
 * The game host (`PRODUCT.md` section 6): the public server's status and
 * lifecycle, installing a build, check runs, bounded logs and the doctor
 * report, all through the host agent. Status is polled; when the host does
 * not answer, the page says so and offers nothing that would fail.
 */
export function HostPage() {
  const now = useNow();
  const status = usePolled("host/status", (api) => api.host.status(), STATUS_INTERVAL_MS);
  const [logFilter, setLogFilter] = useState<LogFilter>(defaultLogFilter);
  if (status.loading) return <LoadingPane />;
  const current = status.data;
  return (
    <Pane className="flex flex-col gap-4">
      {status.error === undefined ? null : (
        <FailureBanner title="The server status could not be read" error={status.error} />
      )}
      {current === undefined || current.reachable ? null : (
        <Unreachable
          status={current}
          now={now}
          updatedAt={status.updatedAt}
          onRetry={status.refresh}
        />
      )}
      {current?.reachable === true ? (
        <>
          <ServerPanel
            server={current.server}
            now={now}
            updatedAt={status.updatedAt}
            onChanged={status.refresh}
          />
          <InstallPanel server={current.server} onChanged={status.refresh} />
        </>
      ) : null}
      {current?.reachable === false ? null : (
        <>
          <ChecksPanel
            now={now}
            onShowLog={(runId) =>
              setLogFilter({ ...defaultLogFilter, source: "check", level: "all", runId })
            }
          />
          <LogsPanel now={now} filter={logFilter} onFilter={setLogFilter} />
          <DoctorPanel now={now} />
        </>
      )}
    </Pane>
  );
}
