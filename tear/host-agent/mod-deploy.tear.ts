// Pass 1. `pnpm mod:deploy` up to the install (`host/agent/README.md` "Builds
// and retention"): a build the agent can list and install is whole, whatever
// became of the upload, and has its record. The Host page offers every
// directory of `builds/` for install. The operator is at a developer machine, on
// the host itself, or where nothing says which machine the host is; `ssh` runs the remote command line here, and `rsync`
// copies the addon or stops after the first file.
//
// - a-listed-build-is-whole: every build has all files of the addon as they
//   were, without the index that Workbench left there and Git ignores, and a record that names the commit and says whether they are its own.
// - deploy-says-how-it-ended: a build that the host left again for the one
//   before is no success, though that one's bridge connected; nor is one whose
//   bridge stopped, or one that the agent did not install; nor one that is
//   installed and whose bridge did not connect, with the server up or not. When
//   the link breaks during the wait, or the agent stops looking, it tells what
//   the agent's record and the server say of the build, and else that nobody
//   knows and how to look: never that the build is not installed.
// - deploy-says-before-it-starts: before the upload it says when the server's
//   bridge is not connected now, because the agent then goes back from no
//   build whose bridge stays silent; that the install starts a server that is
//   down; and it names a commit that is not on `origin/main`.
// - nobody-is-dropped-without-a-word: with somebody on the server it deploys
//   only when told `--yes`, and then says how many are dropped; a number the
//   agent does not know is said.
// - uncommitted-sources-are-refused: an addon with a file changed or added
//   since the commit is not deployed, and the refusal names the file; only
//   `DEPLOY_ALLOW_DIRTY=true` deploys it, with a warning.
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
  SSH,
  treeOf,
} from "./support/scripts.ts";
import { REPOSITORY, taskPackage, write } from "../tasks/support/repository.ts";

/**
 * The agent's CLI in its container. `status` says what the server runs before
 * the install (`TEAR_BEFORE`): its bridge is connected, it is still connecting,
 * or the server is down; and how many play (`TEAR_PLAYERS`). An install
 * succeeds, the host goes back to the build before, the new build's bridge
 * stops, it stays silent, the server does not stay up on the build, or the
 * agent refuses. Or the command ends with nothing to say (`cut-*`, `looks-away`):
 * the link broke and the install goes on, connected, went back, or cannot be
 * asked about; or one look at the server failed, and the agent's record says
 * `failed` though the server runs the build. The record and the server after
 * the install are in a file.
 */
const PODMAN = `#!/usr/bin/env node
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const [, , , command, build] = process.argv.slice(2);
const ends = process.env.TEAR_INSTALL;
const before = process.env.TEAR_BEFORE;
const file = process.env.TEAR_AFTER;
const after = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
const server = (up, bridge) => ({
  state: up ? "running" : "stopped", container: "reforger-server",
  addon_build: "b-20261201T000000-0123456789ab", bridge: up ? { state: bridge } : null,
  player_count: up ? JSON.parse(process.env.TEAR_PLAYERS) : null,
});
if (after === "gone") process.exit(255);
if (command === "status") {
  console.log(JSON.stringify(after === null ? server(before !== "down", before) : after.server));
}
if (command === "install-state") console.log(JSON.stringify({ install: after === null ? null : after.install }));
if (command !== "install") process.exit(0);
const cut = {
  "cut-running": ["running", build, "connecting", null],
  "cut-connected": ["connected", build, "connected", null],
  "cut-went-back": ["failed", null, "connected", "went back"],
  "looks-away": ["failed", build, "connecting", "the agent cannot reach the Podman API socket"],
}[ends];
if (cut !== undefined || ends === "cut-off") {
  const [status, runs, state, message] = cut ?? [];
  const now = server(true, state);
  writeFileSync(file, JSON.stringify(cut === undefined ? "gone" : {
    install: { build, status, message },
    server: { ...now, addon_build: runs ?? now.addon_build },
  }));
  process.exit(ends === "looks-away" ? 1 : 255);
}
if (ends === "refused") {
  console.error('{"code":"BUSY","message":"server is held by restart"}');
  process.exit(1);
}
const [status, state, message] = {
  connected: ["connected", "connected", null],
  failed: ["failed", "connected", "went back"],
  stopped: ["installed", "stopped", "The bridge stopped after HTTP 401."],
  silent: ["installed", "connecting", null],
  down: ["installed", null, "The game server did not stay up after the restart: it is stopped. Read the server log."],
}[ends];
console.log(JSON.stringify({ build, status, server: { ...server(state !== null, state), addon_build: build }, message }));
`;

