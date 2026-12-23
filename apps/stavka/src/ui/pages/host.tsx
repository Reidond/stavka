import type { InstallState, ServerStatus } from "@stavka/host-api";
import { useEffect, useState } from "react";

import type { HostStatus } from "../../api";
import { ChecksPanel } from "../components/host-checks";
import { DoctorPanel } from "../components/host-doctor";
import { LogsPanel } from "../components/host-logs";
import { ago, bytes, dateTime, duration, span } from "../format";
import { useAction, useNow, usePolled } from "../hooks";
import {
  addonText,
  type BridgeView,
  bridgeView,
  buildSource,
  defaultLogFilter,
  hostLayout,
  installNote,
  type LogFilter,
  parseWaitSeconds,
  serverTone,
  unreachableAdvice,
  unreachableTitle,
} from "../host-view";
import { Button } from "../kit/button";
import { Badge, Banner, Empty, FailureBanner, LoadingPane } from "../kit/feedback";
import { TextField } from "../kit/form";
import { Fact, PageHeader, Panel, Table } from "../kit/layout";
import { ConfirmAction } from "../kit/overlay";

type Lifecycle = "start" | "stop" | "restart";

const STATUS_INTERVAL_MS = 5000;
/** Above the app's own wait for a start, stop or restart (120 s). */
const LIFECYCLE_TIMEOUT_MS = 130_000;
const BUILDS_INTERVAL_MS = 30_000;
/** How often the install is read while it runs, and otherwise. */
const INSTALL_RUNNING_INTERVAL_MS = 2000;
const INSTALL_IDLE_INTERVAL_MS = 15_000;

const unknown = <span className="text-fg-subtle">Unknown</span>;

const bridgeText: Record<BridgeView["tone"], string> = {
  green: "",
  neutral: "text-fg-muted",
  orange: "text-warn",
  red: "text-bad",
};

