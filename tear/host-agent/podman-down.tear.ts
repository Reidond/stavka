// Pass 1. A host whose Podman does not answer (`packages/host-api/README.md`,
// "Doctor never fails for a sick host"): the doctor still answers and says the
// host is not ok, and every endpoint that needs Podman says that it cannot
// reach it, until it is back. Its service refuses the connection, or takes the
// request and says nothing: then it has the 20 s of `host/agent/README.md`, and
// no less, which pass on a clock the model moves.
//
// - doctor-tells: the report is ok while Podman answers, and names it as the
//   failed finding while it does not.
// - doctor-names-the-build: while Podman answers, the report says from which
//   commit the agent was built.
// - podman-unavailable: the server's endpoints answer 503 `PODMAN_UNAVAILABLE`
//   while Podman is down or silent, and 200 again once it is up.
import { connect } from "node:net";

import { type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";

import { movableClock } from "../support/clock.ts";
import { Agent, type Reply } from "./support/agent.ts";
import { AGENT_COMMIT } from "./support/fake-podman.ts";

type Podman = "up" | "down" | "silent";
type Act =
  | { readonly op: "podman"; readonly is: Podman }
  | { readonly op: "doctor" }
  | { readonly op: "server"; readonly ask: "status" | "start" | "stop" };

const clock = movableClock(true);

/** Time passes in the agent; its timers go off when something wakes it, such as this caller. */
const pass = async (trial: Agent, seconds: number): Promise<void> => {
  clock.forward(seconds);
  const caller = connect(Number(new URL(trial.url).port), "127.0.0.1", () => caller.destroy());
  await new Promise((done) => caller.once("close", done));
};

/**
 * The agent's answer. Whenever it waits for a silent Podman, 18 s pass, after which it must still
 * be waiting, and then more than the rest of the 20.
 */
const answered = async (trial: Agent, asked: Promise<Reply>): Promise<Reply> => {
  let reply: Reply | null = null;
  const answer = asked.then((said) => (reply = said));
  let waits = trial.podman.unanswered;
  const giveUp = Date.now() + 5_000;
  while (trial.podman.silent && reply === null && Date.now() < giveUp) {
    if (trial.podman.unanswered > waits) {
      waits = trial.podman.unanswered;
      await pass(trial, 18);
      // Refused without Podman: by then an agent that has given up has said so.
      for (let turn = 0; turn < 3; turn += 1) {
        await trial.request("GET", "/v1/server", { bearer: "none" });
      }
      if (reply !== null) return { status: 0, body: { code: "GAVE_UP_EARLY" } };
      await pass(trial, 3);
    }
    await new Promise((done) => setTimeout(done, 5));
  }
  if (trial.podman.silent && reply === null) return { status: 0, body: {} };
  return answer;
};

const agent = host<Agent, Act, Reply, null>({
  open: (ctx) => Agent.start(ctx.seed, { env: clock.env }),
  async act(trial, action) {
    if (action.op === "podman") {
      trial.podman.down = action.is === "down";
      trial.podman.silent = action.is === "silent";
      return { status: 0, body: null };
    }
    if (action.op === "doctor") return answered(trial, trial.request("GET", "/v1/doctor"));
    return answered(
      trial,
      action.ask === "status"
        ? trial.request("GET", "/v1/server")
        : trial.request("POST", `/v1/server/${action.ask}`),
    );
  },
  observe: () => null,
  close: (trial) => trial.close(),
});

export default test<Act, { podman: Podman }, { agent: typeof agent }>({
  id: "host-agent-podman-down",
  maxSteps: 10,
  hosts: { agent },
  state: () => ({ podman: "up" }),
  choices: (w): Choice<Act>[] => [
    ...(["up", "down", "silent"] as const)
      .filter((is) => is !== w.state.podman)
      .map((is) => choice<Act>({ op: "podman", is })),
    choice<Act>({ op: "doctor" }, 2),
    choice<Act>({ op: "server", ask: "status" }),
    choice<Act>({ op: "server", ask: "start" }),
    choice<Act>({ op: "server", ask: "stop" }),
  ],
  act(w, action) {
    if (action.op === "podman") w.state.podman = action.is;
    w.hosts.agent.send(action);
  },
  reply(w, sent, raw) {
    const action = sent.action as Act;
    const { status, body } = raw as Reply;
    const up = w.state.podman === "up";
    if (action.op === "doctor") {
      const report = body as {
        ok?: unknown;
        findings?: ReadonlyArray<{ name: string; status: string; message: string }>;
      };
      const failed = report.findings?.filter((finding) => finding.status === "failed");
      expect(
        { status, ok: report.ok, failed: failed?.map((finding) => finding.name) },
        "doctor-tells",
      ).toEqual({ status: 200, ok: up, failed: up ? [] : ["podman"] });
      if (up) {
        const build = report.findings?.find((finding) => finding.name === "agent");
        const commit = /\bcommit ([0-9a-f]{12})\b/.exec(build?.message ?? "")?.[1];
        expect(commit, "doctor-names-the-build").toEqual(AGENT_COMMIT.slice(0, 12));
      }
    } else if (action.op === "server") {
      const { code = null } = body as { code?: string };
      expect({ status, code }, "podman-unavailable").toEqual(
        up ? { status: 200, code: null } : { status: 503, code: "PODMAN_UNAVAILABLE" },
      );
    }
  },
});
