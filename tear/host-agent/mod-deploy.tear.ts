// Pass 1. `pnpm mod:deploy` up to the install (`host/agent/README.md` "Builds
// and retention"): a build the agent can list and install is whole, whatever
// became of the upload, and has its record. The Host page offers every
// directory of `builds/` for install. The operator is at a developer machine, on
// the host itself, or where nothing says which machine the host is; `ssh` runs the remote command line here, and `rsync`
// copies the addon or stops after the first file. A build that the host left
// again for the one before is no success, though that one's bridge connected.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import {
  type Bench,
  benchVariables,
  type Desk,
  makeBench,
  RSYNC,
  sameTree,
  SSH,
} from "./support/scripts.ts";

const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));

/** The agent's CLI in its container: an install succeeds, or the host goes back to the build before. */
const PODMAN = `#!/usr/bin/env node
const [, , , command, build] = process.argv.slice(2);
const status = process.env.TEAR_INSTALL;
const server = { bridge: { state: "connected" } };
if (command === "install") console.log(JSON.stringify({ build, status, server, message: "went back" }));
`;

type Install = "connected" | "failed";
interface Act {
  readonly op: "deploy";
  readonly upload: "arrives" | "breaks";
  readonly install: Install;
  readonly desk: Desk;
}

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
        env: {
          ...benchVariables(bench, action.desk),
          TEAR_UPLOAD: action.upload,
          TEAR_INSTALL: action.install,
        },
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

const arrives = ({ upload, desk }: Act): boolean => upload === "arrives" && desk !== "nowhere";

export default test<Act, { arrived: number }, { desk: typeof desk }>({
  id: "host-mod-deploy",
  maxSteps: 3,
  hosts: { desk },
  state: () => ({ arrived: 0 }),
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "deploy",
      g.object({
        op: "deploy" as const,
        upload: g.element(["arrives", "breaks"] as const),
        install: g.element<Install>(["connected", "failed"]),
        desk: g.element<Desk>(["away", "on-the-host", "new-host", "nowhere"]),
      }) as never,
    ),
  ],
  act(w, action) {
    if (arrives(action)) w.state.arrived += 1;
    w.hosts.desk.send(action);
  },
  reply(_w, sent, raw) {
    const action = sent.action as Act;
    expect(raw, "deploy-says-how-it-ended").toEqual(
      arrives(action)
        ? { exit: action.install === "connected" ? 0 : 1, status: action.install }
        : { exit: 1, status: null },
    );
  },
  check(w) {
    const { builds } = w.snapshots.desk;
    expect(builds, "a-listed-build-is-whole").toEqual(
      Array.from({ length: w.state.arrived }, () => ({ whole: true, recorded: true })),
    );
  },
});
