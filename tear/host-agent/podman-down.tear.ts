// Pass 1. A host whose Podman does not answer (`packages/host-api/README.md`,
// "Doctor never fails for a sick host"): the doctor still answers and says the
// host is not ok, and every endpoint that needs Podman says that it cannot
// reach it, until it is back.
//
// - doctor-tells: the report is ok while Podman answers, and names it as the
//   failed finding while it does not.
// - doctor-names-the-build: while Podman answers, the report says from which
//   commit the agent was built.
// - podman-unavailable: the server's endpoints answer 503 `PODMAN_UNAVAILABLE`
//   while Podman is down, and 200 again once it is up.
import { type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";

import { Agent, type Reply } from "./support/agent.ts";
import { AGENT_COMMIT } from "./support/fake-podman.ts";

type Act =
  | { readonly op: "podman"; readonly down: boolean }
  | { readonly op: "doctor" }
  | { readonly op: "server"; readonly ask: "status" | "start" | "stop" };

const agent = host<Agent, Act, Reply, null>({
  open: (ctx) => Agent.start(ctx.seed),
  async act(trial, action) {
    if (action.op === "podman") {
      trial.podman.down = action.down;
      return { status: 0, body: null };
    }
    if (action.op === "doctor") return trial.request("GET", "/v1/doctor");
    return action.ask === "status"
      ? trial.request("GET", "/v1/server")
      : trial.request("POST", `/v1/server/${action.ask}`);
  },
  observe: () => null,
  close: (trial) => trial.close(),
});

export default test<Act, { down: boolean }, { agent: typeof agent }>({
  id: "host-agent-podman-down",
  maxSteps: 10,
  hosts: { agent },
  state: () => ({ down: false }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "podman", down: !w.state.down }),
    choice<Act>({ op: "doctor" }, 2),
    choice<Act>({ op: "server", ask: "status" }),
    choice<Act>({ op: "server", ask: "start" }),
    choice<Act>({ op: "server", ask: "stop" }),
  ],
  act(w, action) {
    if (action.op === "podman") w.state.down = action.down;
    w.hosts.agent.send(action);
  },
  reply(w, sent, raw) {
    const action = sent.action as Act;
    const { status, body } = raw as Reply;
    if (action.op === "doctor") {
      const report = body as {
        ok?: unknown;
        findings?: ReadonlyArray<{ name: string; status: string; message: string }>;
      };
      const failed = report.findings?.filter((finding) => finding.status === "failed");
      expect(
        { status, ok: report.ok, failed: failed?.map((finding) => finding.name) },
        "doctor-tells",
      ).toEqual({ status: 200, ok: !w.state.down, failed: w.state.down ? ["podman"] : [] });
      if (!w.state.down) {
        const build = report.findings?.find((finding) => finding.name === "agent");
        const commit = /\bcommit ([0-9a-f]{12})\b/.exec(build?.message ?? "")?.[1];
        expect(commit, "doctor-names-the-build").toEqual(AGENT_COMMIT.slice(0, 12));
      }
    } else if (action.op === "server") {
      const { code = null } = body as { code?: string };
      expect({ status, code }, "podman-unavailable").toEqual(
        w.state.down ? { status: 503, code: "PODMAN_UNAVAILABLE" } : { status: 200, code: null },
      );
    }
  },
});
