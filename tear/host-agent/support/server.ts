// Server operations as the host agent models draw them: start, stop, restart
// and installs, through the API or the CLI, which share one `server` lock.
import { type Choice, g, generated } from "@anomaly/tear/mbt";

import { BUILDS } from "./agent.ts";
import { MISSING_BUILD } from "./checks.ts";
import type { Call } from "./host.ts";

export type Via = "api" | "cli";

export interface LifecycleAct {
  readonly op: "lifecycle";
  readonly via: Via;
  readonly action: "start" | "stop" | "restart";
}

export interface InstallAct {
  readonly op: "install";
  readonly via: Via;
  readonly build: (typeof BUILDS)[number] | "missing";
}

export const lifecycleChoice = (weight = 2): Choice<LifecycleAct> =>
  generated<LifecycleAct>(
    "lifecycle",
    g.object({
      op: "lifecycle" as const,
      via: g.frequency<Via>([3, g.constant<Via>("api")], [1, g.constant<Via>("cli")]),
      action: g.element(["start", "stop", "restart"] as const),
    }) as never,
    weight,
  );

export const installChoice = (weight = 2): Choice<InstallAct> =>
  generated<InstallAct>(
    "install",
    g.object({
      op: "install" as const,
      via: g.frequency<Via>([3, g.constant<Via>("api")], [1, g.constant<Via>("cli")]),
      build: g.element([...BUILDS, "missing"] as const),
    }) as never,
    weight,
  );

export const serverCall = (action: LifecycleAct | InstallAct): Call => {
  if (action.op === "lifecycle") {
    return action.via === "api"
      ? { as: "api", method: "POST", path: `/v1/server/${action.action}` }
      : { as: "cli", args: [action.action] };
  }
  const build = action.build === "missing" ? MISSING_BUILD : action.build;
  return action.via === "api"
    ? {
        as: "api",
        method: "POST",
        path: "/v1/server/addon/start",
        body: { build, wait_seconds: 0 },
      }
    : { as: "cli", args: ["install", build, "--wait", "0"] };
};

/** Whether a reply says the operation was let through the lock. */
export const admitted = (call: Call, status: number): boolean =>
  call.as === "cli" ? status === 0 : status === 200 || status === 202;
