// Pass 1. Check runs of the host agent (`host/agent/README.md`, "What it can
// and cannot do", "Check scenarios and limits"; `packages/host-api/README.md`)
// against the built agent, with Podman stood in for at its API socket. A check
// container runs until the test ends it, so a run, a second request and a
// server operation can overlap the way they do on the host.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import {
  BUILDS,
  codeOf,
  type Reply,
  SCENARIOS,
  SCENARIO_NAMES,
  type Scenario,
} from "./support/agent.ts";
import { CHECK_PREFIX, type Outcome, SERVER } from "./support/fake-podman.ts";
import { agentHost, type Call, type Snap } from "./support/host.ts";
import { underRace } from "./support/race.ts";

type Act =
  | {
      readonly op: "check";
      readonly scenario: Scenario;
      /** `scenario`: the request names it; `kind`: only `kind`, which runs the scenario of that name. */
      readonly form: "scenario" | "kind";
      readonly build: "sources" | "uploaded" | "missing";
    }
  | { readonly op: "exit"; readonly run: string; readonly outcome: Outcome }
  | { readonly op: "server"; readonly action: "start" | "stop" | "restart" }
  | { readonly op: "podman"; readonly failCreate: boolean }
  | { readonly op: "stranger"; readonly bearer: "wrong" | "none" };

/**
 * Only what a reply cannot be judged without: the step a check container was
 * ended in, the run that was live before the step's requests went out, and
 * the step each run was admitted in.
 */
interface State {
  exitStep: number;
  liveBefore: { step: number; run: string | null };
  admitted: Record<string, number>;
}

const OUTCOMES: ReadonlyArray<Outcome> = [
  "passed",
  "failed",
  "blocked",
  "timeout",
  "no-result",
  "unreadable",
];
/** What the run must say for each way its container ended (README: no file or an unreadable one is `blocked`). */
const RECORDED: Record<Outcome, string> = {
  passed: "passed",
  failed: "failed",
  blocked: "blocked",
  timeout: "timeout",
  "no-result": "blocked",
  unreadable: "blocked",
};
const LIVE = new Set(["queued", "running"]);

const agent = agentHost();

const live = (snap: Snap) => snap.runs.filter((run) => LIVE.has(String(run.status)));

