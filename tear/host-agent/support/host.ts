// A Tear host over one host agent per trial (`agent.ts`). Every action is a
// request of the agent's HTTP API, a CLI command, or a change of the stand-in
// Podman (a check container ends). Replies and snapshots name check runs by
// the order they were created in (`run-1`, `run-2`, …) and leave out
// wall-clock fields, so a replay compares equal.
import { host } from "@anomaly/tear/mbt";

import { Agent, type AgentOptions, type BearerKind, type Reply } from "./agent.ts";
import { CHECK_PREFIX, type Outcome, type PodmanView } from "./fake-podman.ts";

export type Call =
  | {
      readonly as: "api";
      readonly method: "GET" | "POST";
      readonly path: string;
      readonly body?: unknown;
      readonly bearer?: BearerKind;
    }
  | { readonly as: "cli"; readonly args: ReadonlyArray<string> }
  /** The running check container with this alias ends as `outcome` says. */
  | { readonly as: "exit"; readonly run: string; readonly outcome: Outcome }
  /** Podman starts or stops refusing to create check containers. */
  | { readonly as: "fault"; readonly failCreate: boolean }
  /** Lets wall-clock time pass: nothing is sent. */
  | { readonly as: "wait"; readonly ms: number };

export interface Trial {
  readonly agent: Agent;
  /** run_id → alias, in the order the agent's runs were first seen. */
  readonly aliases: Map<string, string>;
}

export interface CheckRunView {
  readonly run: string;
  readonly kind: unknown;
  readonly scenario: unknown;
  readonly timeout_seconds: unknown;
  readonly status: unknown;
  readonly build: unknown;
  readonly message: unknown;
}

export interface Snap {
  readonly runs: ReadonlyArray<CheckRunView>;
  readonly locks: ReadonlyArray<string>;
  readonly install: unknown;
  readonly server: { readonly state: unknown; readonly addon_build: unknown };
  readonly builds: ReadonlyArray<string>;
  readonly podman: PodmanView;
}

const CLOCK = /(_at_ms|^uptime_seconds|^waited_ms|^checked_at_ms|^last_line_at_ms)$/;
const RUN_ID = /\br-\d{6,}-[0-9a-f]{6}\b/g;

/** A run's alias, made on first sight. */
const alias = (trial: Trial, runId: string): string => {
  let name = trial.aliases.get(runId);
  if (name === undefined) {
    name = `run-${trial.aliases.size + 1}`;
    trial.aliases.set(runId, name);
  }
  return name;
};

/** A JSON value with run ids replaced by aliases and wall-clock fields left out. */
export const stable = (trial: Trial, value: unknown): unknown => {
  if (typeof value === "string") {
    // The trial's directory is a fresh temporary one each run, and a run id
    // (`r-<seconds>-<hex>`, as the agent makes them) holds the time.
    return value
      .replaceAll(trial.agent.dir, "<trial>")
      .replace(RUN_ID, (runId) => alias(trial, runId));
  }
  if (Array.isArray(value)) return value.map((entry) => stable(trial, entry));
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (CLOCK.test(key)) continue;
    if (key === "run_id" && typeof entry === "string") out[key] = alias(trial, entry);
    else out[key] = stable(trial, entry);
  }
  return out;
};

/** The real run id behind an alias. */
export const runIdOf = (trial: Trial, name: string): string | undefined => {
  for (const [runId, known] of trial.aliases) if (known === name) return runId;
  return undefined;
};

const send = async (trial: Trial, call: Call): Promise<Reply> => {
  const { agent } = trial;
  if (call.as === "exit") {
    const runId = runIdOf(trial, call.run);
    if (runId !== undefined) agent.podman.exitCheck(`${CHECK_PREFIX}${runId}`, call.outcome);
    return { status: 0, body: null };
  }
  if (call.as === "wait") {
    await sleep(call.ms);
    return { status: 0, body: null };
  }
  if (call.as === "fault") {
    agent.podman.failCreate = call.failCreate;
    return { status: 0, body: null };
  }
  if (call.as === "cli") {
    const result = await agent.cli(call.args);
    let body: unknown = result.stdout.trim();
    try {
      body = JSON.parse(result.stdout);
    } catch {
      // Not one JSON document: keep the text.
    }
    if (typeof body === "object" && body !== null && "run_id" in body) {
      alias(trial, String((body as { run_id: unknown }).run_id));
    }
    return { status: result.code, body: stable(trial, body) };
  }
  const reply = await agent.request(call.method, call.path, {
    ...(call.bearer === undefined ? {} : { bearer: call.bearer }),
    ...(call.body === undefined ? {} : { body: call.body }),
  });
  const body = reply.body as { run_id?: unknown } | null;
  if (typeof body?.run_id === "string") alias(trial, body.run_id);
  return { status: reply.status, body: stable(trial, reply.body) };
};

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const LIVE = new Set(["queued", "running"]);

