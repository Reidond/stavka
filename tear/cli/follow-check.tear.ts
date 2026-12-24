// Pass 1. `stavka host check` waits for a check on the game host
// (`apps/cli/README.md`, "Following"), against the built app and host agent:
// while the check runs it keeps waiting, also when the network between it and
// the deployment is gone for a while, and what it prints and exits with is how
// the check ended, never how the network did.
import { assert, choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { Agent } from "../host-agent/support/agent.ts";
import { type Stack, stavka } from "../support/stack.ts";
import { Follow, LIMIT_MS, type Link } from "../support/stavka-follow.ts";

type Outcome = "passed" | "failed";

type Act =
  | { readonly op: "link"; readonly link: Link }
  /** The check container ends. */
  | { readonly op: "finish"; readonly outcome: Outcome };

interface Trial {
  readonly stack: Stack;
  readonly agent: Agent;
  readonly follow: Follow;
}

interface Snap {
  readonly exit: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const check = host<Trial, Act, null, Snap>({
  async open(ctx) {
    const stack = await stavka();
    const agent = await Agent.start(ctx.seed, { bearer: stack.info.hostBearer });
    await stack.hostAgentAt(agent.url);
    const follow = await Follow.start(stack, ["host", "check", "smoke", "--json"]);
    const deadline = Date.now() + LIMIT_MS;
    while (agent.podman.runningChecks().length === 0 && follow.exit === null) {
      if (Date.now() > deadline) break;
      await sleep(50);
    }
    return { stack, agent, follow };
  },
  async act(trial, action) {
    if (action.op === "link") trial.follow.setLink(action.link);
    if (action.op === "finish") {
      for (const name of trial.agent.podman.runningChecks()) {
        trial.agent.podman.exitCheck(name, action.outcome);
      }
    }
    return null;
  },
  // Once the check has ended, the command ends by itself.
  settle: (trial) =>
    trial.follow.settle(async () => ({
      caughtUp: trial.agent.podman.runningChecks().length > 0,
      // The app learns of the end from the host, later than the test.
      state: null,
    })),
  observe: async ({ follow }) => ({
    exit: follow.exit,
    stdout: follow.stdout,
    stderr: follow.stderr,
  }),
  async close(trial) {
    await trial.follow.close();
    await trial.stack.hostAgentAt(null);
    await trial.agent.close();
  },
});

/** What the test did; the command cannot say. */
interface State {
  link: Link;
  ended: Outcome | null;
}

export default test<Act, State, { check: typeof check }>({
  id: "cli-follow-check",
  maxSteps: 5,
  hosts: { check },
  state: () => ({ link: "up", ended: null }),
  choices(w): Choice<Act>[] {
    const { link, ended } = w.state;
    const mend = choice<Act>({ op: "link", link: "up" }, 2);
    if (ended !== null) return link === "up" ? [] : [mend];
    return [
      ...(link === "up"
        ? [
            choice<Act>({ op: "link", link: "reset" }, 2),
            choice<Act>({ op: "link", link: "bad-gateway" }, 2),
          ]
        : [mend]),
      choice<Act>({ op: "finish", outcome: "passed" }),
      choice<Act>({ op: "finish", outcome: "failed" }),
    ];
  },
  act(w, action) {
    if (action.op === "link") w.state.link = action.link;
    if (action.op === "finish") w.state.ended = action.outcome;
    w.hosts.check.send(action);
  },
  check(w) {
    const { exit, stdout, stderr } = w.snapshots.check;
    const { link, ended } = w.state;
    if (ended === null || link !== "up") {
      assert(exit === null, "keeps-waiting", `exit ${String(exit)}: ${stderr.slice(-300)}`);
      expect(stdout, "no-answer-yet").toEqual("");
      return;
    }
    expect(exit, "exits-as-the-check-ended").toEqual(ended === "passed" ? 0 : 1);
    expect((JSON.parse(stdout) as { status: unknown }).status, "prints-the-result").toEqual(ended);
  },
});
