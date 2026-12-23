// Pass 1. `pnpm mod:deploy` up to the install (`host/agent/README.md` "Builds
// and retention"): a build the agent can list and install is whole, whatever
// became of the upload, and has its record. The Host page offers every
// directory of `builds/` for install. `ssh` runs the remote command line here,
// and `rsync` copies the addon or loses the link after the first file.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { choice, type Choice, expect, host, knownBug, test } from "@anomaly/tear/mbt";

import { type Bench, benchVariables, makeBench, sameTree, SSH } from "./support/scripts.ts";

const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));

const RSYNC = `#!/usr/bin/env node
const { cpSync, mkdirSync } = require("node:fs");
const [from, to] = process.argv.slice(-2);
const target = process.env.HOME + "/" + to.slice(to.indexOf(":") + 1);
if (process.env.TEAR_UPLOAD === "breaks") {
  mkdirSync(target, { recursive: true });
  cpSync(from + "addon.gproj", target + "addon.gproj");
  process.exit(12);
}
cpSync(from, target, { recursive: true });
`;

/** The agent's CLI in its container: every install succeeds. */
const PODMAN = `#!/usr/bin/env node
const [, , , command, build] = process.argv.slice(2);
if (command === "install") console.log(JSON.stringify({ build, status: "connected" }));
`;

type Act = { readonly op: "deploy"; readonly upload: "arrives" | "breaks" };

interface Snap {
  /** What the agent can list: every directory of `builds/` that is a build id. */
  readonly builds: ReadonlyArray<{ readonly whole: boolean; readonly recorded: boolean }>;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const desk = host<Bench, Act, { readonly exit: number | null; readonly status: unknown }, Snap>({
  open: async () => makeBench("tear-deploy-", { ssh: SSH, rsync: RSYNC, podman: PODMAN }),
  async act(bench, action) {
    // A build id holds the time to the second.
    await sleep(1000 - (Date.now() % 1000));
    return new Promise((done, fail) => {
      const child = spawn("node", ["--import", "tsx", "src/cli.ts", "mod-deploy", "--wait", "0"], {
        cwd: join(REPOSITORY, "tools", "tasks"),
        env: { ...benchVariables(bench), TEAR_UPLOAD: action.upload },
        stdio: ["ignore", "pipe", "ignore"],
      });
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
      child.once("error", fail);
      child.once("close", (exit) =>
        done({
          exit,
          status: stdout === "" ? null : (JSON.parse(stdout) as { status: unknown }).status,
        }),
      );
    });
  },
  async observe(bench) {
    const builds = join(bench.dir, "home", "stavka", "agent", "builds");
    const names = existsSync(builds) ? readdirSync(builds).filter((name) => /^\w/.test(name)) : [];
    return {
      builds: names.sort().map((name) => ({
        whole: sameTree(join(builds, name), join(REPOSITORY, "mods", "Stavka")),
        recorded: existsSync(join(builds, ".meta", `${name}.json`)),
      })),
    };
  },
  close: async (bench) => rmSync(bench.dir, { recursive: true, force: true }),
});

export default test<Act, { arrived: number }, { desk: typeof desk }>({
  id: "host-mod-deploy",
  maxSteps: 3,
  hosts: { desk },
  state: () => ({ arrived: 0 }),
  choices: (): Choice<Act>[] => [
    choice<Act>({ op: "deploy", upload: "arrives" }),
    choice<Act>({ op: "deploy", upload: "breaks" }),
  ],
  act(w, action) {
    if (action.upload === "arrives") w.state.arrived += 1;
    w.hosts.desk.send(action);
  },
  reply(_w, sent, raw) {
    const arrives = (sent.action as Act).upload === "arrives";
    expect(raw, "deploy-says-how-it-ended").toEqual(
      arrives ? { exit: 0, status: "connected" } : { exit: 1, status: null },
    );
  },
  check(w) {
    const { builds } = w.snapshots.desk;
    if (builds.some((build) => !build.whole)) {
      knownBug("a-listed-build-is-whole", {
        issue: "https://github.com/Reidond/stavka/issues/196",
      });
    }
    expect(builds, "a-listed-build-is-whole").toEqual(
      Array.from({ length: w.state.arrived }, () => ({ whole: true, recorded: true })),
    );
  },
});