/**
 * Quiet: no request of the agent to Podman is open except a `wait` on a check
 * container that runs until the test ends it, nothing moved for a while, and
 * every queued or running check has its container running.
 */
export const settle = async (trial: Trial): Promise<void> => {
  const { agent } = trial;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await sleep(10);
    if (agent.podman.activeRequests() > 0 || Date.now() - agent.podman.lastActivity < 30) continue;
    const listed = await agent.request("GET", "/v1/checks");
    const runs = ((listed.body as { runs?: unknown } | null)?.runs ?? []) as ReadonlyArray<{
      run_id: string;
      status: string;
    }>;
    const running = new Set(agent.podman.runningChecks());
    const install = await agent.request("GET", "/v1/server/addon");
    const installing =
      (install.body as { install?: { status?: unknown } | null } | null)?.install?.status ===
      "running";
    if (
      !installing &&
      runs.every((run) => !LIVE.has(run.status) || running.has(`${CHECK_PREFIX}${run.run_id}`))
    ) {
      return;
    }
  }
};

export const observe = async (trial: Trial): Promise<Snap> => {
  const { agent } = trial;
  const [checks, doctor, install, server, builds] = await Promise.all([
    agent.request("GET", "/v1/checks"),
    agent.request("GET", "/v1/doctor"),
    agent.request("GET", "/v1/server/addon"),
    agent.request("GET", "/v1/server"),
    agent.request("GET", "/v1/builds"),
  ]);
  const runs = ((checks.body as { runs?: unknown } | null)?.runs ?? []) as ReadonlyArray<
    Record<string, unknown>
  >;
  // Oldest first, so that aliases follow creation order.
  const ordered = [...runs].reverse();
  for (const run of ordered) alias(trial, String(run["run_id"]));
  const view = agent.podman.view();
  for (const check of view.checks) alias(trial, check.name.slice(CHECK_PREFIX.length));
  const locks = ((doctor.body as { locks?: unknown } | null)?.locks ?? []) as ReadonlyArray<{
    name: string;
  }>;
  const status = server.body as { state?: unknown; addon_build?: unknown } | null;
  return {
    runs: ordered.map((run) => ({
      run: alias(trial, String(run["run_id"])),
      kind: run["kind"],
      scenario: run["scenario"],
      timeout_seconds: run["timeout_seconds"],
      status: run["status"],
      build: run["build"],
      message: stable(trial, run["message"]),
    })),
    locks: locks.map((lock) => lock.name).sort(),
    install: stable(trial, (install.body as { install?: unknown } | null)?.install ?? null),
    server: { state: status?.state ?? null, addon_build: status?.addon_build ?? null },
    builds: (
      ((builds.body as { builds?: unknown } | null)?.builds ?? []) as ReadonlyArray<{
        build: string;
      }>
    ).map((entry) => entry.build),
    podman: stable(trial, {
      ...view,
      // The agent's own reads (info, list, ping, inspect, logs, image) are not actions.
      calls: view.calls.filter((call) =>
        ["create", "start", "stop", "kill", "restart", "remove"].includes(call.op),
      ),
    }) as PodmanView,
  };
};

/** One agent per trial, with the README's variables in `options.env`. */
export const agentHost = (options: AgentOptions = {}) =>
  host<Trial, Call, Reply, Snap>({
    async open(ctx) {
      const agent = await Agent.start(ctx.seed, options);
      return { agent, aliases: new Map() };
    },
    act: (trial, call) => send(trial, call),
    // Requests of one round are on the wire together, as the app's and the CLI's can be.
    round: (trial, calls) => Promise.all(calls.map((call) => send(trial, call))),
    settle,
    observe,
    close: (trial) => trial.agent.close(),
  });
