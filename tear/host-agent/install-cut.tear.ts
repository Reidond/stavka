// Pass 1. An install that does not get to its end (`host/agent/README.md`
// "When the agent stops in the middle"): the agent's container is killed while
// it copies the build, and started again; or the disk takes the copy and then no
// record of it (`agent/` of "Data directory").
//
// - says-what-is-there: the build the status names is the one in `addons/`,
//   whole, and nothing else is left there: the server loads that directory at
//   its next start, whoever asks for it.
import { chmodSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { choice, type Choice, expect, host, knownBug, test } from "@anomaly/tear/mbt";

import { Agent, BUILDS } from "./support/agent.ts";

/** A host's first install, not recorded, stays in `addons/`: there is none to go back to. */
const ISSUE = "https://github.com/Reidond/stavka/issues/403";

/** The real addon has some hundred files, so its copy takes a while. */
const FILES = 300;

interface Act {
  readonly op: "install";
  readonly build: (typeof BUILDS)[number];
  /** What happens as soon as the copy has begun. */
  readonly cut: "killed" | "unrecorded" | null;
}

interface Snap {
  readonly says: string | null;
  /** What is in `addons/`: each directory with its build and how many files that has. */
  readonly there: Readonly<Record<string, readonly [string, number]>>;
}

const directory = (trial: Agent): string => join(trial.data, "addons");
const entries = (path: string): ReadonlyArray<string> =>
  existsSync(path) ? readdirSync(path) : [];

const agent = host<Agent, Act, number, Snap>({
  open: (ctx) => Agent.start(ctx.seed, { buildFiles: FILES }),
  async act(trial, action) {
    const before = entries(directory(trial)).length;
    const body = { build: action.build, wait_seconds: 0 };
    if (action.cut === null) {
      return (await trial.request("POST", "/v1/server/addon", { body })).status;
    }
    const asked = trial.request("POST", "/v1/server/addon", { body }).catch(() => null);
    const giveUp = Date.now() + 2000;
    while (entries(directory(trial)).length <= before && Date.now() < giveUp) {
      await new Promise((done) => setImmediate(done));
    }
    if (action.cut === "killed") {
      await trial.restart();
      await asked;
      return 0;
    }
    const records = join(trial.data, "agent");
    chmodSync(records, 0o555);
    await asked;
    chmodSync(records, 0o755);
    return 0;
  },
  async observe(trial) {
    const status = await trial.request("GET", "/v1/server");
    return {
      says: (status.body as { addon_build: string | null }).addon_build,
      there: Object.fromEntries(
        entries(directory(trial)).map((name) => {
          const project = join(directory(trial), name, "addon.gproj");
          return [
            name,
            [
              existsSync(project) ? readFileSync(project, "utf8").trim() : "unfinished",
              entries(join(directory(trial), name, "scripts")).length,
            ],
          ];
        }),
      ),
    };
  },
  close: (trial) => trial.close(),
});

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-install-cut",
  maxSteps: 4,
  hosts: { agent },
  choices: ({ snapshots }): Choice<Act>[] =>
    BUILDS.flatMap((build) => [
      choice<Act>({ op: "install", build, cut: "killed" }, 4),
      choice<Act>(
        { op: "install", build, cut: "unrecorded" },
        snapshots.agent.says === null ? 1 : 4,
      ),
      choice<Act>({ op: "install", build, cut: null }, 4),
    ]),
  act(w, action) {
    w.hosts.agent.send(action);
  },
  check(w) {
    const { says, there } = w.snapshots.agent;
    if (says === null && there["Stavka"] !== undefined) {
      knownBug("a-first-install-not-recorded-stays", { issue: ISSUE });
    }
    expect(there, "says-what-is-there").toEqual(says === null ? {} : { Stavka: [says, FILES] });
  },
});
