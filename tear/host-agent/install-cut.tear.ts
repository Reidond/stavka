// Pass 1. An install the agent does not live to finish (`host/agent/README.md`
// "When the agent stops in the middle"): its container is killed while it
// copies the build, and started again.
//
// - says-what-is-there: the build the status names is the one in `addons/`,
//   whole, and nothing else is left there: the server loads that directory at
//   its next start, whoever asks for it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { Agent, BUILDS } from "./support/agent.ts";

/** The real addon has some hundred files, so its copy takes a while. */
const FILES = 300;

interface Act {
  readonly op: "install";
  readonly build: (typeof BUILDS)[number];
  /** Whether the agent is killed as soon as the copy has begun. */
  readonly cut: boolean;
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
    if (!action.cut) return (await trial.request("POST", "/v1/server/addon", { body })).status;
    const asked = trial.request("POST", "/v1/server/addon", { body }).catch(() => null);
    const giveUp = Date.now() + 2000;
    while (entries(directory(trial)).length <= before && Date.now() < giveUp) {
      await new Promise((done) => setImmediate(done));
    }
    await trial.restart();
    await asked;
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
  choices: (): Choice<Act>[] =>
    BUILDS.flatMap((build) => [
      choice<Act>({ op: "install", build, cut: true }, 2),
      choice<Act>({ op: "install", build, cut: false }),
    ]),
  act(w, action) {
    w.hosts.agent.send(action);
  },
  check(w) {
    const { says, there } = w.snapshots.agent;
    expect(there, "says-what-is-there").toEqual(says === null ? {} : { Stavka: [says, FILES] });
  },
});
