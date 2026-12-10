import { Badge } from "@cloudflare/kumo/components/badge";
import { Banner } from "@cloudflare/kumo/components/banner";
import { Button } from "@cloudflare/kumo/components/button";

import type { HostAction } from "../../api";
import { FailureBanner, LoadingPane, Pane, Panel } from "../components/page-state";
import { useAction, usePolled } from "../hooks";

const actions: ReadonlyArray<{
  readonly action: HostAction;
  readonly label: string;
  readonly about: string;
}> = [
  {
    action: "start",
    label: "Start server",
    about: "Start the dedicated server container with the configured scenario.",
  },
  { action: "stop", label: "Stop server", about: "Stop the dedicated server container." },
  { action: "restart", label: "Restart server", about: "Stop, then start, the dedicated server." },
  {
    action: "install",
    label: "Install addon",
    about: "Install the packed Stavka addon into the server's addon directory.",
  },
  { action: "logs", label: "Fetch logs", about: "Read the latest server log lines." },
];

/**
 * Placeholder. The host agent contract and the `HOST_AGENT` binding are not
 * part of this deployment yet, so status reads as unavailable and every
 * action answers 501.
 */
export function HostPage() {
  const status = usePolled("host", (api) => api.host.status(), 15_000);
  const act = useAction((api, action: HostAction) => api.host.action({ params: { action } }));
  if (status.loading) return <LoadingPane />;
  const available = status.data?.available === true;
  return (
    <Pane className="flex flex-col gap-4">
      <Banner
        variant="alert"
        title="Placeholder page"
        description="The host agent is not connected to this deployment yet. The controls below show what this page will do; they are disabled until the HOST_AGENT binding is configured."
      />
      {status.error === undefined ? null : (
        <FailureBanner title="Host status could not be read" error={status.error} />
      )}
      {act.error === undefined ? null : (
        <FailureBanner title="The host action was not run" error={act.error} />
      )}
      <Panel
        title="Game host"
        aside={
          <Badge variant={available ? "green" : "neutral"}>
            {available ? "connected" : "not connected"}
          </Badge>
        }
      >
        <div className="flex flex-col gap-3 p-4">
          <p className="m-0 text-sm text-kumo-subtle">
            {status.data?.reason ?? "The host agent reports the dedicated server's state here."}
          </p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {actions.map((entry) => (
              <li
                key={entry.action}
                className="flex items-center justify-between gap-4 rounded-md border border-kumo-hairline px-3 py-2"
              >
                <span className="text-sm">
                  <span className="font-medium">{entry.label}</span>
                  <span className="block text-xs text-kumo-subtle">{entry.about}</span>
                </span>
                <Button
                  size="sm"
                  disabled={!available || act.pending}
                  onClick={() => void act.run(entry.action)}
                >
                  Run
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </Panel>
    </Pane>
  );
}
