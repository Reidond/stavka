// A Tear host over one host agent per trial (`agent.ts`). Every action is a
// request of the agent's HTTP API, a CLI command, or a change of the stand-in
// Podman (a check container ends). Replies and snapshots name check runs by
// the order they were created in (`run-1`, `run-2`, …) and leave out
// wall-clock fields, so a replay compares equal.
import { host } from "@anomaly/tear/mbt";

import { PATIENCE_MS } from "../../support/patience.ts";
import { Agent, type AgentOptions, type BearerKind, type Reply } from "./agent.ts";
import {
  type AddonSource,
  CHECK_PREFIX,
  type Game,
  type Outcome,
  type PodmanView,
  SERVER,
} from "./fake-podman.ts";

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
  /** Podman starts or stops refusing to create, or to remove, check containers. */
  | { readonly as: "fault"; readonly failCreate?: boolean; readonly failRemove?: boolean }
  /** The host's unit changes where the game server loads the addon from. */
  | { readonly as: "unit"; readonly addon: AddonSource }
  /** What the game server's next processes do, or those that run this build. */
  | { readonly as: "game"; readonly game: Game; readonly build?: string }
  /**
   * The agent's container is killed and started again. `install`: while an
   * install it was asked for waits for Podman's restart of the server.
   * `outage`: Podman answers only once the agent is up again.
   */
  | { readonly as: "agent-restart"; readonly install?: string; readonly outage?: boolean }
  /**
   * A caller gives up on a request that Podman is still busy with, as the
   * app does after its timeout, and asks for a restart of the server at once.
   */
  | { readonly as: "give-up"; readonly path: string; readonly body?: unknown }
  /**
   * An install is started and its record read until it says that the install is
   * over; the next operation goes out at once, as from a page that offers it then.
   */
  | {
      readonly as: "install-then";
      readonly build: string;
      readonly path: string;
      readonly body?: unknown;
    }
  /**
   * An install is started, and while Podman has not answered its first look at
   * the server, or its restart, an operator prunes all builds the rule lets go.
   */
  | { readonly as: "install-pruned"; readonly at: "json" | "restart"; readonly body: unknown }
  /** The game process that runs now takes longer to stop than an install of one second waits. */
  | { readonly as: "slow-stop" }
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
  readonly server: {
    readonly state: unknown;
    readonly addon_build: unknown;
    readonly addon_source: unknown;
    /** The state of its bridge; `null` when it is not running. */
    readonly bridge: unknown;
  };
  readonly builds: ReadonlyArray<string>;
  /** The build the list marks as installed. */
  readonly installed: string | null;
  /** Check runs in the data directory, those the API does not list included. */
  readonly kept: ReturnType<Agent["kept"]>;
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
    agent.podman.failCreate = call.failCreate ?? agent.podman.failCreate;
    agent.podman.failRemove = call.failRemove ?? agent.podman.failRemove;
    return { status: 0, body: null };
  }
  if (call.as === "unit") {
    agent.podman.setAddon(call.addon);
    return { status: 0, body: null };
  }
  if (call.as === "game") {
    if (call.build === undefined) agent.podman.game = call.game;
    else agent.podman.games.set(call.build, call.game);
    return { status: 0, body: null };
  }
  if (call.as === "slow-stop") {
    agent.podman.slowToStop = true;
    return { status: 0, body: null };
  }
  if (call.as === "agent-restart") {
    if (call.install !== undefined) {
      agent.podman.hold("restart");
      const body = { build: call.install, wait_seconds: 0 };
      const reply = await agent.request("POST", "/v1/server/addon/start", { body });
      if (reply.status === 202) await until(() => agent.podman.waitingHeld > 0);
    }
    agent.podman.down = call.outage ?? false;
    await agent.kill();
    agent.podman.release();
    await agent.restart();
    agent.podman.down = false;
    return { status: 0, body: null };
  }
  if (call.as === "give-up") {
    const caller = new AbortController();
    // An install is given up while the agent looks at the server, a lifecycle
    // operation while Podman carries it out.
    const looks = call.path === "/v1/server/addon/start";
    if (looks) agent.podman.hold("json");
    const asked = agent
      .request("POST", call.path, { body: call.body ?? {}, signal: caller.signal })
      .catch(() => null);
    await until(() => (looks ? agent.podman.waitingHeld > 0 : agent.podman.working(SERVER)));
    caller.abort();
    await asked;
    await sleep(20);
    agent.podman.release();
    const next = await agent.request("POST", "/v1/server/restart");
    return { status: next.status, body: stable(trial, next.body) };
  }
  if (call.as === "install-then") {
    const body = { build: call.build, wait_seconds: 0 };
    // The step before may have started an install that `settle` did not see the end of.
    await installOver(agent);
    const started = await agent.request("POST", "/v1/server/addon/start", { body });
    if (started.status !== 202) throw new Error(`the install was answered ${started.status}`);
    await installOver(agent);
    const next = await agent.request("POST", call.path, { body: call.body ?? {} });
    return { status: next.status, body: stable(trial, next.body) };
  }
  if (call.as === "install-pruned") {
    agent.podman.hold(call.at);
    const asked = agent.request("POST", "/v1/server/addon/start", { body: call.body });
    await until(() => agent.podman.waitingHeld > 0);
    const pruned = await agent.cli(["prune-builds"], { STAVKA_KEEP_BUILDS: "0" });
    agent.podman.release();
    await asked;
    return { status: pruned.code, body: stable(trial, pruned.stdout + pruned.stderr) };
  }
  if (call.as === "cli") {
    const result = await agent.cli(call.args);
    // A command that fails prints nothing but its error, the last line of standard error.
    const printed = result.stdout.trim() || (result.stderr.trim().split("\n").at(-1) ?? "");
    let body: unknown = printed;
    try {
      body = JSON.parse(printed);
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

/**
 * Reads the record of the install until it no longer says `running`, without a
 * pause between two reads: the caller goes on the moment the install is over.
 */
const installOver = async (agent: Agent): Promise<void> => {
  const deadline = Date.now() + PATIENCE_MS;
  for (;;) {
    const read = await agent.request("GET", "/v1/server/addon");
    const { install } = read.body as { install: { status: string } | null };
    if (install?.status !== "running") return;
    if (Date.now() > deadline) {
      throw new Error(`the install still reads as running after ${PATIENCE_MS / 1000} s`);
    }
  }
};

const until = async (condition: () => boolean): Promise<void> => {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("the agent did not get to Podman within 5 s");
    await sleep(2);
  }
};

const LIVE = new Set(["queued", "running"]);

/**
 * Quiet: no request of the agent to Podman is open except a `wait` on a check
 * container that runs until the test ends it, nothing moved for a while, every
 * queued or running check has its container running, and no install is under way.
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
  const status = server.body as
    | (Partial<Snap["server"]> & { readonly bridge?: { readonly state: unknown } | null })
    | null;
  const listed = ((builds.body as { builds?: unknown } | null)?.builds ?? []) as ReadonlyArray<{
    build: string;
    installed: boolean;
  }>;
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
    server: {
      state: status?.state ?? null,
      addon_build: status?.addon_build ?? null,
      addon_source: status?.addon_source ?? null,
      bridge: status?.bridge?.state ?? null,
    },
    builds: listed.map((entry) => entry.build),
    installed: listed.find((entry) => entry.installed)?.build ?? null,
    kept: agent.kept(),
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