/** The public game server: what it is running, and start, stop and restart. */
function ServerPanel(props: {
  readonly server: ServerStatus;
  readonly now: number;
  readonly updatedAt: number | undefined;
  readonly onChanged: () => void;
}) {
  const { server } = props;
  const [running, setRunning] = useState<Lifecycle | null>(null);
  const lifecycle = useAction(
    (api, action: Lifecycle) => api.host[action](),
    props.onChanged,
    LIFECYCLE_TIMEOUT_MS,
  );
  const run = (action: Lifecycle) => {
    setRunning(action);
    void lifecycle.run(action).then(() => setRunning(null));
  };
  const bridge = bridgeView(server);
  const missing = server.state === "missing";
  const up = server.state === "running" || server.state === "starting";
  const down = server.state === "stopped" || server.state === "failed";

  return (
    <Panel
      title="Game server"
      className="shrink-0"
      aside={
        <>
          <Badge tone={serverTone[server.state]}>{server.state}</Badge>
          <span>Updated {ago(props.updatedAt, props.now)}</span>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-3">
        {lifecycle.error === undefined ? null : (
          <FailureBanner title="The server action did not complete" error={lifecycle.error} />
        )}
        {missing ? (
          <Banner
            tone="warn"
            title="There is no game server container on the host"
            description="The host agent starts and stops the container but never creates it; the host's own unit does. Start, stop, restart and install need it."
          />
        ) : null}
        {bridge.stopped === null ? null : (
          <Banner
            tone="error"
            title={bridge.stopped.title}
            description={bridge.stopped.explanation}
          />
        )}
        <dl className="m-0 grid grid-cols-2 gap-x-5 gap-y-3">
          <Fact label="State">{server.state}</Fact>
          <Fact label="Game version">{server.game_version ?? unknown}</Fact>
          <Fact label="Addon build">{addonText(server) ?? unknown}</Fact>
          <Fact label="Uptime">
            {server.uptime_seconds === null ? (
              <span className="text-fg-subtle">{up ? "Unknown" : "Not running"}</span>
            ) : (
              <span title={`Started ${dateTime(server.started_at_ms)}`}>
                {span(server.uptime_seconds)}
              </span>
            )}
          </Fact>
          <Fact label="Players">{server.player_count ?? unknown}</Fact>
          <Fact label="Stavka bridge">
            <span
              className={bridgeText[bridge.tone]}
              title={
                bridge.lastLineAtMs === null
                  ? undefined
                  : `Last bridge line in the server log ${dateTime(bridge.lastLineAtMs)}`
              }
            >
              {bridge.label}
            </span>
          </Fact>
          <Fact label="Mission epoch">{bridge.epoch ?? unknown}</Fact>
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
          <span className="text-xs text-fg-subtle">
            Checked by the host {ago(server.checked_at_ms, props.now)}.
          </span>
        </div>
      </div>
    </Panel>
  );
}

/** The install in progress, or how the last one ended. */
function InstallBanner(props: { readonly install: InstallState; readonly now: number }) {
  const { install } = props;
  const finished = `Finished ${ago(install.finished_at_ms, props.now)}.`;
  switch (install.status) {
    case "running":
      return (
        <Banner
          title={`Installing build ${install.build}`}
          ticking={`Started ${ago(install.started_at_ms, props.now)}.`}
          description={`The host copies the build, restarts the server and waits up to ${install.wait_seconds} s for the Stavka bridge. This page reads the host every ${INSTALL_RUNNING_INTERVAL_MS / 1000} s; it is safe to leave it.`}
        />
      );
    case "connected":
      return (
        <Banner
          tone="ok"
          title={`Build ${install.build} is installed and the bridge connected`}
          description={`The server restarted and the bridge connected after ${duration(install.waited_ms ?? 0)}.`}
          ticking={finished}
        />
      );
    case "installed":
      if (install.message !== null && install.message !== "") {
        return (
          <Banner
            tone="error"
            title={`Build ${install.build} is installed, but the bridge stopped`}
            description={`${install.message} The server restarted on the build.`}
            ticking={finished}
          />
        );
      }
      return (
        <Banner
          tone="warn"
          title={`Build ${install.build} is installed, but the bridge has not connected`}
          ticking={finished}
          description={`The server restarted on the build; the bridge's connected marker did not appear within ${duration(install.waited_ms ?? 0)}. Read the server log below.`}
        />
      );
    case "failed":
      return (
        <Banner
          tone="error"
          title={`Build ${install.build} was not installed`}
          description={install.message ?? "The host reported no reason."}
        />
      );
  }
}

/**
 * Choose a build that `pnpm mod:deploy` put on the host and install it. The
 * host answers as soon as it has recorded the install; the page then reads
 * its state until it ends, so no request stays open for the bridge wait.
 */
function InstallPanel(props: {
  readonly server: ServerStatus;
  readonly now: number;
  readonly onChanged: () => void;
}) {
  const { onChanged } = props;
  const [wait, setWait] = useState("90");
  const [watching, setWatching] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const [started, setStarted] = useState<InstallState | null>(null);
  const builds = usePolled("host/builds", (api) => api.host.listBuilds(), BUILDS_INTERVAL_MS);
  const progress = usePolled(
    "host/install",
    (api) => api.host.installState(),
    watching ? INSTALL_RUNNING_INTERVAL_MS : INSTALL_IDLE_INTERVAL_MS,
  );
  const refreshProgress = progress.refresh;
  const refreshBuilds = builds.refresh;
  const start = useAction(
    (api, payload: { readonly build: string; readonly wait_seconds: number }) =>
      api.host.startInstall({ payload }),
    (state) => {
      setStarted(state);
      refreshProgress();
    },
  );
  // The host's record wins once it is at least as new as the answer to "start".
  const recorded = progress.data?.install ?? null;
  const install =
    started !== null && (recorded === null || recorded.started_at_ms < started.started_at_ms)
      ? started
      : recorded;
  const running = install?.status === "running";
  // Derived from the last read: poll faster while an install is in progress.
  if (running !== watching) setWatching(running);
  const finishedAt = install?.finished_at_ms ?? null;
  useEffect(() => {
    // An install ended: the server status and the installed mark have changed.
    if (finishedAt === null) return;
    onChanged();
    refreshBuilds();
  }, [finishedAt, onChanged, refreshBuilds]);

  const parsedWait = parseWaitSeconds(wait);
  const list = builds.data;
  const note = installNote(props.server);
  const blocked =
    parsedWait === undefined ||
    props.server.state === "missing" ||
    note !== null ||
    running ||
    start.pending;

  return (
    <Panel
      title="Install a build"
      className="shrink-0"
      aside={
        <>
          <span>Installed: {addonText(props.server) ?? "unknown"}</span>
          <span>Builds read {ago(builds.updatedAt, props.now)}</span>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-3">
        {note === null ? null : <Banner tone="warn" title={note.title} description={note.text} />}
        <div className="flex flex-wrap items-start gap-2.5">
          <TextField
            className="w-56"
            label="Wait for the bridge, seconds"
            inputMode="numeric"
            value={wait}
            onChange={setWait}
            error={parsedWait === undefined ? "A whole number, 0 to 300" : undefined}
          />
          <Button className="mt-4.5" onClick={refreshBuilds}>
            Refresh builds
          </Button>
        </div>
        {start.error === undefined ? null : (
          <FailureBanner title="The install was not started" error={start.error} />
        )}
        {builds.error === undefined ? null : (
          <FailureBanner title="The builds on the host could not be read" error={builds.error} />
        )}
        {progress.error === undefined ? null : (
          <FailureBanner
            title="The state of the install could not be read"
            error={progress.error}
          />
        )}
        {install === null ? null : <InstallBanner install={install} now={props.now} />}
      </div>
      {list === undefined ? (
        builds.error === undefined ? (
          <p className="m-0 border-t border-line p-3 text-sm text-fg-muted">
            Reading the builds on the host…
          </p>
        ) : null
      ) : list.builds.length === 0 ? (
        <Empty
          title="No builds on the host"
          description="Run pnpm mod:deploy in a checkout to upload the addon as a build. It appears here to install."
        />
      ) : (
        <div className="min-w-0 overflow-x-auto border-t border-line">
          <Table>
            <thead>
              <tr>
                <th>Build</th>
                <th>Uploaded</th>
                <th>Size</th>
                <th>Source</th>
                <th className="cell-end">Install</th>
              </tr>
            </thead>
            <tbody>
              {list.builds.map((build) => (
                <tr key={build.build}>
                  <td>
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs wrap-anywhere text-fg">{build.build}</span>
                      {build.installed ? <Badge tone="green">installed</Badge> : null}
                    </span>
                  </td>
                  <td className="whitespace-nowrap" title={dateTime(build.created_at_ms)}>
                    {ago(build.created_at_ms, props.now)}
                  </td>
                  <td className="font-mono whitespace-nowrap">{bytes(build.size_bytes)}</td>
                  <td>
                    {buildSource(build) ?? <span className="text-fg-subtle">Not recorded</span>}
                  </td>
                  <td className="cell-end">
                    <ConfirmAction
                      label={build.installed ? "Reinstall" : "Install"}
                      title={`Install build ${build.build}?`}
                      description={`The build replaces the installed addon (${
                        props.server.addon_build ?? "unknown"
                      }) and the server restarts: anyone connected is dropped and the running mission ends. The host then waits up to ${
                        parsedWait ?? 0
                      } s for the Stavka bridge to connect.`}
                      confirmLabel="Install and restart"
                      disabled={blocked}
                      pending={start.pending && target === build.build}
                      onConfirm={() => {
                        if (parsedWait === undefined) return;
                        setTarget(build.build);
                        void start.run({ build: build.build, wait_seconds: parsedWait });
                      }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      {list === undefined ? null : (
        <p className="m-0 border-t border-line px-3 py-2.5 text-xs text-fg-subtle">
          Builds reach the host with{" "}
          <code className="font-mono text-fg-muted">pnpm mod:deploy</code>. At each install the host
          keeps the installed build and the newest {list.keep} and removes the rest.
          {list.truncated ? ` Only the newest ${list.builds.length} are listed.` : ""}
        </p>
      )}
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
          <Badge tone="red">host unreachable</Badge>
          <span>Checked {ago(props.updatedAt, props.now)}</span>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-3">
        <Banner
          tone="warn"
          title={unreachableTitle[status.reason]}
          description={`${status.message} (${status.reason})`}
        />
        <p className="m-0 text-sm text-fg-muted">{unreachableAdvice[status.reason]}</p>
        <div className="flex items-center gap-3">
          <Button size="sm" onClick={props.onRetry}>
            Try again
          </Button>
          <span className="text-xs text-fg-subtle">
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
  if (status.loading) {
    return (
      <>
        <PageHeader title="Host" />
        <LoadingPane />
      </>
    );
  }
  const current = status.data;
  const column = hostLayout.column;
  const unreachableColumn = "flex max-w-3xl min-w-0 flex-col gap-2.5 xl:col-span-3";
  return (
    <>
      <PageHeader title="Host" aside={<span>Status read {ago(status.updatedAt, now)}</span>}>
        {current === undefined ? null : current.reachable ? (
          <Badge tone={serverTone[current.server.state]} dot>
            server {current.server.state}
          </Badge>
        ) : (
          <Badge tone="red" dot>
            host unreachable
          </Badge>
        )}
      </PageHeader>
      <div className={hostLayout.grid}>
        <div className={current?.reachable === false ? unreachableColumn : column}>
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
            <ServerPanel
              server={current.server}
              now={now}
              updatedAt={status.updatedAt}
              onChanged={status.refresh}
            />
          ) : null}
          {current?.reachable === false ? null : <DoctorPanel now={now} />}
        </div>
        {current?.reachable === false ? null : (
          <>
            <div className={column}>
              {current?.reachable === true ? (
                <InstallPanel server={current.server} now={now} onChanged={status.refresh} />
              ) : null}
              <ChecksPanel
                now={now}
                onShowLog={(runId) =>
                  setLogFilter({ ...defaultLogFilter, source: "check", level: "all", runId })
                }
              />
            </div>
            <div className={hostLayout.logColumn}>
              <LogsPanel now={now} filter={logFilter} onFilter={setLogFilter} />
            </div>
          </>
        )}
      </div>
    </>
  );
}