type Install =
  | "connected"
  | "failed"
  | "stopped"
  | "silent"
  | "down"
  | "refused"
  | "cut-running"
  | "cut-connected"
  | "cut-went-back"
  | "cut-off"
  | "looks-away";
/** The status the task prints for it. */
const PRINTED: Record<Install, string> = {
  connected: "connected",
  failed: "failed",
  stopped: "installed",
  silent: "installed",
  down: "installed",
  refused: "not_installed",
  "cut-running": "not_known",
  "cut-connected": "connected",
  "cut-went-back": "failed",
  "cut-off": "not_known",
  "looks-away": "not_known",
};
/** What the server runs when the task begins. */
type Before = "connected" | "connecting" | "down";
/** How many play on a server that is up; `null`: the agent does not know. */
type Players = 0 | 1 | 7 | null;
interface Act {
  readonly op: "deploy";
  /** The addon's sources: the commit's, or with a file that was changed or added since. */
  readonly tree: "commit" | "changed" | "added";
  /** `DEPLOY_ALLOW_DIRTY=true`. */
  readonly allowed: boolean;
  readonly upload: "arrives" | "breaks";
  readonly install: Install;
  readonly before: Before;
  readonly players: Players;
  /** `--yes`. */
  readonly yes: boolean;
  /** The commit deployed: `origin/main` as the checkout has it, or one after it. */
  readonly commit: "merged" | "ahead";
  readonly desk: Desk;
}

