// Pass 1. What a check container is given and what is left of it
// (`host/agent/README.md` "What it can and cannot do", "Data directory"):
// a check of a build or of the synced sources, ended by its container or by
// the agent's wait of one second (`STAVKA_CHECK_TIMEOUT_SECONDS=1`).
//
// - runs-what-was-asked: the container mounts the build the request named, or
//   `sources/` when it named none.
// - writes-only-its-result: `/result` is the one mount it can write to.
// - has-the-listed-network: it has no network, or rootless `pasta` for a
//   scenario the list marks `outbound`; no privilege and no published port.
// - its-log-is-kept: a run that has ended has its container's log, also when
//   it ended as `timeout`.
// - container-removed: no check container is left once its run has ended.
// - holds-the-slot-to-its-end: another check is still refused (409) when this
//   one has run for a while.
import { type Choice, choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import {
  Agent,
  BUILDS,
  type Reply,
  SCENARIO_NAMES,
  SCENARIOS,
  type Scenario,
} from "./support/agent.ts";
import { CHECK_PREFIX, type Mount } from "./support/fake-podman.ts";

const SETTLE_MS = 7000;

type Act =
  | {
      readonly op: "check";
      readonly scenario: Scenario;
      readonly build: string | null;
      /** The container ends by itself, or the agent's wait runs out. */
      readonly ends: "passed" | "failed" | "never";
    }
  | { readonly op: "restart" };

interface Run {
  readonly asked: string | null;
  readonly scenario: Scenario;
  readonly build: string | null;
  readonly status: string;
  readonly mounted: string;
  readonly writable: ReadonlyArray<string>;
  readonly network: string | null;
  /** Whether it has privileges or a published port. */
  readonly open: boolean;
  readonly log: ReadonlyArray<string>;
}

interface Trial {
  readonly agent: Agent;
  /** What each admitted run asked for, by run id, oldest first. */
  readonly asked: Map<string, Pick<Run, "asked" | "scenario">>;
}

interface Snap {
  readonly runs: ReadonlyArray<Run>;
  readonly left: number;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

interface Recorded {
  readonly status: string;
  readonly build: string;
}

const statusOf = async (agent: Agent, runId: string): Promise<Recorded> =>
  (await agent.request("GET", `/v1/checks/${runId}`)).body as Recorded;

const isRo = (options: ReadonlyArray<string> | undefined): boolean =>
  options?.includes("ro") === true;

const agent = host<Trial, Act, Reply, Snap>({
  async open(ctx) {
    return {
      agent: await Agent.start(ctx.seed, { env: { STAVKA_CHECK_TIMEOUT_SECONDS: "1" } }),
      asked: new Map(),
    };
  },
  async act(trial, action) {
    if (action.op === "restart") {
      const reply = await trial.agent.request("POST", "/v1/server/restart");
      return { status: reply.status, body: null };
    }
    const ask = () =>
      trial.agent.request("POST", "/v1/checks", {
        body: {
          kind: SCENARIOS[action.scenario].kind,
          scenario: action.scenario,
          ...(action.build === null ? {} : { build: action.build }),
        },
      });
    const reply = await ask();
    const runId = (reply.body as { run_id?: string }).run_id;
    if (runId === undefined) return { status: reply.status, body: null };
    trial.asked.set(runId, { asked: action.build, scenario: action.scenario });
    const name = `${CHECK_PREFIX}${runId}`;
    const began = Date.now();
    let second: number | null = null;
    while (Date.now() < began + SETTLE_MS) {
      if (action.ends !== "never" && trial.agent.podman.runningChecks().includes(name)) {
        trial.agent.podman.exitCheck(name, action.ends);
      }
      const { status } = await statusOf(trial.agent, runId);
      if (status !== "queued" && status !== "running") break;
      // The agent waits a second for a container that does not end.
      if (action.ends === "never" && second === null && Date.now() > began + 400) {
        second = (await ask()).status;
      }
      await sleep(30);
    }
    return { status: reply.status, body: second };
  },
  async observe(trial) {
    const view = trial.agent.podman.view();
    const runs: Array<Run> = [];
    for (const [runId, asked] of trial.asked) {
      const { status, build } = await statusOf(trial.agent, runId);
      const page = await trial.agent.request(
        "GET",
        `/v1/logs?source=check&level=all&run_id=${runId}`,
      );
      const create = view.checks.find((check) => check.name === `${CHECK_PREFIX}${runId}`)?.create;
      const mounts: ReadonlyArray<Mount> = create?.mounts ?? [];
      const addon = mounts.find((mount) => mount.destination === "/addons/Stavka");
      runs.push({
        ...asked,
        build,
        status,
        mounted: addon?.source.slice(trial.agent.data.length + 1) ?? "nothing",
        writable: [
          ...mounts.filter((mount) => !isRo(mount.options)).map((mount) => mount.destination),
          ...(create?.volumes ?? []).filter((one) => !isRo(one.options)).map((one) => one.dest),
        ],
        network: create?.netns?.nsmode ?? null,
        open: create?.privileged === true || (create?.portmappings ?? []).length > 0,
        log: ((page.body as { lines?: ReadonlyArray<{ text: string }> }).lines ?? []).map(
          (line) => line.text,
        ),
      });
    }
    const left = view.containers.filter((entry) => entry.name.startsWith(CHECK_PREFIX)).length;
    return { runs, left };
  },
  close: (trial) => trial.agent.close(),
});

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-check-container",
  maxSteps: 4,
  hosts: { agent },
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "check",
      g.object({
        op: "check" as const,
        scenario: g.element<Scenario>(SCENARIO_NAMES),
        build: g.element([null, ...BUILDS]),
        ends: g.element(["passed", "failed", "never"] as const),
      }) as never,
      4,
    ),
    choice<Act>({ op: "restart" }),
  ],
  act(w, action) {
    w.hosts.agent.send(action);
  },
  reply(_w, _sent, raw) {
    const { body: second } = raw as Reply;
    expect(second ?? 409, "holds-the-slot-to-its-end").toEqual(409);
  },
  check(w) {
    const { runs, left } = w.snapshots.agent;
    for (const run of runs) {
      expect([run.build, run.mounted], "runs-what-was-asked").toEqual([
        run.asked,
        run.asked === null ? "sources" : `builds/${run.asked}`,
      ]);
      expect(run.writable, "writes-only-its-result").toEqual(["/result"]);
      expect([run.network, run.open], "has-the-listed-network").toEqual([
        SCENARIOS[run.scenario].network === "none" ? "none" : "pasta",
        false,
      ]);
      expect(run.log[0], "its-log-is-kept").toEqual("check started");
    }
    expect(left, "container-removed").toEqual(0);
  },
});
