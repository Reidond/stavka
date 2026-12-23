// Pass 1. `pnpm mod:deploy` up to the install (`host/agent/README.md` "Builds
// and retention"): a build the agent can list and install is whole, whatever
// became of the upload, and has its record. The Host page offers every
// directory of `builds/` for install. The operator is at a developer machine, on
// the host itself, or where nothing says which machine the host is; `ssh` runs the remote command line here, and `rsync`
// copies the addon or stops after the first file.
//
// - a-listed-build-is-whole: every build has all files of the addon as they
//   were, and a record that names the commit and says whether they are its own.
// - deploy-says-how-it-ended: a build that the host left again for the one
//   before is no success, though that one's bridge connected; nor is one whose
//   bridge stopped, or one that the agent did not install.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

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
import { REPOSITORY, taskPackage, write } from "../tasks/support/repository.ts";

/**
 * The agent's CLI in its container: an install succeeds, the host goes back to
 * the build before, the new build's bridge stops, or the agent refuses.
 */
const PODMAN = `#!/usr/bin/env node
const [, , , command, build] = process.argv.slice(2);
const ends = process.env.TEAR_INSTALL;
if (command !== "install") process.exit(0);
if (ends === "refused") {
  console.error('{"code":"BUSY","message":"server is held by restart"}');
  process.exit(1);
}
const [status, state, message] = {
  connected: ["connected", "connected", null],
  failed: ["failed", "connected", "went back"],
  stopped: ["installed", "stopped", "The bridge stopped after HTTP 401."],
}[ends];
console.log(JSON.stringify({ build, status, server: { bridge: { state } }, message }));
`;

type Install = "connected" | "failed" | "stopped" | "refused";
/** The status the task prints for it. */
const PRINTED: Record<Install, string> = {
  connected: "connected",
  failed: "failed",
  stopped: "installed",
  refused: "not_installed",
};
interface Act {
  readonly op: "deploy";
  /** The addon's sources: the commit's, or with a file that was changed or added since. */
  readonly tree: "commit" | "changed" | "added";
  readonly upload: "arrives" | "breaks";
  readonly install: Install;
  readonly desk: Desk;
}

interface Snap {
  /** What the agent can list: every directory of `builds/` that is a build id. */
  readonly builds: ReadonlyArray<Uploaded>;
}

interface Uploaded {
  readonly whole: boolean;
  /** Whether its record has the commit and the state of the tree it was uploaded from. */
  readonly recorded: boolean;
}

interface Trial {
  readonly bench: Bench;
  readonly root: string;
  /** What was there of each build when the deploy that made it ended. */
  readonly uploaded: Map<string, Uploaded>;
}

const ADDON = "mods/Stavka";

const git = (root: string, ...args: ReadonlyArray<string>): string => {
  const run = spawnSync(
    "git",
    ["-c", "user.name=tear", "-c", "user.email=tear@tear.test", ...args],
    {
      cwd: root,
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
      encoding: "utf8",
    },
  );
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
};

/** A repository with the task package, the host scripts and a small addon. */
const repository = (root: string): void => {
  taskPackage(root);
  cpSync(join(REPOSITORY, "host/bin"), join(root, "host/bin"), { recursive: true });
  write(root, ".gitignore", "node_modules\n/packages\n");
  write(root, `${ADDON}/addon.gproj`, "Stavka\n");
  write(root, `${ADDON}/scripts/Game/one.c`, "class One {}\n");
  git(root, "init", "--quiet");
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "first");
};

const BUILDS = join("home", "stavka", "agent", "builds");

/** What the agent can list: every directory of `builds/` that is a build id. */
const listed = (bench: Bench): ReadonlyArray<string> => {
  const builds = join(bench.dir, BUILDS);
  return existsSync(builds) ? readdirSync(builds).filter((name) => /^\w/.test(name)) : [];
};

const look = ({ bench, root }: Trial, build: string, dirty: boolean): Uploaded => {
  const file = join(bench.dir, BUILDS, ".meta", `${build}.json`);
  const record = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as { commit: unknown; dirty: unknown })
    : null;
  return {
    whole: sameTree(join(bench.dir, BUILDS, build), join(root, ADDON)),
    recorded: record?.commit === git(root, "rev-parse", "HEAD") && record.dirty === dirty,
  };
};

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const desk = host<Trial, Act, { readonly exit: number | null; readonly status: unknown }, Snap>({
  async open() {
    const bench = makeBench("tear-mod-deploy-", { ssh: SSH, rsync: RSYNC, podman: PODMAN });
    const root = join(bench.dir, "repository");
    repository(root);
    return { bench, root, uploaded: new Map() };
  },
  async act(trial, action) {
    const { bench, root } = trial;
    git(root, "checkout", "--quiet", "--", ADDON);
    git(root, "clean", "--quiet", "--force", "-d", "--", ADDON);
    if (action.tree === "changed") write(root, `${ADDON}/scripts/Game/one.c`, "class Two {}\n");
    if (action.tree === "added") write(root, `${ADDON}/scripts/Game/two.c`, "class Two {}\n");
    // A build id holds the time to the second.
    await sleep(1000 - (Date.now() % 1000));
    return new Promise((done, fail) => {
      const child = spawn("node", ["--import", "tsx", "src/cli.ts", "mod-deploy", "--wait", "0"], {
        cwd: join(root, "tools", "tasks"),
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
      child.once("close", (exit) => {
        for (const build of listed(bench)) {
          if (trial.uploaded.has(build)) continue;
          trial.uploaded.set(build, look(trial, build, action.tree !== "commit"));
        }
        done({
          exit,
          status: stdout === "" ? null : (JSON.parse(stdout) as { status: unknown }).status,
        });
      });
    });
  },
  observe: async ({ bench, uploaded }) => ({
    builds: listed(bench).flatMap((build) => uploaded.get(build) ?? []),
  }),
  close: async ({ bench }) => rmSync(bench.dir, { recursive: true, force: true }),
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
        tree: g.element(["commit", "changed", "added"] as const),
        install: g.element<Install>(["connected", "failed", "stopped", "refused"]),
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
        ? { exit: action.install === "connected" ? 0 : 1, status: PRINTED[action.install] }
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
