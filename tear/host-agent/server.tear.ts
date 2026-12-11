// Pass 1. The game server's operations on the host agent (`host/agent/README.md`
// "Installing without holding a request open", "Builds and retention";
// `packages/host-api/README.md`): start, stop, restart and installs through the
// API and the CLI, which share one `server` lock, with a check running on an
// uploaded build while builds are pruned. Podman is the stand-in on the API
// socket; `STAVKA_KEEP_BUILDS=1` makes every install prune.
import { assert, choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { BUILDS, codeOf, type Reply } from "./support/agent.ts";
import { SERVER } from "./support/fake-podman.ts";
import { agentHost, type Call, type Snap } from "./support/host.ts";
import { TEMP_COLLISION, TEMP_COLLISION_ISSUE } from "../support/known-bugs.ts";
import { underRace } from "./support/race.ts";

type Build = (typeof BUILDS)[number];

type Act =
  | {
      readonly op: "lifecycle";
      readonly via: "api" | "cli";
      readonly action: "start" | "stop" | "restart";
    }
  | { readonly op: "install"; readonly via: "api" | "cli"; readonly build: Build | "missing" }
  /** A check on the oldest upload, the build retention removes first. */
  | { readonly op: "check" }
  | { readonly op: "exit"; readonly run: string };

/**
 * Only what the agent cannot tell: which requests of a step were admitted, and
 * how many server operations each step sent.
 */
interface State {
  admittedServerOps: Record<string, number>;
  serverOpsByStep: Record<string, number>;
  /**
   * What a start, stop or restart of a round of two answered: judged at quiet,
   * once both replies are in and it is known whether both were admitted.
   */
  lifecycle: { step: number; answers: Array<{ op: string; state: unknown }> };
}

const MISSING = "b-20261130T100000-gone";
const LIVE = new Set(["queued", "running"]);
const agent = agentHost({ env: { STAVKA_KEEP_BUILDS: "1" } });

const live = (snap: Snap) => snap.runs.filter((run) => LIVE.has(String(run.status)));

const toCall = (action: Act): Call => {
  switch (action.op) {
    case "lifecycle":
      return action.via === "api"
        ? { as: "api", method: "POST", path: `/v1/server/${action.action}` }
        : { as: "cli", args: [action.action] };
    case "install": {
      const build = action.build === "missing" ? MISSING : action.build;
      return action.via === "api"
        ? {
            as: "api",
            method: "POST",
            path: "/v1/server/addon/start",
            body: { build, wait_seconds: 0 },
          }
        : { as: "cli", args: ["install", build, "--wait", "0"] };
    }
    case "check":
      return {
        as: "api",
        method: "POST",
        path: "/v1/checks",
        body: { kind: "smoke", scenario: "smoke", build: BUILDS[0] },
      };
    case "exit":
      return { as: "exit", run: action.run, outcome: "passed" };
  }
};

/** The server operation a call is, for the lock: `null` for one that does not take it. */
const serverOp = (call: Call): boolean =>
  (call.as === "api" && call.path.startsWith("/v1/server/")) ||
  (call.as === "cli" && ["start", "stop", "restart", "install"].includes(call.args[0] ?? ""));

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-server",
  maxSteps: 10,
  concurrency: 2,
  hosts: { agent },
  state: () => ({
    admittedServerOps: {},
    serverOpsByStep: {},
    lifecycle: { step: -1, answers: [] },
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [];
    for (const action of ["start", "stop", "restart"] as const) {
      out.push(choice<Act>({ op: "lifecycle", via: "api", action }, 2));
    }
    out.push(choice<Act>({ op: "lifecycle", via: "cli", action: "restart" }));
    for (const build of [...BUILDS, "missing"] as const) {
      out.push(choice<Act>({ op: "install", via: "api", build }, 2));
    }
    out.push(choice<Act>({ op: "install", via: "cli", build: BUILDS[1] }));
    const running = live(w.snapshots.agent);
    if (running.length === 0) out.push(choice<Act>({ op: "check" }, 2));
    for (const run of running) out.push(choice<Act>({ op: "exit", run: run.run }, 2));
    return out;
  },
  act(w, action) {
    if (w.state.lifecycle.step !== w.step) w.state.lifecycle = { step: w.step, answers: [] };
    const call = toCall(action);
    if (serverOp(call)) {
      w.state.serverOpsByStep[w.step] = (w.state.serverOpsByStep[w.step] ?? 0) + 1;
    }
    w.hosts.agent.send(call);
  },
  reply(w, sent, raw) {
    return underRace(w.state.admittedServerOps, () => {
      const reply = raw as Reply;
      const call = sent.action as Call;
      assert(
        !JSON.stringify(reply.body).includes(w.apps.agent.agent.bearer),
        "no-bearer-in-reply",
        `a reply to ${JSON.stringify(call)} carries the machine bearer`,
      );
      if (call.as === "exit" || call.as === "fault" || call.as === "wait" || !serverOp(call))
        return;
      // Recorded before anything is judged, so that a failure the race caused is known as such.
      if (reply.status === 0 || reply.status === 200 || reply.status === 202) {
        w.state.admittedServerOps[sent.id] = sent.step;
      }
      if (
        reply.status === 500 &&
        codeOf(reply) === "INTERNAL" &&
        (w.state.serverOpsByStep[sent.step] ?? 0) > 1
      ) {
        // Two operations of one round both got past the lock and wrote one file at once.
        knownBug(TEMP_COLLISION, { issue: TEMP_COLLISION_ISSUE });
      }
      if (call.as === "api") {
        const build = (call.body as { build?: string } | undefined)?.build;
        if (build === MISSING) {
          // The README names both refusals and no order between them.
          assert(
            (reply.status === 404 && codeOf(reply) === "BUILD_NOT_FOUND") ||
              (reply.status === 409 && codeOf(reply) === "BUSY"),
            "missing-build",
            `installing a build that was never uploaded was answered ${reply.status} ${JSON.stringify(reply.body)}`,
          );
          return;
        }
        if (reply.status === 404 && build !== undefined) {
          // Retention removed it at an earlier install; builds only ever go away.
          assert(
            !w.snapshots.agent.builds.includes(build),
            "build-not-found-means-gone",
            `${build} is listed, but installing it was answered 404 ${JSON.stringify(reply.body)}`,
          );
          return;
        }
        assert(
          [200, 202].includes(reply.status) || (reply.status === 409 && codeOf(reply) === "BUSY"),
          "server-answer",
          `${call.path} was answered ${reply.status} ${JSON.stringify(reply.body)}`,
        );
        if (call.path !== "/v1/server/addon/start" && reply.status === 200) {
          const state = (reply.body as { state?: unknown }).state;
          w.state.lifecycle.answers.push({ op: call.path, state });
        }
      } else {
        // The CLI prints one JSON document and exits 0, or names its error on stderr.
        assert(
          reply.status === 0 || reply.status === 1,
          "cli-exit",
          `host-agent ${call.args.join(" ")} exited ${reply.status}`,
        );
      }
    });
  },
  check(w) {
    return underRace(w.state.admittedServerOps, () => {
      const snap = w.snapshots.agent;
      // A stop answers the stopped server, a start or restart the running one.
      for (const answer of w.state.lifecycle.answers) {
        expect(answer, "lifecycle-result").toEqual({
          op: answer.op,
          state: answer.op.endsWith("/stop") ? "stopped" : "running",
        });
      }
      const install = snap.install as { status?: unknown; build?: unknown } | null;
      assert(
        install === null || install.status !== "running",
        "install-ends",
        `the install of ${String(install?.build)} is still running at quiet`,
      );
      assert(
        !snap.locks.includes("server"),
        "server-lock-released",
        `no server operation runs, but the server lock is held (${snap.locks.join(", ")})`,
      );
      if (install !== null && install.status !== "failed") {
        expect(snap.server.addon_build, "installed-build-recorded").toEqual(install.build);
      }
      const protectedBuilds = [
        ...(typeof snap.server.addon_build === "string" ? [snap.server.addon_build] : []),
        ...live(snap).flatMap((run) => (typeof run.build === "string" ? [run.build] : [])),
      ];
      for (const build of protectedBuilds) {
        assert(
          snap.builds.includes(build),
          "protected-builds-kept",
          `${build} is installed or under a running check, but was pruned`,
        );
      }
      const overlapped = snap.podman.calls.filter(
        (call) => call.container === SERVER && call.overlapped,
      );
      assert(
        overlapped.length === 0,
        "server-ops-exclusive",
        `Podman ${overlapped.map((call) => call.op).join(", ")} of ${SERVER} began while another was running`,
      );
      assert(
        !w.apps.agent.agent.output.includes(w.apps.agent.agent.bearer),
        "no-bearer-in-log",
        "the agent wrote its machine bearer to its log",
      );
    });
  },
});