const request = (action: Extract<Act, { op: "check" }>): Record<string, unknown> => {
  const spec = SCENARIOS[action.scenario];
  const body: Record<string, unknown> =
    action.form === "kind"
      ? { kind: action.scenario }
      : { kind: spec.kind, scenario: action.scenario };
  if (action.build === "uploaded") body["build"] = BUILDS[0];
  if (action.build === "missing") body["build"] = "b-20261130T100000-gone";
  return body;
};

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-checks",
  maxSteps: 10,
  concurrency: 2,
  hosts: { agent },
  state: () => ({ exitStep: -1, liveBefore: { step: -1, run: null }, admitted: {} }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [];
    for (const scenario of SCENARIO_NAMES) {
      out.push(choice<Act>({ op: "check", scenario, form: "scenario", build: "sources" }));
    }
    out.push(choice<Act>({ op: "check", scenario: "compile", form: "kind", build: "sources" }));
    out.push(choice<Act>({ op: "check", scenario: "smoke", form: "kind", build: "uploaded" }));
    out.push(choice<Act>({ op: "check", scenario: "seize", form: "scenario", build: "missing" }));
    for (const run of live(w.snapshots.agent)) {
      for (const outcome of OUTCOMES) {
        out.push(choice<Act>({ op: "exit", run: run.run, outcome }, 2));
      }
    }
    for (const action of ["start", "stop", "restart"] as const) {
      out.push(choice<Act>({ op: "server", action }, 2));
    }
    out.push(choice<Act>({ op: "podman", failCreate: true }));
    out.push(choice<Act>({ op: "podman", failCreate: false }));
    out.push(choice<Act>({ op: "stranger", bearer: "wrong" }));
    out.push(choice<Act>({ op: "stranger", bearer: "none" }));
    return out;
  },
  act(w, action) {
    if (w.state.liveBefore.step !== w.step) {
      w.state.liveBefore = { step: w.step, run: live(w.snapshots.agent)[0]?.run ?? null };
    }
    let call: Call;
    switch (action.op) {
      case "check":
        call = { as: "api", method: "POST", path: "/v1/checks", body: request(action) };
        break;
      case "exit":
        w.state.exitStep = w.step;
        call = { as: "exit", run: action.run, outcome: action.outcome };
        break;
      case "server":
        call = { as: "api", method: "POST", path: `/v1/server/${action.action}` };
        break;
      case "podman":
        call = { as: "fault", failCreate: action.failCreate };
        break;
      case "stranger":
        call = {
          as: "api",
          method: "POST",
          path: "/v1/checks",
          body: { kind: "compile" },
          bearer: action.bearer,
        };
        break;
    }
    w.hosts.agent.send(call);
  },
  reply(w, sent, raw) {
    return underRace(w.state.admitted, () => {
      const reply = raw as Reply;
      const call = sent.action as Call;
      assert(
        !JSON.stringify(reply.body).includes(w.apps.agent.agent.bearer),
        "no-bearer-in-reply",
        `a reply to ${JSON.stringify(call)} carries the machine bearer`,
      );
      if (call.as !== "api") return;
      if (call.bearer === "wrong" || call.bearer === "none") {
        expect({ status: reply.status, code: codeOf(reply) }, "bearer-required").toEqual({
          status: 401,
          code: "UNAUTHORIZED",
        });
        return;
      }
      if (call.path === "/v1/checks") {
        const body = call.body as { build?: string };
        if (body.build !== undefined && body.build.endsWith("-gone")) {
          expect({ status: reply.status, code: codeOf(reply) }, "missing-build").toEqual({
            status: 404,
            code: "BUILD_NOT_FOUND",
          });
          return;
        }
        assert(
          reply.status === 202 || (reply.status === 409 && codeOf(reply) === "BUSY"),
          "check-answer",
          `a check request was answered ${reply.status} ${JSON.stringify(reply.body)}`,
        );
        const runId = (reply.body as { run_id?: unknown } | null)?.run_id;
        if (reply.status === 202 && typeof runId === "string") w.state.admitted[runId] = sent.step;
        // A run ends only when the test ends its container: without that in
        // this step, a run seen before the request still holds the slot.
        if (reply.status === 202 && w.state.exitStep !== sent.step) {
          const before = w.state.liveBefore;
          assert(
            before.step !== sent.step || before.run === null,
            "busy-while-running",
            `a check was admitted while ${String(before.run)} was running`,
          );
        }
        return;
      }
      assert(
        reply.status === 200 || (reply.status === 409 && codeOf(reply) === "BUSY"),
        "server-answer",
        `${call.path} was answered ${reply.status} ${JSON.stringify(reply.body)}`,
      );
    });
  },
  check(w) {
    return underRace(w.state.admitted, () => {
      const snap = w.snapshots.agent;
      const running = live(snap);
      const containers = snap.podman.containers.filter(
        (container) => container.name.startsWith(CHECK_PREFIX) && container.state !== "exited",
      );
      assert(
        running.length <= 1 && containers.length <= 1,
        "one-check-at-a-time",
        `runs ${running.map((run) => run.run).join(", ")} and containers ${containers
          .map((container) => container.name)
          .join(", ")} are live at once`,
      );
      if (running.length === 0) {
        assert(
          !snap.locks.includes("check"),
          "check-lock-released",
          `no check runs, but the check lock is held (${snap.locks.join(", ")})`,
        );
      }
      for (const run of snap.runs) {
        const spec = SCENARIOS[run.scenario as Scenario];
        assert(
          spec !== undefined,
          "run-scenario-listed",
          `${run.run} has scenario ${String(run.scenario)}`,
        );
        expect(
          { run: run.run, kind: run.kind, timeout_seconds: run.timeout_seconds },
          "run-agrees-with-list",
        ).toEqual({ run: run.run, kind: spec.kind, timeout_seconds: spec.limit });
      }
      for (const check of snap.podman.checks) {
        const run = snap.runs.find((entry) => `${CHECK_PREFIX}${entry.run}` === check.name);
        assert(run !== undefined, "container-has-run", `${check.name} belongs to no recorded run`);
        const spec = SCENARIOS[run.scenario as Scenario];
        const create = check.create ?? {};
        const mount = (destination: string) =>
          create.mounts?.find((entry) => entry.destination === destination);
        const addons =
          run.build === null ? "<trial>/data/sources" : `<trial>/data/builds/${String(run.build)}`;
        expect(
          {
            image: create.image,
            command: create.command,
            privileged: create.privileged,
            ports: create.portmappings ?? [],
            network: create.netns?.nsmode,
            result: [mount("/result")?.source, mount("/result")?.options?.includes("ro")],
            addons: [
              mount("/addons/Stavka")?.source,
              mount("/addons/Stavka")?.options?.includes("ro"),
            ],
            game: (create.volumes ?? []).map((volume) => [
              volume.dest,
              volume.options?.includes("ro"),
            ]),
          },
          "container-spec",
        ).toEqual({
          image: "localhost/stavka/reforger-server:latest",
          command: ["check", String(run.scenario), "--timeout", String(spec.limit)],
          privileged: false,
          ports: [],
          network: spec.network === "outbound" ? "pasta" : "none",
          result: [`<trial>/data/agent/results/${run.run}`, false],
          addons: [addons, true],
          game: [["/reforger", true]],
        });
        if (!LIVE.has(String(run.status))) {
          assert(check.removed, "check-container-removed", `${check.name} outlived ${run.run}`);
          if (check.outcome !== null) {
            expect({ run: run.run, status: run.status }, "status-from-result").toEqual({
              run: run.run,
              status: RECORDED[check.outcome],
            });
          }
        }
      }
      for (const call of snap.podman.calls) {
        const isCheck = call.container?.startsWith(CHECK_PREFIX) ?? false;
        const allowed =
          call.op === "create"
            ? isCheck
            : call.op === "start"
              ? call.container === SERVER || (isCheck && call.stateBefore === "created")
              : call.op === "remove"
                ? isCheck && call.stateBefore !== "running"
                : call.container === SERVER;
        assert(
          allowed,
          "server-ops-spare-checks",
          `Podman ${call.op} of ${String(call.container)} while it was ${String(call.stateBefore)}`,
        );
      }
      assert(
        !w.apps.agent.agent.output.includes(w.apps.agent.agent.bearer),
        "no-bearer-in-log",
        "the agent wrote its machine bearer to its log",
      );
    });
  },
});