interface Ended {
  readonly exit: number | null;
  readonly status: unknown;
  /** What standard error said before the upload began. */
  readonly said: {
    readonly noWayBack: boolean;
    readonly starts: boolean;
    readonly unmerged: boolean;
  };
  /** What it said of the people on the server before the upload began. */
  readonly players: "unknown" | `${number} ${"refused" | "dropped"}` | null;
  /** Whether it named the command that tells what became of the install. */
  readonly look: boolean;
  /** What it said of sources that are not the commit's. */
  readonly uncommitted: "refused" | "warned" | null;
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
/** What Workbench writes beside the sources. */
const INDEX = "resourceDatabase.rdb";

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
  write(root, ".gitignore", "*.rdb\nnode_modules\n/packages\n");
  write(root, `${ADDON}/addon.gproj`, "Stavka\n");
  write(root, `${ADDON}/scripts/Game/one.c`, "class One {}\n");
  write(root, `${ADDON}/${INDEX}`, "stale");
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
  const { [INDEX]: _, ...sources } = treeOf(join(root, ADDON));
  return {
    whole: JSON.stringify(treeOf(join(bench.dir, BUILDS, build))) === JSON.stringify(sources),
    recorded: record?.commit === git(root, "rev-parse", "HEAD") && record.dirty === dirty,
  };
};

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const desk = host<Trial, Act, Ended, Snap>({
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
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    if (action.commit === "ahead") {
      git(root, "commit", "--quiet", "--allow-empty", "--message", "ahead");
    }
    if (action.tree === "changed") write(root, `${ADDON}/scripts/Game/one.c`, "class Two {}\n");
    if (action.tree === "added") write(root, `${ADDON}/scripts/Game/two.c`, "class Two {}\n");
    // A build id holds the time to the second.
    await sleep(1000 - (Date.now() % 1000));
    const after = join(bench.dir, "after.json");
    rmSync(after, { force: true });
    const words = ["mod-deploy", "--wait", "0", ...(action.yes ? ["--yes"] : [])];
    return new Promise((done, fail) => {
      const child = spawn("node", ["--import", "tsx", "src/cli.ts", ...words], {
        cwd: join(root, "tools", "tasks"),
        env: {
          ...benchVariables(bench, action.desk),
          TEAR_UPLOAD: action.upload,
          TEAR_INSTALL: action.install,
          TEAR_BEFORE: action.before,
          TEAR_PLAYERS: JSON.stringify(action.players),
          TEAR_AFTER: after,
          DEPLOY_ALLOW_DIRTY: String(action.allowed),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
      child.once("error", fail);
      child.once("close", (exit) => {
        for (const build of listed(bench)) {
          if (trial.uploaded.has(build)) continue;
          trial.uploaded.set(build, look(trial, build, action.tree !== "commit"));
        }
        const [first = ""] = stderr.split("> Prepare the upload");
        const drops = /(\d+) connected players? (?:is|are) dropped/.exec(first);
        done({
          exit,
          status: stdout === "" ? null : (JSON.parse(stdout) as { status: unknown }).status,
          said: {
            noWayBack: /^WARNING: .* is not (connected|up) now/m.test(first),
            starts: /^WARNING: .* The install starts it/m.test(first),
            unmerged: /^WARNING: .* is not on origin\/main/m.test(first),
          },
          uncommitted: /^WARNING: DEPLOY_ALLOW_DIRTY is set/m.test(first)
            ? "warned"
            : /uncommitted .*Game\/(one|two)\.c.*DEPLOY_ALLOW_DIRTY=true/.test(first)
              ? "refused"
              : null,
          players:
            drops !== null
              ? `${Number(drops[1])} ${/ModPlayersConnected/.test(first) ? "refused" : "dropped"}`
              : /^WARNING: .* does not know how many are playing/m.test(first)
                ? "unknown"
                : null,
          look: stderr.includes("stavka host install-status"),
        });
      });
    });
  },
  observe: async ({ bench, uploaded }) => ({
    builds: listed(bench).flatMap((build) => uploaded.get(build) ?? []),
  }),
  close: async ({ bench }) => rmSync(bench.dir, { recursive: true, force: true }),
});

/** Whether the task gets as far as asking the host. */
const asks = ({ tree, allowed, desk }: Act): boolean =>
  desk !== "nowhere" && (tree === "commit" || allowed);
/** Who is on the server, as far as the agent knows; nobody when it is down. */
const playing = ({ before, players }: Act): Players => (before === "down" ? 0 : players);
/** Whether the task gets as far as the upload. */
const reaches = (action: Act): boolean =>
  asks(action) && (action.yes || (playing(action) ?? 0) === 0);
const arrives = (action: Act): boolean => reaches(action) && action.upload === "arrives";

export default test<Act, { arrived: number }, { desk: typeof desk }>({
  id: "host-mod-deploy",
  maxSteps: 4,
  hosts: { desk },
  state: () => ({ arrived: 0 }),
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "deploy",
      g.object({
        op: "deploy" as const,
        upload: g.element(["arrives", "breaks"] as const),
        tree: g.element(["commit", "changed", "added"] as const),
        allowed: g.bool(),
        install: g.element<Install>([
          "connected",
          "failed",
          "stopped",
          "silent",
          "down",
          "refused",
          "cut-running",
          "cut-connected",
          "cut-went-back",
          "cut-off",
          "looks-away",
        ]),
        before: g.element<Before>(["connected", "connecting", "down"]),
        players: g.element<Players>([0, 0, null, 1, 7]),
        yes: g.bool(),
        commit: g.element(["merged", "ahead"] as const),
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
    const { said, uncommitted, players, look, ...ended } = raw as Ended;
    const reached = reaches(action);
    const toSay = {
      noWayBack: reached && action.before !== "connected",
      starts: reached && action.before === "down",
      unmerged: asks(action) && action.commit === "ahead",
    };
    expect(uncommitted, "uncommitted-sources-are-refused").toEqual(
      action.desk === "nowhere" || action.tree === "commit"
        ? null
        : action.allowed
          ? "warned"
          : "refused",
    );
    const on = playing(action);
    expect(players, "nobody-is-dropped-without-a-word").toEqual(
      !asks(action) || on === 0
        ? null
        : on === null
          ? "unknown"
          : `${on} ${action.yes ? "dropped" : "refused"}`,
    );
    const status = arrives(action) ? PRINTED[action.install] : null;
    expect(ended, "deploy-says-how-it-ended").toEqual({
      exit: status === "connected" ? 0 : 1,
      status,
    });
    expect(look, "deploy-says-how-it-ended").toEqual(status === "not_known");
    expect(said, "deploy-says-before-it-starts").toEqual(toSay);
  },
  check(w) {
    const { builds } = w.snapshots.desk;
    expect(builds, "a-listed-build-is-whole").toEqual(
      Array.from({ length: w.state.arrived }, () => ({ whole: true, recorded: true })),
    );
  },
});
