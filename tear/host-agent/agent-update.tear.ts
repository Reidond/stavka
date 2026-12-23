// Pass 2. `host/bin/agent-update` and its `--rollback` (`host/agent/README.md`
// "Update and roll back"), from a developer machine and on the host itself. The
// script runs in a repository of the trial's own, with this checkout's scripts
// and the files the image needs; every commit says in one file whether its
// agent answers. `podman` and `systemctl` are stand-ins that keep the tags and
// what the agent's container runs.
//
// - rollback-to-one-that-answers: however many updates in a row gave an agent
//   that does not answer, a rollback goes back to the last one that did, and a
//   rollback of a sound update to the one before it; building a commit again
//   changes neither.
// - runs-the-commit-asked-for: the agent runs, and the commit's tag names, an
//   image of that commit: HEAD, or the one the operator named.
// - only-the-agent-restarts: no other unit, so the game and the tunnel stay up;
//   and `--build-only` restarts nothing and leaves `:latest` alone.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { assert, type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { type Bench, benchVariables, type Desk, makeBench, SSH } from "./support/scripts.ts";

const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));
/** What the script and the image need of a checkout (`host/bin/agent-update`). */
const NEEDED = [
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  "tsconfig.base.json",
  "packages/host-api",
  "host/agent",
  "host/bin",
];
/** The file of a commit that stands for its agent: `answers-<n>` or `dead-<n>`, which is its image's id too. */
const AGENT = "host/agent/agent.txt";
const NAME = "localhost/stavka/host-agent";
const UNIT = "stavka-host-agent.service";

interface Images {
  /** Image id by tag, without the image's name. */
  readonly tags: Readonly<Record<string, string>>;
  /** The image the agent's container runs. */
  readonly runs: string;
  /** Every `systemctl` command, in order. */
  readonly units: ReadonlyArray<string>;
}

/**
 * The commands of Podman and of systemd the script uses, over the images in
 * `TEAR_IMAGES`. A build of the same files gives the same image, as Podman's
 * cache does.
 */
