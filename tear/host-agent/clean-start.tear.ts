// Pass 1. What the agent clears away as it starts when a part of that fails
// (`host/agent/README.md`, "When the agent stops in the middle"): it was killed
// during an install or a check, and now the records of the checks cannot be
// written, as on a full disk, or the record of the installed build cannot be
// read.
//
// - nothing-stays-locked: the locks of the process before are gone all the
//   same, so the owner's next operation is let in.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { choice, type Choice, expect, host, knownBug, test } from "@anomaly/tear/mbt";

import { Agent, BUILDS } from "./support/agent.ts";

/** No issue could be filed: GitHub's sign-in was away on 2026-12-24. The fix follows on this branch. */
const ISSUE = "not filed (branch host/install-falls-back)";

type Broken = "nothing" | "check records" | "installed build";
interface Act {
  readonly op: "killed";
  readonly during: "install" | "check";
  readonly broken: Broken;
}

interface Snap {
  readonly locks: ReadonlyArray<string>;
  /** What the owner's restart of the server was answered. */
  readonly restart: number | null;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const kill = async (trial: Agent, { during, broken }: Act): Promise<number> => {
  const data = join(trial.data, "agent");
  if (during === "install") {
    trial.podman.hold("restart");
    const body = { build: BUILDS[0], wait_seconds: 0 };
    await trial.request("POST", "/v1/server/addon/start", { body });
    while (trial.podman.waitingHeld === 0) await sleep(5);
  } else {
    await trial.request("POST", "/v1/checks", { body: { kind: "compile" } });
    while (trial.podman.runningChecks().length === 0) await sleep(5);
  }
  await trial.kill();
  trial.podman.release();
  const runs = join(data, "runs");
  mkdirSync(runs, { recursive: true });
  if (broken === "check records") chmodSync(runs, 0o555);
  if (broken === "installed build") {
    // As the kill leaves them between the swap of the addon and its record.
    mkdirSync(join(trial.data, "addons", "Stavka"), { recursive: true });
    mkdirSync(join(trial.data, "addons", "Stavka.previous"), { recursive: true });
    writeFileSync(join(data, "state.json"), "");
  }
  try {
    await trial.restart();
    return (await trial.request("POST", "/v1/server/restart")).status;
  } finally {
    chmodSync(runs, 0o755);
    if (existsSync(join(data, "state.json")) && broken === "installed build") {
      writeFileSync(join(data, "state.json"), JSON.stringify({ addon_build: null }));
    }
  }
};

const agent = host<Agent & { answered?: number }, Act, null, Snap>({
  open: (ctx) => Agent.start(ctx.seed),
  async act(trial, action) {
    trial.answered = await kill(trial, action);
    return null;
  },
  async observe(trial) {
    const doctor = await trial.request("GET", "/v1/doctor");
    const { locks } = doctor.body as { locks: ReadonlyArray<{ name: string }> };
    return { locks: locks.map(({ name }) => name), restart: trial.answered ?? null };
  },
  close: (trial) => trial.close(),
});

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-clean-start",
  maxSteps: 3,
  hosts: { agent },
  choices: (): Choice<Act>[] =>
    (["install", "check"] as const).flatMap((during) =>
      (["nothing", "check records", "installed build"] as const).map((broken) =>
        choice<Act>({ op: "killed", during, broken }),
      ),
    ),
  act(w, action) {
    w.hosts.agent.send(action);
  },
  check(w) {
    const { locks, restart } = w.snapshots.agent;
    if (locks.length > 0) knownBug("one-failed-step-keeps-the-locks", { issue: ISSUE });
    expect({ locks, busy: restart === 409 }, "nothing-stays-locked").toEqual({
      locks: [],
      busy: false,
    });
  },
});