const HOST = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs");
const file = process.env.TEAR_IMAGES;
const state = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(state));
const args = process.argv.slice(2);
const id = (name) => (name.includes(":") ? state.tags[name.split(":")[1]] : name);
const format = () => args[args.indexOf("--format") + 1];
if (process.argv[1].endsWith("systemctl")) {
  state.units.push(args.join(" "));
  if (args.includes("restart") && args.includes("${UNIT}")) state.runs = state.tags.latest;
  save();
} else if (args[0] === "build") {
  state.tags[args[args.indexOf("-t") + 1].split(":")[1]] = readFileSync("${AGENT}", "utf8").trim();
  save();
} else if (args[0] === "tag") {
  if (id(args[1]) === undefined) process.exit(125);
  state.tags[args[2].split(":")[1]] = id(args[1]);
  save();
} else if (args[0] === "image" && args[1] === "exists") {
  process.exit(id(args[2]) === undefined ? 1 : 0);
} else if (args[0] === "image" && args[1] === "inspect") {
  if (id(args[2]) === undefined) process.exit(125);
  console.log(format().replace("{{.Id}}", id(args[2])));
} else if (args[0] === "exec") {
  process.exit(state.runs.startsWith("dead") ? 1 : 0);
} else if (args[0] === "inspect") {
  console.log(format().replace("{{.Image}}", state.runs).replace("{{.ImageName}}", "${NAME}:latest"));
} else process.exit(125);
`;

type Act =
  | {
      readonly op: "update" | "build-only";
      /** A commit made for it, the last one once more, or the one before that by its name. */
      readonly commit: "new" | "again" | "before";
      /** What the agent of a new commit does. */
      readonly agent: "answers" | "dead";
      readonly desk: Desk;
    }
  | { readonly op: "rollback"; readonly desk: Desk };

interface Snap {
  readonly runs: string;
  readonly latest: string | undefined;
  /** What a rollback would go back to. */
  readonly previous: string | null;
  /** The units that were restarted since the trial opened. */
  readonly units: ReadonlyArray<string>;
  /** The tags that name a commit and are on an image of another one. */
  readonly mistagged: ReadonlyArray<string>;
}

const DESK = g.element<Desk>(["away", "on-the-host", "new-host"]);

const images = (bench: Bench): Images =>
  JSON.parse(readFileSync(join(bench.dir, "images.json"), "utf8")) as Images;

const git = (bench: Bench, ...args: ReadonlyArray<string>): string => {
  const run = spawnSync(
    "git",
    ["-c", "user.name=tear", "-c", "user.email=tear@tear.test", ...args],
    {
      cwd: join(bench.dir, "repository"),
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
      encoding: "utf8",
    },
  );
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
};

const commit = (bench: Bench, agent: string): void => {
  writeFileSync(join(bench.dir, "repository", AGENT), `${agent}\n`);
  git(bench, "add", "--all");
  git(bench, "commit", "--quiet", "--message", agent);
};

const desk = host<Bench, Act, number | null, Snap>({
  async open() {
    const bench = makeBench("tear-update-", {
      ssh: SSH,
      podman: HOST,
      systemctl: HOST,
      // The script gives an agent 20 s to answer.
      sleep: "#!/bin/sh\n",
    });
    for (const path of NEEDED) {
      cpSync(join(REPOSITORY, path), join(bench.dir, "repository", path), {
        recursive: true,
        filter: (file) => !["node_modules", "dist"].includes(basename(file)),
      });
    }
    git(bench, "init", "--quiet");
    commit(bench, "answers-0");
    const first: Images = { tags: { latest: "answers-0" }, runs: "answers-0", units: [] };
    writeFileSync(join(bench.dir, "images.json"), JSON.stringify(first));
    return bench;
  },
  act: (bench, action) => {
    const args: Array<string> = [];
    if (action.op === "rollback") args.push("--rollback");
    else {
      if (action.op === "build-only") args.push("--build-only");
      if (action.commit === "new") {
        commit(bench, `${action.agent}-${git(bench, "rev-list", "--count", "HEAD")}`);
      }
      if (action.commit === "before") args.push(git(bench, "rev-parse", "HEAD~1"));
    }
    return new Promise((done, fail) => {
      const child = spawn(join(bench.dir, "repository", "host/bin/agent-update"), args, {
        env: {
          ...benchVariables(bench, action.desk),
          TEAR_IMAGES: join(bench.dir, "images.json"),
        },
        stdio: "ignore",
      });
      child.once("error", fail);
      child.once("close", done);
    });
  },
  async observe(bench) {
    const { runs, tags, units } = images(bench);
    return {
      runs,
      latest: tags["latest"],
      previous: tags["previous"] ?? null,
      units,
      mistagged: Object.entries(tags)
        .filter(([tag]) => /^[0-9a-f]{12}$/.test(tag))
        .filter(([tag, image]) => git(bench, "show", `${tag}:${AGENT}`) !== image)
        .map(([, image]) => image),
    };
  },
  close: async (bench) => rmSync(bench.dir, { recursive: true, force: true }),
});

interface State {
  /** The agents of the commits, oldest first. */
  readonly commits: Array<string>;
  /** The image a rollback goes back to, `null` before the first update to another one. */
  back: string | null;
  /** What must run and what `:latest` must be after this step. */
  runs: string;
  restarts: number;
  rolledBack: boolean;
}

export default test<Act, State, { desk: typeof desk }>({
  id: "host-agent-update",
  maxSteps: 6,
  hosts: { desk },
  state: () => ({
    commits: ["answers-0"],
    back: null,
    runs: "answers-0",
    restarts: 0,
    rolledBack: false,
  }),
  choices: (w): Choice<Act>[] => {
    const build = (op: "update" | "build-only", weight: number) =>
      generated<Act>(
        op,
        g.object({
          op: g.constant(op),
          // There is a commit before the last one only once a new one was made.
          commit: g.element(
            w.state.commits.length > 1
              ? (["new", "new", "again", "before"] as const)
              : (["new", "new", "again"] as const),
          ),
          agent: g.element(["answers", "dead"] as const),
          desk: DESK,
        }) as never,
        weight,
      );
    return [
      build("update", 4),
      build("build-only", 1),
      ...(w.state.back === null
        ? []
        : [
            generated<Act>(
              "rollback",
              g.object({ op: "rollback" as const, desk: DESK }) as never,
              2,
            ),
          ]),
    ];
  },
  act(w, action) {
    const { state } = w;
    state.rolledBack = action.op === "rollback";
    if (action.op === "rollback") {
      state.runs = String(state.back);
      state.restarts += 1;
    } else {
      if (action.commit === "new") state.commits.push(`${action.agent}-${state.commits.length}`);
      const image = String(state.commits.at(action.commit === "before" ? -2 : -1));
      if (action.op === "update") {
        if (state.runs.startsWith("answers") && image !== state.runs) state.back = state.runs;
        state.runs = image;
        state.restarts += 1;
      }
    }
    w.hosts.desk.send(action);
  },
  reply(w, sent, raw) {
    // 69: the new agent did not answer.
    const { op } = sent.action as Act;
    expect(raw, "update-says-whether-it-answers").toEqual(
      op === "build-only" || w.state.runs.startsWith("answers") ? 0 : 69,
    );
  },
  check(w) {
    const { runs, latest, previous, units, mistagged } = w.snapshots.desk;
    assert(
      runs === w.state.runs && latest === w.state.runs,
      w.state.rolledBack ? "rollback-to-one-that-answers" : "runs-the-commit-asked-for",
      `${runs} runs and :latest is ${String(latest)}, not ${w.state.runs}`,
    );
    expect(previous, "rollback-to-one-that-answers").toEqual(w.state.back);
    expect(mistagged, "runs-the-commit-asked-for").toEqual([]);
    expect(units, "only-the-agent-restarts").toEqual(
      Array.from({ length: w.state.restarts }, () => `--user restart ${UNIT}`),
    );
  },
});
